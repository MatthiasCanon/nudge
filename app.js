import { decryptJSON } from './crypto.js';
import { buildDeck, onIt, swipe, markSeen, prune, daysUntil } from './deck.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('nudge.' + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem('nudge.' + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem('nudge.' + k); },
};

let data = null;          // { generatedAt, reminders }
let state = store.get('state', {});
let fresh = new Set();
let undoStack = [];
let showDone = false;
let lastLoad = 0;

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 1800);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function dueLabel(due) {
  const d = daysUntil(due, Date.now());
  if (d === null) return '';
  if (d < 0) return { text: `Due ${-d} day${d === -1 ? '' : 's'} ago`, later: false };
  if (d === 0) return { text: 'Due today', later: false };
  if (d === 1) return { text: 'Due tomorrow', later: false };
  const date = new Date(due + 'T12:00:00');
  return { text: 'Due ' + date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), later: d > 3 };
}

/** How long ago the note was written. Older files only know the last edit, so use that. */
export function ageLabel(r, now = Date.now()) {
  const t = Date.parse(r.made || r.edited || '');
  if (!t) return '';
  const days = Math.floor((now - t) / 86400000);
  if (days <= 0) return 'Noted today';
  if (days === 1) return 'Noted yesterday';
  if (days < 14) return `Noted ${days} days ago`;
  if (days < 60) return `Noted ${Math.floor(days / 7)} weeks ago`;
  if (days < 730) return `Noted ${Math.floor(days / 30)} months ago`;
  return `Noted ${Math.floor(days / 365)} years ago`;
}

function where(r) {
  const trail = [...(r.path || []), r.page].filter(Boolean).slice(-2).join(' › ');
  return `From <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(trail || 'Notion')}</a>`;
}

async function loadBox() {
  try {
    const res = await fetch('data.enc.json?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status);
    const box = await res.json();
    store.set('box', box);
    return box;
  } catch {
    return store.get('box', null);
  }
}

async function unlock(pass) {
  const box = await loadBox();
  if (!box) throw new Error('No reminders yet. Run the daily job on GitHub once, then reload.');
  try {
    data = await decryptJSON(box, pass);
  } catch {
    throw new Error("That passphrase didn't open your reminders.");
  }
  store.set('pass', pass);
  lastLoad = Date.now();
  const m = markSeen(data.reminders, store.get('seen', {}));
  store.set('seen', m.seen);
  fresh = m.fresh;
  state = prune(state, data.reminders);
  save();
}

function save() { store.set('state', state); }

// ---- Removing Done lines from Notion ----
// The phone can't talk to Notion directly, so it drops a tiny file (card ids only)
// into your GitHub repository. The GitHub job then removes those lines from Notion.
function guessRepo() {
  const host = location.hostname;
  if (!host.endsWith('.github.io')) return null;
  const owner = host.split('.')[0];
  const repo = location.pathname.split('/').filter(Boolean)[0] || `${owner}.github.io`;
  return { owner, repo };
}
const gh = () => store.get('gh', null);
const ghOn = () => !!(gh()?.token && gh()?.on !== false);

function queueChange(id, kind) {
  if (!ghOn()) return;
  const box = store.get('outbox', { done: [], restore: [] });
  if (kind === 'done') {
    box.restore = box.restore.filter((x) => x !== id);
    if (!box.done.includes(id)) box.done.push(id);
  } else if (box.done.includes(id)) {
    box.done = box.done.filter((x) => x !== id); // not sent yet: nothing to put back
  } else if (state[id]?.sent && !box.restore.includes(id)) {
    box.restore.push(id);
  }
  store.set('outbox', box);
  clearTimeout(queueChange.t);
  queueChange.t = setTimeout(flush, 2500);
}

async function flush() {
  const g = gh();
  const box = store.get('outbox', { done: [], restore: [] });
  if (!g?.token || (!box.done.length && !box.restore.length) || flush.busy) return;
  flush.busy = true;
  const name = `queue/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
  try {
    const res = await fetch(`https://api.github.com/repos/${g.owner}/${g.repo}/contents/${name}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${g.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      body: JSON.stringify({ message: 'Nudge: cards marked done', content: btoa(JSON.stringify({ done: box.done, restore: box.restore })) }),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 404) toast('GitHub refused the key. Check it in Settings.');
      return;
    }
    const now = Date.now();
    state = { ...state };
    for (const id of box.done) if (state[id]) state[id] = { ...state[id], sent: now };
    for (const id of box.restore) if (state[id]) { const { sent, ...rest } = state[id]; state[id] = rest; }
    // Keep anything added while the upload ran.
    const after = store.get('outbox', { done: [], restore: [] });
    store.set('outbox', {
      done: after.done.filter((x) => !box.done.includes(x)),
      restore: after.restore.filter((x) => !box.restore.includes(x)),
    });
    save();
    render();
  } catch {
    // Offline: try again later.
  } finally {
    flush.busy = false;
  }
}

