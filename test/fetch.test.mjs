import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { block } from './fixtures.mjs';
import { decryptJSON } from '../docs/crypto.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
const page = (id, title, parent, edited = '2026-12-20T00:00:00.000Z') => ({
  object: 'page', id, last_edited_time: edited, parent,
  properties: { title: { type: 'title', title: [{ plain_text: title }] } },
});

test('daily job reads a fake Notion, follows pages and retries, and writes an encrypted file', async () => {
  const objects = [
    page('p-todos', 'ToDos', { type: 'workspace' }),
    { object: 'database', id: 'db-fall', title: [{ plain_text: 'ToDo Fall Sem' }], parent: { type: 'page_id', page_id: 'p-todos' }, last_edited_time: '2026-12-20T00:00:00.000Z' },
    page('p-day', 'Dec 20', { type: 'database_id', database_id: 'db-fall' }),
    page('p-social', 'Social', { type: 'workspace' }),
    page('p-casual', 'Casual', { type: 'page_id', page_id: 'p-social' }),
    page('p-brief', 'Daily Briefing', { type: 'workspace' }),
    page('p-old', 'Old notes', { type: 'workspace' }, '2025-01-01T00:00:00.000Z'),
  ];
  const content = {
    'p-day': [
      block('bulleted_list_item', 'finish setup and announcement'),
      block('to_do', 'email the professor about homework', { children: [block('to_do', 'attach the screenshot')] }),
    ],
    'p-casual': [block('bulleted_list_item', 'gift for Jo')],
    'p-brief': [block('to_do', 'should never be read')],
    'p-old': [block('to_do', 'too old')],
    'p-todos': [],
    'p-social': [],
  };
  // Nested children are fetched by block id.
  for (const list of Object.values(content)) for (const b of list) if (b.children) { content[b.id] = b.children; delete b.children; }
  let throttled = false;
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    assert.equal(req.headers.authorization, 'Bearer secret_test');
    if (!throttled) { throttled = true; res.writeHead(429, { 'retry-after': '0' }); return res.end('{}'); }
    if (req.url === '/v1/search') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const { start_cursor } = JSON.parse(body);
        const half = start_cursor ? objects.slice(4) : objects.slice(0, 4);
        res.end(JSON.stringify({ results: half, has_more: !start_cursor, next_cursor: start_cursor ? null : 'next' }));
      });
      return;
    }
    const m = req.url.match(/^\/v1\/blocks\/([^/]+)\/children/);
    if (m && content[m[1]]) return res.end(JSON.stringify({ results: content[m[1]], has_more: false }));
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => server.listen(0, r));
  process.env.NOTION_API_BASE = `http://127.0.0.1:${server.address().port}`;
  process.env.NOTION_MIN_GAP_MS = '0';
  const { run } = await import('../scripts/fetch-notion.mjs');
  const logs = [];
  const { box, payload } = await run({ token: 'secret_test', passphrase: 'a long test passphrase', config, now: new Date('2026-12-25T10:00:00Z'), log: (m) => logs.push(m) });
  server.close();

  const texts = payload.reminders.map((r) => r.text).sort();
  assert.deepEqual(texts, ['attach the screenshot', 'email the professor about homework', 'finish setup and announcement', 'gift for Jo']);
  const casual = payload.reminders.find((r) => r.text === 'gift for Jo');
  assert.deepEqual(casual.path, ['Social']);
  const day = payload.reminders.find((r) => r.text.startsWith('finish'));
  assert.deepEqual(day.path, ['ToDos', 'ToDo Fall Sem']);
  assert.ok(!hits.some((u) => u.includes('p-brief') || u.includes('p-old')), 'ignored and old pages are not read');
  const opened = await decryptJSON(box, 'a long test passphrase');
  assert.equal(opened.reminders.length, 4);
  assert.match(logs[0], /Reminders: 4/);
});
