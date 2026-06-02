#!/usr/bin/env node
// ============================================================================
// habr article collector via RSS. No browser, no DOM scraping, no selectors,
// no captcha/blocks. Fetches habr's published RSS feed, parses articles,
// dedups by link, and accumulates into a JSON store (or exports CSV).
//
// Configure the standing setup in config.json (hubs/tags, fullText, out file).
// CLI flags override it. Usage:
//   node collect.mjs                              # use config.json (or all articles)
//   node collect.mjs --hubs python,programming    # collect specific hubs/tags
//   node collect.mjs --no-full                    # skip full body (faster)
//   node collect.mjs --format csv --out habr.csv  # CSV export
//   node collect.mjs --url <rss-url>              # any explicit habr RSS feed
//   node collect.mjs --max 10                     # cap items this run
//
// Full body text + metadata (publish/modified date, image) come from each
// article page when fullText is on (default). A hub's alias is in its habr URL:
// habr.com/ru/hubs/<alias>/  ->  use <alias> in config "hubs" or --hubs.
//
// Accumulation: in JSON mode the output file is the canonical store — re-running
// merges new articles and dedups by link, so it grows over time like a buffer.
// CSV mode is a one-shot export of the current feed (no merge).
// ============================================================================

import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const UA = "habr-rss-collector/1.0 (+personal article archive)";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const DEFAULT_FEED = "https://habr.com/ru/rss/articles/?fl=ru";
const HUB_RSS = (hub) => `https://habr.com/ru/rss/hubs/${encodeURIComponent(hub)}/articles/?fl=ru`;

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

// config.json (next to this script) holds the standing setup; CLI flags override.
function loadConfig() {
  const path = join(dirname(fileURLToPath(import.meta.url)), "config.json");
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    console.error(`config.json is not valid JSON: ${e.message}`);
    process.exit(1);
  }
}
const cfg = loadConfig();

const cliHubs = arg("hubs", "");
const hubs = (cliHubs ? cliHubs.split(",") : cfg.hubs || [])
  .map((h) => String(h).trim())
  .filter(Boolean);
const cliUrl = arg("url", "");
const feeds = [...(cliUrl ? [cliUrl] : cfg.feeds || []), ...hubs.map(HUB_RSS)];
if (!feeds.length) feeds.push(DEFAULT_FEED);

const outFile = arg("out", cfg.out || "habr-articles.json");
const format = (arg("format", cfg.format || "json") || "json").toLowerCase();
const max = Number(arg("max", String(cfg.max ?? 0))) || 0;
const full = process.argv.includes("--full")
  ? true
  : process.argv.includes("--no-full")
    ? false
    : cfg.fullText !== false; // default on: collect full body + metadata
const delayMs = Number(arg("delay", String(cfg.delayMs ?? 400))) || 400;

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function htmlToText(html) {
  return html
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&laquo;/g, "«")
    .replace(/&raquo;/g, "»")
    .replace(/&mdash;/g, "—")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// habr SSRs the body into <div class="...article-formatted-body...">. Depth-scan
// from that opening div, balancing nested <div>s, and return its inner HTML.
function extractBodyHtml(html) {
  const open = html.match(/<div[^>]*class="[^"]*article-formatted-body[^"]*"[^>]*>/i);
  if (!open) return "";
  const start = open.index + open[0].length;
  const re = /<\/?div\b[^>]*>/gi;
  re.lastIndex = start;
  let depth = 1;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith("</")) {
      if (--depth === 0) return html.slice(start, m.index);
    } else depth++;
  }
  return html.slice(start);
}

function parseJsonLd(html) {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)];
  for (const b of blocks) {
    try {
      const j = JSON.parse(b[1]);
      if (j && (j.headline || j["@type"])) return j;
    } catch {
      /* skip malformed block */
    }
  }
  return null;
}

// Fetch one article page: full body text + structured metadata from JSON-LD.
async function fetchArticle(link) {
  const res = await fetch(link, {
    headers: { "User-Agent": BROWSER_UA, "Accept-Language": "ru,en;q=0.9" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const ld = parseJsonLd(html) || {};
  const img =
    typeof ld.image === "string" ? ld.image : ld.image?.url || (Array.isArray(ld.image) ? ld.image[0] : null);
  return {
    text: htmlToText(extractBodyHtml(html)),
    datePublished: ld.datePublished ? toIso(ld.datePublished) : null,
    dateModified: ld.dateModified ? toIso(ld.dateModified) : null,
    image: img || null,
  };
}

function toCsv(rows) {
  const cols = ["date", "datePublished", "author", "title", "link", "hubs", "image", "summary", "text"];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = cols.join(",");
  const body = rows.map((r) =>
    cols.map((c) => esc(Array.isArray(r[c]) ? r[c].join("|") : r[c])).join(","),
  );
  return [head, ...body].join("\n");
}

async function main() {
  // Fetch every configured feed (hubs/tags + explicit URLs) and merge, deduping
  // by link across feeds.
  const byFeedId = new Map();
  for (const f of feeds) {
    process.stdout.write(`Fetching ${f}\n`);
    try {
      const res = await fetch(f, { headers: { "User-Agent": UA, "Accept-Language": "ru,en;q=0.9" } });
      if (!res.ok) {
        console.error(`  HTTP ${res.status} — skipped`);
        continue;
      }
      for (const it of parseItems(await res.text())) if (!byFeedId.has(it.id)) byFeedId.set(it.id, it);
    } catch (e) {
      console.error(`  fetch failed: ${e.message} — skipped`);
    }
  }
  let fresh = [...byFeedId.values()];
  if (!fresh.length) {
    console.error("No <item> entries parsed from any feed — check your hubs/feeds.");
    process.exit(1);
  }
  if (max > 0) fresh = fresh.slice(0, max);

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

  // --full: fetch each current-feed article page and extract the body text,
  // backfilling records that don't have it yet (bounded to the feed size, done
  // sequentially with a polite delay between requests).
  if (full) {
    const byId = new Map(merged.map((r) => [r.id, r]));
    const targets = fresh.map((r) => byId.get(r.id)).filter((r) => r && !r.text);
    let okCount = 0;
    let failCount = 0;
    process.stdout.write(`Fetching full text for ${targets.length} article(s) `);
    for (const r of targets) {
      try {
        const art = await fetchArticle(r.link);
        r.text = art.text;
        r.datePublished = art.datePublished;
        r.dateModified = art.dateModified;
        r.image = art.image;
        okCount++;
        process.stdout.write(".");
      } catch {
        r.text = "";
        failCount++;
        process.stdout.write("x");
      }
      await sleep(delayMs);
    }
    process.stdout.write(`\nfull text: ${okCount} ok, ${failCount} failed\n`);
  }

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
      if (r.text) console.log(`    full text: ${r.text.length} chars`);
    }
  }
}

main().catch((e) => {
  console.error(e?.message || String(e));
  process.exit(1);
});