async function connectGitHub() {
  const guess = guessRepo();
  let where = guess ? `${guess.owner}/${guess.repo}` : '';
  if (!guess) {
    where = prompt('Your repository, as owner/name:', '') || '';
    if (!/^[\w.-]+\/[\w.-]+$/.test(where)) return toast('That should look like owner/name');
  }
  const token = (prompt(`Paste the GitHub key for ${where} (see the setup steps):`) || '').trim();
  if (!token) return;
  const [owner, repo] = where.split('/');
  try {
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return toast(`GitHub didn't accept that key (${res.status})`);
  } catch {
    return toast("Couldn't reach GitHub");
  }
  store.set('gh', { owner, repo, token, on: true });
  toast('Done cards will now be removed from Notion');
  flush();
}

function render() {
  if (!data) return;
  const deck = buildDeck(data.reminders, state);
  const list = onIt(data.reminders, state);
  const skipped = deck.filter((r) => state[r.id]?.status === 'skip').length;
  $('deck-count').textContent = deck.length ? `· ${deck.length}` : '';
  $('onit-count').textContent = list.length ? `· ${list.length}` : '';
  const when = new Date(data.generatedAt);
  $('sub').textContent = `Updated ${when.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}, ${when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  $('btn-undo').disabled = undoStack.length === 0;
  renderStack(deck, skipped);
  renderList(list);
}

function renderStack(deck, skipped) {
  const stack = $('stack');
  stack.innerHTML = '';
  // "Fresh" stack: cards skipped in this sitting are at the back; stop when only those are left.
  const sittingStart = renderStack.start || (renderStack.start = Date.now());
  const ahead = deck.filter((r) => !(state[r.id]?.status === 'skip' && state[r.id].at >= sittingStart));
  const visible = ahead.slice(0, 3);
  $('empty').hidden = visible.length > 0;
  $('btn-skip').disabled = $('btn-yes').disabled = visible.length === 0;
  if (!visible.length) {
    $('empty-sub').textContent = skipped
      ? `${skipped} skipped card${skipped === 1 ? '' : 's'} will come back next time you open the app, or now if you want.`
      : 'Nothing in your notes needs you right now.';
    $('again').hidden = skipped === 0;
  }
  visible.reverse().forEach((r, i, arr) => {
    const depth = arr.length - 1 - i;
    const el = document.createElement('article');
    el.className = 'card' + (depth === 1 ? ' behind' : depth === 2 ? ' behind2' : '');
    el.dataset.id = r.id;
    const due = dueLabel(r.due);
    const kind = { todo: 'To-do', list: 'List', note: 'Note' }[r.kind] || 'Note';
    const skips = state[r.id]?.skips;
    el.innerHTML = `
      <div class="stamp yes">YES</div><div class="stamp skip">SKIP</div>
      <div class="meta">
        ${fresh.has(r.id) ? '<span class="pill new">New</span>' : ''}
        <span class="pill">${kind}</span>
        ${due ? `<span class="pill due${due.later ? ' later' : ''}">${esc(due.text)}</span>` : ''}
        ${skips ? `<span>Skipped ${skips}×</span>` : ''}
        ${ageLabel(r) ? `<span class="age">${ageLabel(r)}</span>` : ''}
      </div>
      <div class="text">${esc(r.text)}</div>
      <div class="where">${where(r)}</div>`;
    stack.appendChild(el);
    if (depth === 0) attachDrag(el, r);
  });
}

function renderList(list) {
  const ul = $('onit-list');
  ul.innerHTML = '';
  const items = showDone
    ? [...list, ...data.reminders.filter((r) => state[r.id]?.status === 'done')]
    : list;
  $('onit-empty').hidden = items.length > 0;
  for (const r of items) {
    const li = document.createElement('li');
    const isDone = state[r.id]?.status === 'done';
    li.innerHTML = `
      <div class="body"><div class="t">${isDone ? '<s>' : ''}${esc(r.text)}${isDone ? '</s>' : ''}</div><div class="w">${ageLabel(r) ? ageLabel(r) + ' · ' : ''}${where(r)}${isDone && ghOn() ? (state[r.id].sent ? ' · Sent to remove from Notion' : ' · Waiting to send') : ''}</div></div>
      ${isDone ? '' : '<button class="done">Done</button>'}
      <button class="back">${isDone ? 'Undo' : 'Deck'}</button>`;
    li.querySelector('.done')?.addEventListener('click', () => act(r.id, 'done', ghOn() ? 'Done. Removing it from Notion.' : 'Nice. Marked done.'));
    li.querySelector('.back').addEventListener('click', () => act(r.id, 'back', 'Back in the deck.'));
    ul.appendChild(li);
  }
}

function act(id, choice, msg) {
  if (choice === 'done') queueChange(id, 'done');
  else if (state[id]?.status === 'done') queueChange(id, 'restore');
  undoStack.push({ id, prev: state[id] });
  if (undoStack.length > 30) undoStack.shift();
  state = swipe(state, id, choice);
  save();
  if (msg) toast(msg);
  render();
}

function fling(el, r, dir) {
  el.style.transform = `translate(${dir * window.innerWidth * 1.2}px, -40px) rotate(${dir * 25}deg)`;
  el.style.opacity = '0';
  if (navigator.vibrate) navigator.vibrate(10);
  setTimeout(() => act(r.id, dir > 0 ? 'yes' : 'skip', dir > 0 ? 'Added to On it' : null), 220);
}

function attachDrag(el, r) {
  let x0 = 0, y0 = 0, dx = 0, dy = 0, dragging = false;
  const yes = el.querySelector('.stamp.yes');
  const no = el.querySelector('.stamp.skip');
  el.addEventListener('pointerdown', (e) => {
    if (e.target.closest('a')) return;
    dragging = true; x0 = e.clientX; y0 = e.clientY; dx = dy = 0;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  });
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    dx = e.clientX - x0; dy = e.clientY - y0;
    el.style.transform = `translate(${dx}px, ${dy * 0.4}px) rotate(${dx / 18}deg)`;
    yes.style.opacity = Math.max(0, Math.min(1, dx / 90));
    no.style.opacity = Math.max(0, Math.min(1, -dx / 90));
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('dragging');
    if (Math.abs(dx) > 100) return fling(el, r, Math.sign(dx));
    el.style.transform = '';
    yes.style.opacity = no.style.opacity = 0;
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

function topCard() {
  const cards = $('stack').querySelectorAll('.card');
  return cards[cards.length - 1];
}

function swipeTop(dir) {
  const el = topCard();
  if (!el) return;
  const r = data.reminders.find((x) => x.id === el.dataset.id);
  el.querySelector(dir > 0 ? '.stamp.yes' : '.stamp.skip').style.opacity = 1;
  fling(el, r, dir);
}

function showTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $('deck-view').hidden = name !== 'deck';
  $('onit-view').hidden = name !== 'onit';
}

async function reload(silent) {
  const pass = store.get('pass', null);
  if (!pass) return;
  try {
    await unlock(pass);
    render();
    if (!silent) toast(`${data.reminders.length} reminders loaded`);
  } catch (e) {
    if (!silent) toast(e.message);
  }
}

function wire() {
  $('lock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('lock-error').hidden = true;
    try {
      await unlock($('pass').value);
      $('lock').hidden = true;
      $('main').hidden = false;
      render();
    } catch (err) {
      $('lock-error').textContent = err.message;
      $('lock-error').hidden = false;
    }
  });
  $('btn-skip').addEventListener('click', () => swipeTop(-1));
  $('btn-yes').addEventListener('click', () => swipeTop(1));
  $('btn-undo').addEventListener('click', () => {
    const u = undoStack.pop();
    if (!u) return;
    if (state[u.id]?.status === 'done' && u.prev?.status !== 'done') queueChange(u.id, 'restore');
    state = { ...state };
    if (u.prev) state[u.id] = u.prev; else delete state[u.id];
    save();
    render();
  });
  $('again').addEventListener('click', () => { renderStack.start = Date.now() + 1; render(); });
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
  document.addEventListener('keydown', (e) => {
    if ($('main').hidden) return;
    if (e.key === 'ArrowRight') swipeTop(1);
    if (e.key === 'ArrowLeft') swipeTop(-1);
  });

  const dlg = $('settings');
  $('settings-btn').addEventListener('click', () => {
    const counts = Object.values(state).reduce((a, s) => ((a[s.status] = (a[s.status] || 0) + 1), a), {});
    $('settings-info').textContent = `${data.reminders.length} reminders from ${data.stats?.scanned ?? '?'} pages. Done: ${counts.done || 0}. Skipped: ${counts.skip || 0}. Your swipes are saved on this phone only.`;
    $('show-done').textContent = showDone ? 'Hide cards marked done' : 'Show cards marked done';
    $('gh-connect').textContent = gh()?.token ? `Change GitHub key (${gh().owner}/${gh().repo})` : 'Remove lines from Notion when I tap Done';
    $('gh-toggle').hidden = !gh()?.token;
    $('gh-toggle').textContent = ghOn() ? 'Stop removing lines from Notion' : 'Start removing lines from Notion again';
    const box = store.get('outbox', { done: [], restore: [] });
    if (box.done.length || box.restore.length) $('settings-info').textContent += ` ${box.done.length + box.restore.length} change${box.done.length + box.restore.length === 1 ? '' : 's'} waiting to send to Notion.`;
    dlg.showModal();
  });
  $('refresh').addEventListener('click', async () => { dlg.close(); await reload(false); });
  $('reset-skips').addEventListener('click', () => {
    for (const [id, s] of Object.entries(state)) if (s.status === 'skip') state[id] = { ...s, at: 0 };
    renderStack.start = Date.now() + 1;
    save(); dlg.close(); render(); showTab('deck');
  });
  $('show-done').addEventListener('click', () => { showDone = !showDone; dlg.close(); render(); showTab('onit'); });
  $('backup').addEventListener('click', async () => {
    const text = JSON.stringify({ nudgeBackup: 1, state });
    try { await navigator.clipboard.writeText(text); toast('Backup copied. Paste it into a note.'); }
    catch { prompt('Copy this backup:', text); }
  });
  $('restore').addEventListener('click', () => {
    const text = prompt('Paste a backup you copied earlier:');
    if (!text) return;
    try {
      const b = JSON.parse(text);
      if (!b.nudgeBackup || typeof b.state !== 'object') throw new Error();
      state = { ...state, ...b.state };
      save(); dlg.close(); render(); toast('Swipes restored');
    } catch { toast("That doesn't look like a backup"); }
  });
  $('gh-connect').addEventListener('click', () => { dlg.close(); connectGitHub(); });
  $('gh-toggle').addEventListener('click', () => {
    const g = gh();
    store.set('gh', { ...g, on: g.on === false });
    dlg.close();
    toast(ghOn() ? 'Done cards will be removed from Notion' : 'Done cards will stay in Notion');
  });
  $('lock-now').addEventListener('click', () => {
    store.del('pass'); store.del('box');
    location.reload();
  });

  // Pick up the daily refresh when the app comes back to the foreground.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') flush();
    if (document.visibilityState === 'visible' && Date.now() - lastLoad > 3 * 3600000) {
      renderStack.start = Date.now();
      reload(true);
    }
  });
}

async function start() {
  wire();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const pass = store.get('pass', null);
  if (pass) {
    try {
      await unlock(pass);
      $('main').hidden = false;
      render();
      flush();
      return;
    } catch (e) {
      $('lock-error').textContent = e.message;
      $('lock-error').hidden = false;
    }
  }
  $('lock').hidden = false;
}

start();
