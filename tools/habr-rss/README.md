# habr RSS article collector

Collects habr articles from habr's **published RSS feed** — not by scraping the
page DOM. No browser, no CSS selectors that rot, no captcha/anti-bot blocks, no
invisible background tab. One HTTP request, parsed to structured records.

This exists because the browser-extension scraper in this repo is a
Facebook-feed DOM scraper; pointing it at habr was fragile (selectors break, the
feed can serve a challenge, progress is invisible). habr publishes RSS, which
makes all of that machinery unnecessary for articles.

## Easiest way — no terminal (Windows)

**Double-click `collect.cmd`.** It reads `config.json`, collects the articles
*with full text + metadata*, saves them to `habr-articles.json`, builds a
searchable reader **`habr-articles.html`**, and opens it — search across titles,
**full text, and comments** (with a match snippet showing where it hit), sort by
newest or most-discussed, click any tag to filter to that hub (with a live
"N of M match" count), and expand each article's body and comment threads. Run
it again
any time — it adds new articles and skips duplicates. (Needs Node.js installed
once, from https://nodejs.org.)

To just **read** what you already collected — instantly, offline, no waiting —
double-click **`read.cmd`** (it rebuilds and opens the reader from the saved JSON).

For **everything in one page** — habr + Reddit together, search across both, click
the `habr`/`reddit` tag to filter by source — double-click **`read-all.cmd`**.

To export your archive to **Markdown** — one `.md` per article (YAML frontmatter +
full body + threaded comments) for Obsidian/Logseq/any notes app — double-click
**`to-markdown.cmd`** (writes a `markdown/` folder and opens it).

## Configure (tags / hubs)

Edit **`config.json`** — no code, no flags:

```jsonc
{
  "hubs": ["python", "programming"],  // collect these hubs/tags (empty = all articles)
  "feeds": [],                         // optional: explicit RSS URLs
  "fullText": true,                    // fetch the full article body + metadata
  "comments": true,                    // also fetch the comment thread (JSON API)
  "html": true,                        // also build a searchable habr-articles.html reader
  "out": "habr-articles.json",
  "max": 0,                            // 0 = no cap
  "delayMs": 400                       // pause between article fetches
}
```

A hub's **alias** is the last part of its habr URL: `habr.com/ru/hubs/`**`python`**`/`
→ put `"python"` in `hubs`. Several hubs are merged and de-duplicated. Leave
`hubs` empty to collect the all-articles feed.

## Run it automatically (optional)

Double-click **`schedule.cmd`** to collect once a day (09:00 by default, while
you're logged in) — the archive grows on its own, no clicking. Stop it with
**`unschedule.cmd`**. For a different time, run from a terminal: `schedule.cmd 18:30`.
Scheduled runs are quiet (no window), collect **both** habr and Reddit (whatever
each config has set), and append to `collector.log`.

Everything below is for running it from a terminal.

## Requirements

Node 18+ (uses native `fetch` and ES modules). No `npm install` needed.

## Usage

```bash
# all Russian-language articles -> habr-articles.json (accumulates on re-run)
node collect.mjs

# choose the output file
node collect.mjs --out data/habr.json

# CSV export of the current feed
node collect.mjs --format csv --out habr.csv

# a specific feed (open the page on habr, click its RSS icon, paste the URL)
node collect.mjs --url https://habr.com/ru/rss/articles/?fl=all

# collect specific hubs/tags (overrides config.json)
node collect.mjs --hubs python,programming

# skip full body for a quick run (full text is ON by default)
node collect.mjs --no-full

# cap how many items to take this run
node collect.mjs --max 10
```

CLI flags override `config.json`; `config.json` overrides built-in defaults.

## Output

JSON array (or CSV with the same columns). One record per article:

| field | meaning |
|---|---|
| `id` / `link` | article URL (used as the dedup key) |
| `title` | article title |
| `author` | author (`dc:creator`) |
| `date` | publish date from the feed, ISO-8601 |
| `hubs` | hub/category tags |
| `summary` | lead/preview text, HTML stripped, up to 500 chars |
| `text` | **full article body** (when `fullText` on — the default); HTML stripped to plain text |
| `datePublished` / `dateModified` | precise timestamps from the article (full mode) |
| `image` | lead image URL (full mode) |
| `commentCount` | number of comments (comments mode) |
| `comments` | full thread: `{author, time, score, level, parentId, text}` per comment (comments mode) |

## Accumulation & dedup

In JSON mode the output file is the canonical store: re-running merges new
articles and dedups by `link`, so it grows over time (like a buffer). CSV mode
is a one-shot export of the current feed (no merge).

## Limits (stated honestly)

- **Comments** are collected from habr's public JSON API (`/kek/v2/articles/<id>/comments/`)
  when `comments` is on — author, text, score, and thread level per comment. The
  reader shows them threaded under each article. (No like/repost counts on articles.)
- Without `--full`, `summary` is the feed's lead/preview. With `--full` the tool
  fetches each article page and extracts the full body into `text` — one extra
  HTTP request per article, done sequentially with a `--delay` (default 400 ms)
  to stay polite. `--full` enriches the current feed's articles that don't yet
  have body text (bounded to the feed size).
- The feed returns the most recent ~N articles per request; run on a schedule
  (cron / Task Scheduler) to accumulate history into the JSON store.

## Reddit (second source)

Reddit posts are collected the same way — via RSS, into the **same record shape**,
so the searchable reader, CSV, and Markdown export all work on them too.

1. Edit **`reddit.config.json`**: `"subreddits": ["programming", "webdev"]`, and
   `"sort"` = `hot` / `new` / `top` / `rising`.
2. Double-click **`reddit.cmd`** → writes `reddit-posts.json` + a
   `reddit-posts.html` reader and opens it.

**Honest limit: posts only — no comments.** Reddit's JSON API is OAuth-gated (403
for unauthenticated clients), so comments would need a registered Reddit app
(client id/secret). The public `.rss` feeds this uses carry the post title,
author, date, subreddit, and body — but not comments or scores. (habr, by
contrast, has an open comments API, so habr comments *are* collected.)

## Self-test (for maintainers)

`node selftest.mjs` runs an offline check of the parsing, body extraction,
JSON-LD reading, HTML rendering, and CSV escaping against fixtures (no network).
Run it after editing `collect.mjs` — it exits non-zero on any regression.
