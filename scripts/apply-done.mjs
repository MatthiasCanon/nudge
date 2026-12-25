// Removes from Notion the lines you marked Done on your phone, and puts back any you undid.
// The phone drops small files in queue/ holding only card ids (short hashes, no note text).
// Card ids are matched to Notion blocks using the last encrypted reminder file.
//
// Safety rules:
// - Only the blocks recorded for that card are touched. Never pages, never other blocks.
// - Each block is read first. If its text no longer matches the card, it is left alone.
// - A block with nested lines under it is never deleted (Notion would delete those too).
//   A to-do like that gets ticked instead; anything else is left in place.
// - Removed lines go to Notion's trash and can be put back with Undo in the app.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { notion } from './notion.mjs';
import { cleanText, reminderId, richText } from './extract.mjs';

const KEEP_DAYS = 60;

export async function readQueue(queueDir) {
  let names = [];
  try {
    names = (await readdir(queueDir)).filter((n) => n.endsWith('.json'));
  } catch {
    return { files: [], done: [], restore: [] };
  }
  const done = new Set();
  const restore = new Set();
  const files = [];
  for (const n of names.sort()) {
    const file = path.join(queueDir, n);
    files.push(file);
    try {
      const q = JSON.parse(await readFile(file, 'utf8'));
      // Later files win: a restore after a done cancels it, and the reverse.
      for (const id of q.done || []) if (/^[0-9a-f]{12}$/.test(id)) { done.add(id); restore.delete(id); }
      for (const id of q.restore || []) if (/^[0-9a-f]{12}$/.test(id)) { restore.add(id); done.delete(id); }
    } catch {
      // A broken file is skipped and cleared.
    }
  }
  return { files, done: [...done], restore: [...restore] };
}

function blocksFor(r) {
  if (r.blocks?.length) return r.blocks;
  // Files made before this feature only have the newest copy, in the link.
  const m = /#([0-9a-f]{32})$/.exec(r.url || '');
  if (!m) return [];
  const h = m[1];
  return [{ id: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`, kids: null }];
}

/**
 * reminders: cards from the previous run. removed: log of what earlier runs removed.
 * Returns the updated log and counts. Logs counts only, never note text.
 */
export async function applyQueue({ token, queue, reminders, removed = [], now = new Date(), log = console.log }) {
  const byId = new Map(reminders.map((r) => [r.id, r]));
  const out = removed.filter((e) => now - new Date(e.at) < KEEP_DAYS * 86400000);
  const count = { deleted: 0, ticked: 0, kept: 0, changed: 0, missing: 0, restored: 0 };

  for (const rid of queue.done) {
    const r = byId.get(rid);
    if (!r) { count.missing++; continue; }
    for (const ref of blocksFor(r)) {
      let b;
      try {
        b = await notion(token, 'GET', `/v1/blocks/${ref.id}`);
      } catch (e) {
        if (e.status === 404) { count.missing++; continue; }
        throw e;
      }
      if (b.archived || b.in_trash) { count.missing++; continue; }
      const text = cleanText(richText(b[b.type]?.rich_text || []));
      if (reminderId(text) !== rid) { count.changed++; continue; }
      if (b.has_children) {
        if (b.type === 'to_do') {
          await notion(token, 'PATCH', `/v1/blocks/${b.id}`, { to_do: { checked: true } });
          out.push({ rid, block: b.id, action: 'ticked', at: now.toISOString() });
          count.ticked++;
        } else {
          count.kept++;
        }
        continue;
      }
      await notion(token, 'DELETE', `/v1/blocks/${b.id}`);
      out.push({ rid, block: b.id, action: 'deleted', at: now.toISOString() });
      count.deleted++;
    }
  }

  for (const rid of queue.restore) {
    for (const e of out) {
      if (e.rid !== rid || e.restored) continue;
      try {
        if (e.action === 'deleted') await notion(token, 'PATCH', `/v1/blocks/${e.block}`, { archived: false });
        else if (e.action === 'ticked') await notion(token, 'PATCH', `/v1/blocks/${e.block}`, { to_do: { checked: false } });
        e.restored = now.toISOString();
        count.restored++;
      } catch (err) {
        if (err.status !== 404) throw err;
      }
    }
  }

  if (queue.done.length || queue.restore.length) {
    log(`Done queue: ${queue.done.length} cards. Removed ${count.deleted} lines, ticked ${count.ticked}, left ${count.kept} with nested lines, ${count.changed} had changed text, ${count.missing} already gone. Put back ${count.restored}.`);
  }
  return { removed: out, count };
}
