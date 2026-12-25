// Made-up notes shaped like real Notion API blocks.
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const rt = (text, extra = []) => [{ type: 'text', plain_text: text, text: { content: text } }, ...extra];
export const block = (type, text, opts = {}) => ({
  object: 'block', id: id(), type, has_children: !!opts.children,
  last_edited_time: opts.edited || '2026-12-20T10:00:00.000Z',
  [type]: { rich_text: typeof text === 'string' ? rt(text, opts.mention ? [opts.mention] : []) : text, ...(type === 'to_do' ? { checked: !!opts.checked } : {}) },
  ...(opts.children ? { children: opts.children } : {}),
});
export const dateMention = (start) => ({ type: 'mention', plain_text: start, mention: { type: 'date', date: { start } } });
