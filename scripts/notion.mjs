// Small Notion API client with polite pacing and retries. Plain fetch, no packages.
const VERSION = '2022-06-28';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;

export async function notion(token, method, urlPath, body) {
  const API = process.env.NOTION_API_BASE || 'https://api.notion.com';
  const gap = Number(process.env.NOTION_MIN_GAP_MS ?? 340); // Notion allows about 3 requests a second
  for (let attempt = 0; attempt < 6; attempt++) {
    const wait = lastCall + gap - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    const res = await fetch(API + urlPath, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': VERSION,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return res.json();
    if (res.status === 429 || res.status >= 500) {
      const after = Number(res.headers.get('retry-after')) || 2 ** attempt;
      await sleep(after * 1000);
      continue;
    }
    const text = await res.text();
    const err = new Error(`Notion ${method} ${urlPath.split('?')[0]} failed: ${res.status} ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  throw new Error(`Notion ${method} ${urlPath.split('?')[0]} kept failing after retries`);
}
