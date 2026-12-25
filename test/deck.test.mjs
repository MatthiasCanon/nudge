import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeck, onIt, swipe, markSeen, prune } from '../docs/deck.js';
import { encryptJSON, decryptJSON } from '../docs/crypto.js';

const now = new Date('2026-12-25T15:00:00Z').getTime();
const R = [
  { id: 'a', text: 'A', edited: '2026-12-20' },
  { id: 'b', text: 'B', edited: '2026-12-22' },
  { id: 'c', text: 'C', edited: '2026-12-10', due: '2026-12-26' },
];

test('urgent first, then newest; skipped cards stay but move to the back', () => {
  let s = {};
  assert.deepEqual(buildDeck(R, s, now).map((r) => r.id), ['c', 'b', 'a']);
  s = swipe(s, 'b', 'skip', now);
  assert.deepEqual(buildDeck(R, s, now).map((r) => r.id), ['c', 'a', 'b']);
  s = swipe(s, 'c', 'yes', now);
  assert.deepEqual(buildDeck(R, s, now).map((r) => r.id), ['a', 'b']);
  assert.deepEqual(onIt(R, s).map((r) => r.id), ['c']);
  s = swipe(s, 'c', 'done', now);
  assert.equal(onIt(R, s).length, 0);
  assert.equal(s.b.skips, 1);
});

test('choices survive a refresh because they are keyed by stable ids', () => {
  let s = swipe({}, 'a', 'skip', now);
  const refreshed = [...R, { id: 'd', text: 'D new', edited: '2026-12-25' }];
  const deck = buildDeck(refreshed, s, now).map((r) => r.id);
  assert.equal(deck.at(-1), 'a');
  assert.equal(deck[0], 'c');
});

test('new cards are flagged for a day', () => {
  const first = markSeen(R, {}, now);
  assert.equal(first.fresh.size, 3);
  const later = markSeen(R, first.seen, now + 2 * 86400000);
  assert.equal(later.fresh.size, 0);
});

test('saved choices for vanished cards are dropped after 60 days', () => {
  let s = swipe({}, 'zzz', 'skip', now);
  s = prune(s, R, now);
  assert.ok(s.zzz);
  s = prune(s, R, now + 61 * 86400000);
  assert.ok(!s.zzz);
});

test('encryption round trip, and a wrong passphrase fails', async () => {
  const box = await encryptJSON({ hello: 'world' }, 'correct horse battery');
  assert.deepEqual(await decryptJSON(box, 'correct horse battery'), { hello: 'world' });
  await assert.rejects(decryptJSON(box, 'wrong passphrase!!'));
  assert.ok(!JSON.stringify(box).includes('world'));
});
