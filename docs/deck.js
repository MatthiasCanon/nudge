// Deck logic, kept separate from the screen so it can be tested.
// state: { [id]: { status: 'skip' | 'yes' | 'done', at: ms, skips: n, seen: ms } }

const DAY = 86400000;

export function daysUntil(due, now) {
  if (!due) return null;
  const today = new Date(now);
  const t = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const [y, m, d] = due.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - t) / DAY);
}

/** Cards still to swipe, in order. Skipped cards stay; they just go to the back. */
export function buildDeck(reminders, state, now = Date.now()) {
  const cards = reminders.filter((r) => {
    const s = state[r.id];
    return !s || s.status === 'skip';
  });
  const rank = (r) => {
    const s = state[r.id];
    const du = daysUntil(r.due, now);
    const urgent = du !== null && du <= 3 && du >= -14 ? 0 : 1;
    const skippedAt = s?.status === 'skip' ? s.at : 0;
    return { urgent, skippedAt, du: du ?? 9999, edited: r.edited || '' };
  };
  return cards
    .map((r) => ({ r, k: rank(r) }))
    .sort((a, b) =>
      a.k.urgent - b.k.urgent ||
      a.k.skippedAt - b.k.skippedAt ||
      a.k.du - b.k.du ||
      b.k.edited.localeCompare(a.k.edited))
    .map((x) => x.r);
}

export function onIt(reminders, state) {
  return reminders
    .filter((r) => state[r.id]?.status === 'yes')
    .sort((a, b) => state[a.id].at - state[b.id].at);
}

export function swipe(state, id, choice, now = Date.now()) {
  const prev = state[id] || {};
  const next = { ...state };
  if (choice === 'skip') next[id] = { ...prev, status: 'skip', at: now, skips: (prev.skips || 0) + 1 };
  else if (choice === 'yes') next[id] = { ...prev, status: 'yes', at: now };
  else if (choice === 'done') next[id] = { ...prev, status: 'done', at: now };
  else if (choice === 'back') next[id] = { ...prev, status: 'skip', at: 0 };
  return next;
}

/** Marks cards that are new since the last time the app loaded data. */
export function markSeen(reminders, seen, now = Date.now()) {
  const next = { ...seen };
  const fresh = new Set();
  for (const r of reminders) {
    if (!next[r.id]) {
      next[r.id] = now;
      fresh.add(r.id);
    } else if (now - next[r.id] < DAY) {
      fresh.add(r.id);
    }
  }
  return { seen: next, fresh };
}

/** Drop saved choices for cards that left Notion more than 60 days ago. */
export function prune(state, reminders, now = Date.now()) {
  const live = new Set(reminders.map((r) => r.id));
  const next = {};
  for (const [id, s] of Object.entries(state)) {
    if (live.has(id)) next[id] = { ...s, gone: undefined };
    else {
      const gone = s.gone || now;
      if (now - gone < 60 * DAY) next[id] = { ...s, gone };
    }
  }
  return next;
}
