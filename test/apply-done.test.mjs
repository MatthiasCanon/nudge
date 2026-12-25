import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { reminderId, extractFromBlocks, mergeReminders } from '../scripts/extract.mjs';
import { readQueue, applyQueue } from '../scripts/apply-done.mjs';
import { block } from './fixtures.mjs';

const rt = (t) => [{ type: 'text', plain_text: t }];
const nb = (id, type, text, extra = {}) => ({ object: 'block', id, type, has_children: false, archived: false, [type]: { rich_text: rt(text) }, ...extra });

function fakeNotion(blocks) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const m = req.url.match(/^\/v1\/blocks\/([^/?]+)$/);
      calls.push({ method: req.method, id: m?.[1], body: body ? JSON.parse(body) : null });
      const b = m && blocks[m[1]];
      if (!b) { res.writeHead(404); return res.end('{}'); }
      if (req.method === 'DELETE') b.archived = true;
      if (req.method === 'PATCH') {
        const p = JSON.parse(body);
        if ('archived' in p) b.archived = p.archived;
        if (p.to_do) b.to_do.checked = p.to_do.checked;
      }
      res.end(JSON.stringify(b));
    });
  });
  return { server, calls };
}

test('the job removes exactly the lines marked done, ticks ones with nested lines, and can put them back', async () => {
  const blocks = {
    'b-plain': nb('b-plain', 'bulleted_list_item', 'text rebecca'),
    'b-copy': nb('b-copy', 'to_do', 'text rebecca', { to_do: { rich_text: rt('text rebecca'), checked: false } }),
    'b-kids': nb('b-kids', 'to_do', 'plan the party', { has_children: true, to_do: { rich_text: rt('plan the party'), checked: false } }),
    'b-label': nb('b-label', 'bulleted_list_item', 'email the dean', { has_children: true }),
    'b-edited': nb('b-edited', 'bulleted_list_item', 'buy milk and eggs'),
    'b-other': nb('b-other', 'bulleted_list_item', 'something I did not touch'),
  };
  const R = (text, ids) => ({ id: reminderId(text), text, blocks: ids.map((id) => ({ id })) });
  const reminders = [
    R('text rebecca', ['b-plain', 'b-copy']),
    R('plan the party', ['b-kids']),
    R('email the dean', ['b-label']),
    R('buy milk', ['b-edited']),
    R('something I did not touch', ['b-other']),
  ];
  const { server, calls } = fakeNotion(blocks);
  await new Promise((r) => server.listen(0, r));
  process.env.NOTION_API_BASE = `http://127.0.0.1:${server.address().port}`;
  process.env.NOTION_MIN_GAP_MS = '0';

  const done = ['text rebecca', 'plan the party', 'email the dean', 'buy milk', 'not a real card'].map(reminderId);
  const logs = [];
  const first = await applyQueue({ token: 't', queue: { done, restore: [] }, reminders, log: (m) => logs.push(m) });
  assert.equal(blocks['b-plain'].archived, true);
  assert.equal(blocks['b-copy'].archived, true, 'copies of the same text go too');
  assert.equal(blocks['b-kids'].archived, false, 'never deletes a block with nested lines');
  assert.equal(blocks['b-kids'].to_do.checked, true, 'ticks it instead');
  assert.equal(blocks['b-label'].archived, false);
  assert.equal(blocks['b-edited'].archived, false, 'text changed since: left alone');
  assert.equal(blocks['b-other'].archived, false);
  assert.ok(!calls.some((c) => c.id === 'b-other'), 'unrelated blocks are not even read');
  assert.deepEqual(first.count, { deleted: 2, ticked: 1, kept: 1, changed: 1, missing: 1, restored: 0 });
  assert.ok(!logs.join(' ').includes('rebecca'), 'logs never show note text');

  const second = await applyQueue({ token: 't', queue: { done: [], restore: [reminderId('text rebecca'), reminderId('plan the party')] }, reminders, removed: first.removed });
  server.close();
  assert.equal(blocks['b-plain'].archived, false);
  assert.equal(blocks['b-copy'].archived, false);
  assert.equal(blocks['b-kids'].to_do.checked, false);
  assert.equal(second.count.restored, 3);
});

test('queue files: later files win, junk is ignored', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'q-'));
  await writeFile(path.join(dir, '1-a.json'), JSON.stringify({ done: ['aaaaaaaaaaaa', 'bbbbbbbbbbbb', '../../etc'] }));
  await writeFile(path.join(dir, '2-b.json'), JSON.stringify({ restore: ['aaaaaaaaaaaa'] }));
  await writeFile(path.join(dir, '3-c.json'), 'not json');
  await writeFile(path.join(dir, 'README.md'), 'hi');
  const q = await readQueue(dir);
  assert.deepEqual(q.done, ['bbbbbbbbbbbb']);
  assert.deepEqual(q.restore, ['aaaaaaaaaaaa']);
  assert.equal(q.files.length, 3);
  assert.deepEqual((await readQueue(path.join(dir, 'nope'))).files, []);
});

test('cards keep the ids of every open copy of their text', () => {
  const page = (id) => ({ id, title: 'ToDo', path: [], last_edited_time: '2026-12-20T00:00:00Z', isListPage: true });
  const a = extractFromBlocks(page('11111111-1111-1111-1111-111111111111'), [block('to_do', 'Call the bank', { edited: '2026-12-01T00:00:00Z' })], { maxWords: 30, maxBulletDepth: 3, actionVerbs: [], keywords: [] });
  const b = extractFromBlocks(page('22222222-2222-2222-2222-222222222222'), [block('to_do', 'call the bank', { edited: '2026-12-02T00:00:00Z' })], { maxWords: 30, maxBulletDepth: 3, actionVerbs: [], keywords: [] });
  const [card] = mergeReminders([...a.found, ...b.found], []);
  assert.equal(card.blocks.length, 2);
  assert.ok(!('block' in card));
});
