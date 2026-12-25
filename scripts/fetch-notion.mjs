// Daily job: reads every Notion page shared with your integration, pulls reminders
// out with plain rules (extract.mjs), encrypts them and writes docs/data.enc.json.
// Needs NOTION_TOKEN and APP_PASSPHRASE in the environment. No AI involved.
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { extractFromBlocks, extractFromRow, mergeReminders, matchesKeyword, richText } from './extract.mjs';
import { encryptJSON, decryptJSON } from '../docs/crypto.js';
import { readQueue, applyQueue } from './apply-done.mjs';
import { notion } from './notion.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function searchAll(token) {
  const items = [];
  let cursor;
  do {
    const r = await notion(token, 'POST', '/v1/search', { page_size: 100, start_cursor: cursor });
    items.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return items;
}

async function children(token, blockId, depth = 0) {
  const out = [];
  let cursor;
  do {
    const q = new URLSearchParams({ page_size: '100' });
    if (cursor) q.set('start_cursor', cursor);
    const r = await notion(token, 'GET', `/v1/blocks/${blockId}/children?${q}`);
    out.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  if (depth < 6) {
    for (const b of out) {
      if (b.has_children && b.type !== 'child_page' && b.type !== 'child_database') {
        b.children = await children(token, b.id, depth + 1);
      }
    }
  }
  return out;
}

function titleOf(obj) {
  if (obj.object === 'database') return richText(obj.title);
  for (const p of Object.values(obj.properties || {})) {
    if (p.type === 'title') return richText(p.title).trim();
  }
  return '';
}

function parentId(obj) {
  const p = obj.parent || {};
  return p.page_id || p.database_id || p.data_source_id || null;
}

export async function run({ token, passphrase, config, removed = [], now = new Date(), log = console.log }) {
  const all = (await searchAll(token)).filter((o) => !o.archived && !o.in_trash);
  const byId = new Map(all.map((o) => [o.id, o]));
  const pathOf = (obj) => {
    const titles = [];
    let id = parentId(obj);
    const seen = new Set();
    while (id && byId.has(id) && !seen.has(id)) {
      seen.add(id);
      const p = byId.get(id);
      const t = titleOf(p);
      if (t) titles.unshift(t);
      id = parentId(p);
    }
    return titles;
  };

  const cutoff = new Date(now.getTime() - config.maxAgeDays * 86400000).toISOString();
  const pages = all.filter((o) => o.object === 'page');
  const found = [];
  const completed = [];
  let scanned = 0;
  let skippedOld = 0;
  let skippedIgnored = 0;

  for (const p of pages) {
    const title = titleOf(p);
    const ancestors = pathOf(p);
    const names = [title, ...ancestors];
    if (names.some((n) => matchesKeyword(n, config.ignorePageKeywords))) {
      skippedIgnored++;
      continue;
    }
    if (p.last_edited_time < cutoff) {
      skippedOld++;
      continue;
    }
    const isRow = p.parent?.type === 'database_id' || p.parent?.type === 'data_source_id';
    const page = {
      id: p.id,
      title: title || 'Untitled',
      path: ancestors,
      last_edited_time: p.last_edited_time,
      isListPage: names.some((n) => matchesKeyword(n, config.listPageKeywords)),
    };
    if (isRow) {
      const r = extractFromRow(page, p);
      if (r?.reminder) found.push(r.reminder);
      if (r?.completed) completed.push(r.completed);
    }
    try {
      const blocks = await children(token, p.id);
      const res = extractFromBlocks(page, blocks, config);
      found.push(...res.found);
      completed.push(...res.completed);
      scanned++;
    } catch (e) {
      if (e.status === 404 || e.status === 403) continue; // not shared or gone
      throw e;
    }
  }

  const reminders = mergeReminders(found, completed);
  log(`Pages found: ${pages.length}. Scanned: ${scanned}. Older than ${config.maxAgeDays} days: ${skippedOld}. Ignored: ${skippedIgnored}. Reminders: ${reminders.length}.`);
  const payload = { generatedAt: now.toISOString(), stats: { pages: pages.length, scanned }, reminders, removed };
  return { payload, box: await encryptJSON(payload, passphrase) };
}

async function main() {
  const token = process.env.NOTION_TOKEN;
  const passphrase = process.env.APP_PASSPHRASE;
  if (!token || !passphrase) {
    console.error('Set NOTION_TOKEN and APP_PASSPHRASE first.');
    process.exit(1);
  }
  if (passphrase.length < 12) {
    console.error('APP_PASSPHRASE should be at least 12 characters.');
    process.exit(1);
  }
  const config = JSON.parse(await readFile(path.join(ROOT, 'config.json'), 'utf8'));
  const dataPath = path.join(ROOT, 'docs', 'data.enc.json');

  // 1. Cards you marked Done on your phone: remove those lines from Notion first.
  let previous = null;
  try {
    previous = await decryptJSON(JSON.parse(await readFile(dataPath, 'utf8')), passphrase);
  } catch {
    previous = null; // first run, or the passphrase changed
  }
  const queue = await readQueue(path.join(ROOT, 'queue'));
  let removed = previous?.removed || [];
  let clearQueue = false;
  if (queue.files.length && previous) {
    ({ removed } = await applyQueue({ token, queue, reminders: previous.reminders || [], removed }));
    clearQueue = true;
  } else if (queue.files.length) {
    console.log('Done queue waits for the next run: no earlier reminder file to match it with yet.');
  }

  // 2. Read Notion again and write the fresh, encrypted reminder file.
  const { payload, box } = await run({ token, passphrase, config, removed });
  await writeFile(dataPath, JSON.stringify(box));
  if (clearQueue) for (const f of queue.files) await unlink(f);
  const plainOut = process.argv.find((a) => a.startsWith('--plain='));
  if (plainOut) await writeFile(plainOut.slice(8), JSON.stringify(payload, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
