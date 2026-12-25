import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractFromBlocks, mergeReminders, textDate, extractFromRow, matchesKeyword } from '../scripts/extract.mjs';
import { block, dateMention } from './fixtures.mjs';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
const page = (over = {}) => ({ id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', title: 'Project notes', path: ['School'], last_edited_time: '2026-12-20T10:00:00.000Z', isListPage: false, ...over });

test('unticked to-dos become reminders, ticked ones do not', () => {
  const { found, completed } = extractFromBlocks(page(), [
    block('to_do', 'register for classes next semester'),
    block('to_do', 'pay rent', { checked: true }),
  ], config);
  assert.deepEqual(found.map((f) => f.text), ['register for classes next semester']);
  assert.equal(found[0].kind, 'todo');
  assert.equal(completed.length, 1);
});

test('bullets in an ordinary page need an action word or keyword', () => {
  const { found } = extractFromBlocks(page(), [
    block('bulleted_list_item', 'Budget is about 250 servings'),
    block('bulleted_list_item', 'Send the playlist to Sam'),
    block('bulleted_list_item', 'Remember the deposit is due friday'),
    block('bulleted_list_item', 'Alex —> call and confirm the room'),
    block('paragraph', 'Long thoughts about the semester without any task in them'),
  ], config);
  assert.deepEqual(found.map((f) => f.text), ['Send the playlist to Sam', 'Remember the deposit is due friday', 'Alex —> call and confirm the room']);
});

test('every short bullet counts on a to-do style page', () => {
  const { found } = extractFromBlocks(page({ title: 'Casual', isListPage: true }), [
    block('bulleted_list_item', 'gift for Jo'),
    block('bulleted_list_item', 'Supplies', { children: [block('bulleted_list_item', 'milk')] }),
    block('bulleted_list_item', '…….'),
  ], config);
  assert.deepEqual(found.map((f) => f.text), ['gift for Jo', 'milk']);
});

test('labels, long text and placeholders are left out', () => {
  const long = 'Turn messy brain dumps into a prioritized weekly plan by pasting scattered notes every Monday to sort urgent items flag tasks you are procrastinating on and pick your top three weekly anchors for the week';
  const { found } = extractFromBlocks(page({ isListPage: true }), [
    block('bulleted_list_item', 'Ideas:'),
    block('bulleted_list_item', long),
    block('bulleted_list_item', '   '),
  ], config);
  assert.equal(found.length, 0);
});

test('dates: Notion @date mentions and written dates', () => {
  const { found } = extractFromBlocks(page(), [
    block('to_do', 'Submit lab report ', { mention: dateMention('2027-01-08') }),
    block('to_do', 'baking night December 4th'),
  ], config);
  assert.equal(found[0].due, '2027-01-08');
  assert.equal(found[1].due, '2026-12-04');
  assert.equal(textDate('call mom tmr', '2026-12-20T10:00:00Z'), '2026-12-21');
  assert.equal(textDate('due 1/5', '2026-12-20T10:00:00Z'), '2027-01-05');
  assert.equal(textDate('nothing here', '2026-12-20T10:00:00Z'), null);
});

test('copies carried forward across daily pages merge, and ticking the newest copy removes it', () => {
  const a = extractFromBlocks(page({ id: '11111111-1111-1111-1111-111111111111' }), [
    block('to_do', 'Text Naomi back', { edited: '2026-12-01T00:00:00Z' }),
    block('to_do', 'Cancel trial in May', { edited: '2026-12-01T00:00:00Z' }),
  ], config);
  const b = extractFromBlocks(page({ id: '22222222-2222-2222-2222-222222222222' }), [
    block('to_do', 'text naomi back!', { edited: '2026-12-02T00:00:00Z' }),
    block('to_do', 'Cancel trial in May', { checked: true, edited: '2026-12-02T00:00:00Z' }),
  ], config);
  const merged = mergeReminders([...a.found, ...b.found], [...a.completed, ...b.completed]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, 'text naomi back!');
  assert.equal(merged[0].copies, 2);
  assert.match(merged[0].url, /^https:\/\/www\.notion\.so\/2222/);
});

test('task database rows use their checkbox or status', () => {
  const row = (checked) => ({ id: 'r1', last_edited_time: '2026-12-20T00:00:00Z', properties: { Name: { type: 'title', title: [{ plain_text: 'Book flights' }] }, Done: { type: 'checkbox', checkbox: checked }, When: { type: 'date', date: { start: '2027-01-02' } } } });
  assert.equal(extractFromRow(page(), row(false)).reminder.due, '2027-01-02');
  assert.ok(extractFromRow(page(), row(true)).completed);
  assert.equal(extractFromRow(page(), { id: 'x', properties: { Name: { type: 'title', title: [{ plain_text: 'Sept 1' }] } } }), null);
});

test('page keyword matching uses whole words', () => {
  assert.ok(matchesKeyword('ToDo Fall Sem 2026', config.listPageKeywords));
  assert.ok(matchesKeyword('Pending Tasks', config.listPageKeywords));
  assert.ok(matchesKeyword('AI', config.ignorePageKeywords));
  assert.ok(!matchesKeyword('Daily Training', config.ignorePageKeywords));
  assert.ok(!matchesKeyword('Email drafts', config.ignorePageKeywords));
});
