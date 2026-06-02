# habr RSS article collector

Collects habr articles from habr's **published RSS feed** — not by scraping the
page DOM. No browser, no CSS selectors that rot, no captcha/anti-bot blocks, no
invisible background tab. One HTTP request, parsed to structured records.

This exists because the browser-extension scraper in this repo is a
Facebook-feed DOM scraper; pointing it at habr was fragile (selectors break, the
feed can serve a challenge, progress is invisible). habr publishes RSS, which
makes all of that machinery unnecessary for articles.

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

## Accumulation & dedup

In JSON mode the output file is the canonical store: re-running merges new
articles and dedups by `link`, so it grows over time (like a buffer). CSV mode
is a one-shot export of the current feed (no merge).

## Limits (stated honestly)

- RSS carries articles only — **no comments**, no like/repost counts.
- `summary` is the feed's lead/preview, not always the full article body.
- The feed returns the most recent ~N articles per request; run on a schedule
  (cron / Task Scheduler) to accumulate history into the JSON store.
