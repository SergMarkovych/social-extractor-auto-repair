#!/usr/bin/env node
// ============================================================================
// habr article collector via RSS. No browser, no DOM scraping, no selectors,
// no captcha/blocks. Fetches habr's published RSS feed, parses articles,
// dedups by link, and accumulates into a JSON store (or exports CSV).
//
// Usage:
//   node collect.mjs                              # all articles -> habr-articles.json
//   node collect.mjs --out data/habr.json         # choose output file
//   node collect.mjs --format csv --out habr.csv  # CSV export of the current feed
//   node collect.mjs --url <rss-url>              # any habr RSS feed (hub/user/etc.)
//   node collect.mjs --max 10                     # cap items this run
//
// Default feed: all Russian-language articles. To collect a specific hub or
// author, open that page on habr, click its RSS icon, and pass it via --url.
//
// Accumulation: in JSON mode the output file is the canonical store — re-running
// merges new articles and dedups by link, so it grows over time like a buffer.
// CSV mode is a one-shot export of the current feed (no merge).
// ============================================================================

import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const UA = "habr-rss-collector/1.0 (+personal article archive)";
const DEFAULT_FEED = "https://habr.com/ru/rss/articles/?fl=ru";

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const feedUrl = arg("url", DEFAULT_FEED);
const outFile = arg("out", "habr-articles.json");
const format = (arg("format", "json") || "json").toLowerCase();
const max = Number(arg("max", "0")) || 0;

function decodeText(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&laquo;/g, "«")
    .replace(/&raquo;/g, "»")
    .replace(/&mdash;/g, "—")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decodeText(m[1]) : "";
}

function tagAll(block, name) {
  const re = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "ig");
  const out = [];
  let m;
  while ((m = re.exec(block))) out.push(decodeText(m[1]));
  return out;
}

function toIso(raw) {
  const t = Date.parse(raw);
  return Number.isNaN(t) ? raw : new Date(t).toISOString();
}

function parseItems(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[1];
    const link = tag(b, "link") || tag(b, "guid");
    if (!link) continue;
    items.push({
      id: link,
      title: tag(b, "title"),
      author: tag(b, "dc:creator") || tag(b, "author"),
      date: toIso(tag(b, "pubDate")),
      link,
      hubs: tagAll(b, "category"),
      summary: tag(b, "description").slice(0, 500),
    });
  }
  return items;
}

function toCsv(rows) {
  const cols = ["date", "author", "title", "link", "hubs", "summary"];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = cols.join(",");
  const body = rows.map((r) =>
    cols.map((c) => esc(Array.isArray(r[c]) ? r[c].join("|") : r[c])).join(","),
  );
  return [head, ...body].join("\n");
}

async function main() {
  process.stdout.write(`Fetching ${feedUrl}\n`);
  const res = await fetch(feedUrl, {
    headers: { "User-Agent": UA, "Accept-Language": "ru,en;q=0.9" },
  });
  if (!res.ok) {
    console.error(`HTTP ${res.status} ${res.statusText}`);
    process.exit(1);
  }
  const xml = await res.text();
  let fresh = parseItems(xml);
  if (max > 0) fresh = fresh.slice(0, max);
  if (!fresh.length) {
    console.error("No <item> entries parsed — is this a habr RSS URL?");
    process.exit(1);
  }

  // JSON mode: merge with the existing store and dedup by link (buffer-like).
  let existing = [];
  if (format === "json" && existsSync(outFile)) {
    try {
      const parsed = JSON.parse(readFileSync(outFile, "utf8"));
      if (Array.isArray(parsed)) existing = parsed;
    } catch {
      /* corrupt/empty store — start fresh */
    }
  }
  const seen = new Set(existing.map((r) => r.id));
  const added = fresh.filter((r) => !seen.has(r.id));
  const merged = format === "json" ? [...existing, ...added] : fresh;

  const dir = dirname(outFile);
  if (dir && dir !== "." && !existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(outFile, format === "csv" ? toCsv(merged) : JSON.stringify(merged, null, 2), "utf8");

  console.log(
    `\nfeed items: ${fresh.length} | new this run: ${added.length} | total in ${outFile}: ${merged.length}`,
  );
  const show = (format === "json" ? added : fresh).slice(0, 3);
  if (show.length) {
    console.log("\nsample:");
    for (const r of show) {
      console.log(`  - [${(r.date || "").slice(0, 10)}] ${r.author || "(no author)"} — ${r.title}`);
      console.log(`    ${r.link}`);
      if (r.hubs.length) console.log(`    hubs: ${r.hubs.slice(0, 5).join(", ")}`);
    }
  }
}

main().catch((e) => {
  console.error(e?.message || String(e));
  process.exit(1);
});
