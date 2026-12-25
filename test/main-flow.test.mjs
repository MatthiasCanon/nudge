import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, cp, readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptJSON } from '../docs/crypto.js';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rt = (t) => [{ type: 'text', plain_text: t }];
const PASS = 'test passphrase long enough';

test('full daily run: build cards, tap Done on the phone, next run removes the line and the card', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nudge-'));
  for (const f of ['scripts', 'docs', 'config.json', 'package.json']) await cp(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  await mkdir(path.join(dir, 'queue'));

  const page = { object: 'page', id: 'p1', last_edited_time: '2026-12-20T00:00:00.000Z', parent: { type: 'workspace' }, properties: { title: { type: 'title', title: rt('ToDo') } } };
  const blocks = {
    'b-1': { object: 'block', id: 'b-1', type: 'to_do', has_children: false, archived: false, last_edited_time: '2026-12-20T00:00:00.000Z', to_do: { rich_text: rt('pay the phone bill'), checked: false } },
    'b-2': { object: 'block', id: 'b-2', type: 'to_do', has_children: false, archived: false, last_edited_time: '2026-12-20T00:00:00.000Z', to_do: { rich_text: rt('book dentist'), checked: false } },
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/v1/search') return res.end(JSON.stringify({ results: [page], has_more: false }));
      if (req.url.startsWith('/v1/blocks/p1/children')) return res.end(JSON.stringify({ results: Object.values(blocks).filter((b) => !b.archived), has_more: false }));
      const m = req.url.match(/^\/v1\/blocks\/([^/?]+)$/);
      const b = m && blocks[m[1]];
      if (!b) { res.writeHead(404); return res.end('{}'); }
      if (req.method === 'DELETE') b.archived = true;
      res.end(JSON.stringify(b));
    });
  });
  await new Promise((r) => server.listen(0, r));
  const env = { ...process.env, NOTION_TOKEN: 't', APP_PASSPHRASE: PASS, NOTION_API_BASE: `http://127.0.0.1:${server.address().port}`, NOTION_MIN_GAP_MS: '0' };
  const script = path.join(dir, 'scripts', 'fetch-notion.mjs');

  await run(process.execPath, [script], { env, cwd: dir });
  let data = await decryptJSON(JSON.parse(await readFile(path.join(dir, 'docs', 'data.enc.json'), 'utf8')), PASS);
  assert.equal(data.reminders.length, 2);
  const bill = data.reminders.find((r) => r.text === 'pay the phone bill');

  // What the phone uploads: only the card id.
  await writeFile(path.join(dir, 'queue', '1767000000000-abc123.json'), JSON.stringify({ done: [bill.id], restore: [] }));
  const { stdout } = await run(process.execPath, [script], { env, cwd: dir });
  server.close();
  assert.match(stdout, /Removed 1 lines/);
  assert.ok(!stdout.includes('phone bill'));
  assert.equal(blocks['b-1'].archived, true);
  assert.equal(blocks['b-2'].archived, false);
  data = await decryptJSON(JSON.parse(await readFile(path.join(dir, 'docs', 'data.enc.json'), 'utf8')), PASS);
  assert.deepEqual(data.reminders.map((r) => r.text), ['book dentist']);
  assert.equal(data.removed[0].block, 'b-1');
  assert.deepEqual(await readdir(path.join(dir, 'queue')), [], 'handled queue files are cleared');
});
