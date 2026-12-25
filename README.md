# Nudge: swipe through reminders from your Notion notes

Nudge reads your Notion pages once a day, pulls out things that look like reminders,
and shows them as cards on your iPhone.

- Swipe right (or tap ✓): you'll do it. It moves to the **On it** tab, where you tap **Done** when finished.
- Swipe left (or tap ✕): skip. The card stays in the deck and comes back later.
- ↺ undoes your last swipe. Tap the note name on a card to open that page in Notion.

It runs on plain code. There is no AI and no Claude usage once it's set up.

## How it works

1. A free GitHub job runs every morning at 4 AM Central (`.github/workflows/refresh.yml`), and also
   a few minutes after you tap Done if you turned on removing lines from Notion.
2. It reads every Notion page you shared with your Notion integration, using Notion's official API,
   and finds reminders with simple rules (`scripts/extract.mjs`, settings in `config.json`).
3. It encrypts the list with your passphrase and saves it as `docs/data.enc.json`.
4. The app (`docs/`) is a web page you add to your Home Screen. It downloads that file, unlocks it
   on your phone with your passphrase, and remembers your swipes on your phone.

Your notes are never stored readable anywhere public. The repository is public (GitHub Pages is
free only for public repositories), but the reminder file in it is encrypted with AES-256, and only
your passphrase opens it. Your Notion key stays in GitHub's secret storage.

## What counts as a reminder

- Every unticked checkbox (to-do) in any shared page. Ticked ones are left out.
- Every short bullet on a to-do style page: a page whose title, or a parent's title, contains
  todo, to do, tasks, reminders, pending or casual.
- Bullets anywhere else that start with an action word (send, text, call, buy, register, meet,
  finish, ...) or contain a cue (remember, need to, due, deadline, tomorrow, tmr, ...).
- Rows in a task database with an unticked Done checkbox, or a status that isn't Done.
- Dates are picked up from Notion @date mentions and from text like "December 4th", "1/5" or "tmr".

The same item copied from day to day shows up once. If you tick it off on a newer page, it disappears.
Pages not edited in 180 days are skipped, and so are pages named "Daily Briefing" or "AI".
Change any of this in `config.json`.

These are rules, not understanding. Expect some cards that aren't really tasks (skip them) and
some tasks it misses (a checkbox always works).

## Setup (about 15 minutes, on a computer)

### 1. Make a Notion integration (read only)

1. Go to https://www.notion.so/profile/integrations and choose **New integration**.
2. Name it Nudge, pick your workspace, type **Internal**, and save.
3. Under **Capabilities**, keep only **Read content**. Turn off update, insert, comments and user info.
4. Copy the **Internal Integration Secret**. You'll paste it into GitHub in step 3.

### 2. Share your pages with it

The integration sees only pages you share with it, and their sub-pages.
In Notion, open each top-level page you want scanned (for example ToDos, Social, Rice, Health),
tap **•••** → **Connections** → add **Nudge**. You can also do this from the integration's **Access** tab.

### 3. Put the code on GitHub

1. Sign in to GitHub (or make a free account) and create a new **public** repository, for example `nudge`.
2. Upload everything in this folder. On the repository page choose **Add file → Upload files** and drag
   the folder's contents in.
   The `.github` folder is hidden on a Mac and often gets left behind. If the repository doesn't show
   `.github/workflows/refresh.yml` after uploading, choose **Add file → Create new file**, type
   `.github/workflows/refresh.yml` as the name, and paste that file's contents.
3. **Settings → Secrets and variables → Actions → New repository secret**, twice:
   - `NOTION_TOKEN`: the secret from step 1.
   - `APP_PASSPHRASE`: a passphrase of at least 12 characters that you don't use anywhere else, like
     a short sentence. You'll type it once on your phone.
4. **Settings → Pages**: Source **Deploy from a branch**, branch **main**, folder **/docs**, Save.
5. **Actions** tab: enable workflows if asked, open **Refresh reminders**, and choose **Run workflow**.
   It takes a few minutes. After that it runs by itself every day.

### 4. Add it to your iPhone

1. In Safari, open `https://YOUR-GITHUB-NAME.github.io/nudge/` (Settings → Pages shows the address).
2. Type your passphrase.
3. Tap Share → **Add to Home Screen**. Open it from the Home Screen from now on.

## Optional: tapping Done removes that line from Notion

When this is on, tapping **Done** in the On it tab removes that exact line from Notion, so it
doesn't come back on the next refresh. It takes a few minutes.

How it works: your phone can't talk to Notion directly, so it saves a tiny file in your repository's
`queue/` folder holding only the card's code (no note text). That starts the GitHub job, which
removes the line in Notion and builds a fresh deck.

What gets removed, and what doesn't:
- Only the line on the card. If your daily pages carried the same line forward, every copy of that
  exact text goes, so it doesn't come back from an older page.
- Never a page, and never anything else on the page.
- A line with other lines nested under it is never deleted, because Notion would delete those too.
  A to-do like that gets ticked instead. Any other line like that stays where it is.
- If you edited the line in Notion since the last refresh, it's left alone.
- Database rows (task databases) stay in Notion.

Getting it back: tap **Undo** on a done card (⋯ → Show cards marked done) within 60 days, and the next
run puts the line back where it was. Notion's own page version history also keeps old versions
(7 days on the Free plan, 30 on Plus).

To turn it on:
1. Notion: open https://www.notion.so/profile/integrations, open Nudge, and under **Capabilities** turn
   on **Update content**. Save.
2. GitHub: go to https://github.com/settings/personal-access-tokens/new and make a fine-grained token.
   Name it Nudge phone. Under **Repository access** choose **Only select repositories** and pick your
   nudge repository. Under **Permissions → Repository permissions**, set **Contents** to
   **Read and write**. Leave everything else as is. Generate it and copy it.
3. iPhone: open Nudge, tap ⋯ → **Remove lines from Notion when I tap Done**, and paste the token.

The token stays on your phone, and it can only change files in that one repository. If you lose
your phone, delete the token on GitHub. ⋯ → Stop removing lines from Notion turns it off.

## Good to know

- To refresh right away after editing notes, run the workflow by hand (Actions → Refresh reminders →
  Run workflow; this works in the GitHub iPhone app too), then use ⋯ → Reload reminders.
- Your swipes live on your phone. ⋯ → Copy backup saves them as text you can paste back later.
- If you change a note's wording, Nudge treats it as a new card.
- GitHub turns off scheduled jobs in repositories with no activity for 60 days. The daily refresh
  commits a new file each day, which keeps it active.
- To change your passphrase, update the `APP_PASSPHRASE` secret, run the workflow, then in the app
  choose ⋯ → Lock and forget passphrase and type the new one.

## For tinkering

```
npm test                                   # rules, deck and encryption tests (Node 20+)
NOTION_TOKEN=... APP_PASSPHRASE=... node scripts/fetch-notion.mjs --plain=preview.plain.json
```

The second command writes a readable preview of your reminders to `preview.plain.json` on your
computer. Files ending in `.plain.json` are ignored by git, so don't rename it.
