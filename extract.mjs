// Rule-based reminder extraction. No AI: plain pattern matching on Notion blocks.
import { createHash } from 'node:crypto';

const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4,
  jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

export function richText(rt = []) {
  return rt.map((r) => r.plain_text ?? r.text?.content ?? '').join('');
}

/** Date mentions inside Notion rich text (@date). Returns 'YYYY-MM-DD' or null. */
export function mentionDate(rt = []) {
  for (const r of rt) {
    if (r.type === 'mention' && r.mention?.type === 'date' && r.mention.date?.start) {
      return r.mention.date.start.slice(0, 10);
    }
  }
  return null;
}

function iso(d) {
  return d.toISOString().slice(0, 10);
}

/** Pick the year that puts month/day nearest to the reference date. */
function nearestYear(month, day, ref) {
  let best = null;
  for (const y of [ref.getUTCFullYear() - 1, ref.getUTCFullYear(), ref.getUTCFullYear() + 1]) {
    const d = new Date(Date.UTC(y, month, day));
    if (d.getUTCMonth() !== month) continue; // invalid day
    if (!best || Math.abs(d - ref) < Math.abs(best - ref)) best = d;
  }
  return best;
}

/** Finds a date written in plain text, like "December 4th", "dec 3", "12/04", "tmr". */
export function textDate(text, refIso) {
  const ref = refIso ? new Date(refIso) : new Date();
  const t = text.toLowerCase();
  const m1 = t.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (m1) {
    const d = nearestYear(MONTHS[m1[1]], Number(m1[2]), ref);
    if (d) return iso(d);
  }
  const m2 = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (m2) {
    const mo = Number(m2[1]) - 1;
    const day = Number(m2[2]);
    if (mo >= 0 && mo < 12 && day >= 1 && day <= 31) {
      if (m2[3]) {
        const y = m2[3].length === 2 ? 2000 + Number(m2[3]) : Number(m2[3]);
        const d = new Date(Date.UTC(y, mo, day));
        if (d.getUTCMonth() === mo) return iso(d);
      } else {
        const d = nearestYear(mo, day, ref);
        if (d) return iso(d);
      }
    }
  }
  if (/\b(tmr|tmrw|tomorrow)\b/.test(t)) {
    return iso(new Date(ref.getTime() + 86400000));
  }
  if (/\btoday\b|\btonight\b/.test(t)) return iso(ref);
  return null;
}

export function normalize(text) {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function reminderId(text) {
  return createHash('sha1').update(normalize(text)).digest('hex').slice(0, 12);
}

export function cleanText(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[.…]{3,}\s*$/u, '')
    .replace(/^[\s•\-–*]+/, '')
    .trim();
}

function hasPhrase(lower, phrases) {
  return phrases.some((p) => {
    const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^\\p{L}])${esc}($|[^\\p{L}])`, 'u').test(lower);
  });
}

function startsWithVerb(lower, verbs) {
  // Allow a name and an arrow first, like "Kenza—> call her".
  const stripped = lower.replace(/^[^a-z]*/, '');
  const afterArrow = stripped.split(/—>|->|→|:/).map((s) => s.trim().replace(/^[^a-z]*/, ''));
  return afterArrow.some((part) => verbs.some((v) => part === v || part.startsWith(v + ' ')));
}

export function matchesKeyword(title, keywords) {
  const t = (title || '').toLowerCase().trim();
  return keywords.some((k) => {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^\\p{L}])${esc}($|[^\\p{L}])`, 'u').test(t);
  });
}

const LIST_TYPES = new Set(['bulleted_list_item', 'numbered_list_item', 'toggle']);
const TEXT_TYPES = new Set(['paragraph', 'callout', 'heading_1', 'heading_2', 'heading_3']);
const SKIP_TYPES = new Set(['child_page', 'child_database', 'code', 'table', 'table_row', 'equation', 'quote']);

/**
 * Walk one page's block tree and return candidate reminders plus completed texts.
 * page: { id, title, path: [titles], url, last_edited_time, isListPage }
 */
