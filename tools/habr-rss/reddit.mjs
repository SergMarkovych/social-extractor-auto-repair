#!/usr/bin/env node
// ============================================================================
// Reddit collector via Atom RSS. Reddit's .json API is OAuth-gated (403 for
// unauthenticated clients), but the public .rss feeds work. Produces the SAME
// record shape as the habr collector, so the reader, CSV, and Markdown export
// all work on the output unchanged.
//
// Configure subreddits in reddit.config.json (or --subs a,b). Usage:
//   node reddit.mjs                       # use reddit.config.json
//   node reddit.mjs --subs programming,webdev --sort top
//
// LIMIT: posts only — Reddit comments require OAuth and are NOT collected here.
// ============================================================================
import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderHtml, toCsv, htmlToText, fetchRetry } from "./collect.mjs";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function loadConfig() {
  const p = join(dirname(fileURLToPath(import.meta.url)), "reddit.config.json");
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    console.error(`reddit.config.json is not valid JSON: ${e.message}`);
    process.exit(1);
  }
}
const cfg = loadConfig();
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};

const cliSubs = arg("subs", "");
const subs = (cliSubs ? cliSubs.split(",") : cfg.subreddits || [])
  .map((s) => String(s).trim().replace(/^r\//, ""))
  .filter(Boolean);
const sort = arg("sort", cfg.sort || "hot");
const limit = Number(arg("limit", String(cfg.limit ?? 25))) || 25;
const outFile = arg("out", cfg.out || "reddit-posts.json");
const format = (arg("format", cfg.format || "json") || "json").toLowerCase();
const htmlOut = process.argv.includes("--no-html") ? false : cfg.html !== false;

const toIso = (r) => {
  const t = Date.parse(r);
  return Number.isNaN(t) ? r : new Date(t).toISOString();
};
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : "";
};

// Reddit RSS is Atom. Content is double-HTML-escaped (&lt;div&gt;…&amp;#39;…),
// so htmlToText is applied twice: pass 1 turns entities into real markup, pass 2
// strips that markup to plain text.
export function parseAtom(xml) {
  const out = [];
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const e = m[1];
    const lk = e.match(/<link[^>]*href="([^"]+)"/);
    const link = lk ? lk[1] : "";
    if (!link) continue;
    const cats = [...e.matchAll(/<category[^>]*label="r\/([^"]+)"/g)].map((z) => z[1]);
    const content = (e.match(/<content[^>]*>([\s\S]*?)<\/content>/i) || [])[1] || "";
    const text = htmlToText(htmlToText(content));
    out.push({
      id: link,
      title: htmlToText(tag(e, "title")),
      author: htmlToText(tag(e, "name")).replace(/^\/u\//, ""),
      date: toIso(tag(e, "published") || tag(e, "updated")),
      link,
      hubs: cats.length ? cats : ["reddit"],
      summary: text.slice(0, 500),
      text,
    });
  }
  return out;
}

function feedUrl(sub) {
  const s = ["hot", "new", "top", "rising"].includes(sort) ? sort : "hot";
  const qs = s === "top" ? `?t=week&limit=${limit}` : `?limit=${limit}`;
  return `https://www.reddit.com/r/${encodeURIComponent(sub)}/${s}/.rss${qs}`;
}

async function main() {
  if (!subs.length) {
    console.error("No subreddits set. Edit reddit.config.json (subreddits:[...]) or pass --subs a,b.");
    process.exit(1);
  }
  const byId = new Map();
  for (const sub of subs) {
    const u = feedUrl(sub);
    process.stdout.write(`Fetching ${u}\n`);
    try {
      const res = await fetchRetry(u, { headers: { "User-Agent": BROWSER_UA } });
      if (!res.ok) {
        console.error(`  HTTP ${res.status} — skipped`);
        continue;
      }
      for (const it of parseAtom(await res.text())) if (!byId.has(it.id)) byId.set(it.id, it);
    } catch (e) {
      console.error(`  fetch failed: ${e.message} — skipped`);
    }
  }
  let fresh = [...byId.values()];
  if (!fresh.length) {
    console.error("No entries parsed from any subreddit.");
    process.exit(1);
  }

  let existing = [];
  if (format === "json" && existsSync(outFile)) {
    try {
      const p = JSON.parse(readFileSync(outFile, "utf8"));
      if (Array.isArray(p)) existing = p;
    } catch {
      /* start fresh */
    }
  }
  const seen = new Set(existing.map((r) => r.id));
  const added = fresh.filter((r) => !seen.has(r.id));
  const merged = format === "json" ? [...existing, ...added] : fresh;

  const dir = dirname(outFile);
  if (dir && dir !== "." && !existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(outFile, format === "csv" ? toCsv(merged) : JSON.stringify(merged, null, 2), "utf8");
  if (format === "json" && htmlOut) {
    const hp = outFile.replace(/\.json$/i, "") + ".html";
    writeFileSync(hp, renderHtml(merged), "utf8");
    console.log(`reader: ${hp}`);
  }
  console.log(`\nentries: ${fresh.length} | new this run: ${added.length} | total in ${outFile}: ${merged.length}`);
  for (const r of (format === "json" ? added : fresh).slice(0, 3)) {
    console.log(`  - r/${(r.hubs || [])[0]}  ${r.author} — ${r.title}`);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main().catch((e) => {
  console.error(e?.message || String(e));
  process.exit(1);
});
