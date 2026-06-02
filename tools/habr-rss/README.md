# habr RSS article collector

Collects habr articles from habr's **published RSS feed** — not by scraping the
page DOM. No browser, no CSS selectors that rot, no captcha/anti-bot blocks, no
invisible background tab. One HTTP request, parsed to structured records.

This exists because the browser-extension scraper in this repo is a
Facebook-feed DOM scraper; pointing it at habr was fragile (selectors break, the
feed can serve a challenge, progress is invisible). habr publishes RSS, which
makes all of that machinery unnecessary for articles.

## Easiest way — no terminal (Windows)

**Double-click `collect.cmd`.** It collects the latest habr articles *with full
text*, saves them to `habr-articles.json` next to it, and opens the file. Run it
again any time — it adds new articles and skips duplicates. (Needs Node.js
installed once, from https://nodejs.org.)

Everything below is for running it from a terminal / customizing it.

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

# cap how many items to take this run
node collect.mjs --max 10

# also fetch each article's FULL body text (one polite request per article)
node collect.mjs --full
node collect.mjs --full --delay 800   # gentler pacing between page fetches
```

## Output

JSON array (or CSV with the same columns). One record per article:

| field | meaning |
|---|---|
| `id` / `link` | article URL (used as the dedup key) |
| `title` | article title |
| `author` | author (`dc:creator`) |
| `date` | publish date, ISO-8601 |
| `hubs` | hub/category tags |
| `summary` | lead/preview text, HTML stripped, up to 500 chars |
| `text` | **full article body** (only with `--full`); HTML stripped to plain text |

## Accumulation & dedup

In JSON mode the output file is the canonical store: re-running merges new
articles and dedups by `link`, so it grows over time (like a buffer). CSV mode
is a one-shot export of the current feed (no merge).

## Limits (stated honestly)

- RSS carries articles only — **no comments**, no like/repost counts.
- Without `--full`, `summary` is the feed's lead/preview. With `--full` the tool
  fetches each article page and extracts the full body into `text` — one extra
  HTTP request per article, done sequentially with a `--delay` (default 400 ms)
  to stay polite. `--full` enriches the current feed's articles that don't yet
  have body text (bounded to the feed size).
- The feed returns the most recent ~N articles per request; run on a schedule
  (cron / Task Scheduler) to accumulate history into the JSON store.