export function extractFromBlocks(page, blocks, config) {
  const found = [];
  const completed = [];

  function visit(list, depth) {
    for (const b of list || []) {
      const type = b.type;
      if (SKIP_TYPES.has(type)) continue;
      const data = b[type] || {};
      const rt = data.rich_text || [];
      const raw = richText(rt);
      const text = cleanText(raw);
      const lower = text.toLowerCase();
      const edited = b.last_edited_time || page.last_edited_time;
      const words = text ? text.split(/\s+/).length : 0;
      const usable = text.length >= 3 && words <= config.maxWords && /\p{L}/u.test(text);
      let kind = null;

      if (type === 'to_do' && usable) {
        if (data.checked) completed.push({ key: normalize(text), edited });
        else kind = 'todo';
      } else if (LIST_TYPES.has(type) && usable && depth < config.maxBulletDepth) {
        const looksLikeLabel = words <= 2 && (b.has_children || /:$/.test(text));
        if (!looksLikeLabel) {
          if (page.isListPage && depth <= 1) kind = 'list';
          else if (startsWithVerb(lower, config.actionVerbs) || hasPhrase(lower, config.keywords)) kind = 'note';
          else if (mentionDate(rt) && words <= 20) kind = 'note';
        }
      } else if (TEXT_TYPES.has(type) && usable) {
        if (hasPhrase(lower, config.keywords) && (startsWithVerb(lower, config.actionVerbs) || hasPhrase(lower, ['todo', 'to do', 'remember', "don't forget", 'dont forget', 'reminder', 'deadline', 'due', 'need to']))) {
          kind = 'note';
        }
      }

      if (kind) {
        const id = b.id.replace(/-/g, '');
        found.push({
          id: reminderId(text),
          key: normalize(text),
          block: { id: b.id, kids: !!b.has_children },
          text,
          kind,
          due: mentionDate(rt) || textDate(text, edited),
          edited,
          made: b.created_time || edited,
          page: page.title || 'Untitled',
          path: page.path || [],
          url: `https://www.notion.so/${page.id.replace(/-/g, '')}#${id}`,
        });
      }
      if (b.children) visit(b.children, depth + (LIST_TYPES.has(type) || type === 'to_do' ? 1 : 0));
    }
  }

  visit(blocks, 0);
  return { found, completed };
}

/** Rows of a task database: an unticked checkbox, or a status that isn't done. */
export function extractFromRow(page, row) {
  const props = row.properties || {};
  let title = '';
  let due = null;
  let isTask = false;
  let isDone = false;
  for (const [name, p] of Object.entries(props)) {
    const n = name.toLowerCase();
    if (p.type === 'title') title = cleanText(richText(p.title));
    if (p.type === 'date' && p.date?.start && !due) due = p.date.start.slice(0, 10);
    if (p.type === 'checkbox' && /done|complete|finished|check/.test(n)) {
      isTask = true;
      if (p.checkbox) isDone = true;
    }
    if (p.type === 'status' && p.status) {
      isTask = true;
      if (/done|complete|finished|closed|archived/i.test(p.status.name)) isDone = true;
    }
  }
  if (!isTask || !title) return null;
  if (isDone) return { completed: { key: normalize(title), edited: row.last_edited_time } };
  return {
    reminder: {
      id: reminderId(title),
      key: normalize(title),
      text: title,
      kind: 'todo',
      due,
      edited: row.last_edited_time,
      made: row.created_time || row.last_edited_time,
      page: page.path?.at(-1) || 'Database',
      path: page.path || [],
      url: `https://www.notion.so/${row.id.replace(/-/g, '')}`,
    },
  };
}

/**
 * Merge candidates from all pages. Copies of one item (daily pages that carry
 * yesterday's list forward) become one card from the most recent copy. An item
 * ticked off anywhere more recently than its newest open copy is dropped.
 */
export function mergeReminders(found, completed) {
  const doneAt = new Map();
  for (const c of completed) {
    if (!doneAt.has(c.key) || c.edited > doneAt.get(c.key)) doneAt.set(c.key, c.edited);
  }
  const byKey = new Map();
  for (const f of found) {
    const prev = byKey.get(f.key);
    const blocks = [...(prev?.blocks || []), ...(f.block ? [f.block] : [])];
    // made: when the oldest copy was written, so a line carried forward keeps its real age.
    const made = [prev?.made, f.made].filter(Boolean).sort()[0];
    if (!prev || f.edited > prev.edited) byKey.set(f.key, { ...f, blocks, made, copies: (prev?.copies || 0) + 1 });
    else { prev.copies += 1; prev.blocks = blocks; prev.made = made; }
  }
  const out = [];
  for (const r of byKey.values()) {
    const d = doneAt.get(r.key);
    if (d && d >= r.edited) continue;
    // blocks: every open copy of this exact text, so Done can remove all of them.
    const { key, block, ...rest } = r;
    out.push(rest);
  }
  out.sort((a, b) => (b.edited || '').localeCompare(a.edited || ''));
  return out;
}
