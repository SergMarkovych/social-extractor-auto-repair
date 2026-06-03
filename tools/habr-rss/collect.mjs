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
import { fileURLToPath, pathToFileURL } from "node:url";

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
const htmlOut = process.argv.includes("--no-html") ? false : cfg.html !== false;
const comments = process.argv.includes("--comments")
  ? true
  : process.argv.includes("--no-comments")
    ? false
    : cfg.comments === true;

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

export function parseItems(xml) {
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

// Retry transient network failures (thrown errors, 5xx, 429) so an unattended
// daily run doesn't drop an article's body/comments on a blip.
export async function fetchRetry(url, opts, tries = 3, backoff = 600) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, opts);
      if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await sleep(backoff * (i + 1));
    }
  }
  throw lastErr;
}

export function htmlToText(html) {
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
export function extractBodyHtml(html) {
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

export function parseJsonLd(html) {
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
  const res = await fetchRetry(link, {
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

// habr's public JSON comments API — structured, no scraping. comments is an
// object keyed by id; flatten to {id,parentId,level,author,time,score,text}.
export function extractComments(json) {
  const map = (json && json.comments) || {};
  const out = [];
  for (const c of Object.values(map)) {
    if (!c || c.status === "deleted") continue;
    out.push({
      id: c.id,
      parentId: c.parentId ?? null,
      level: c.level ?? 0,
      author: (c.author && (c.author.alias || c.author.login)) || "(anon)",
      time: c.timePublished || null,
      score: typeof c.score === "number" ? c.score : null,
      text: htmlToText(c.message || ""),
    });
  }
  return out;
}

function idFromLink(link) {
  const m = String(link).match(/\/articles\/(\d+)/);
  return m ? m[1] : null;
}

async function fetchComments(id) {
  const res = await fetchRetry(`https://habr.com/kek/v2/articles/${id}/comments/?fl=ru&hl=ru`, {
    headers: { "User-Agent": BROWSER_UA, Accept: "application/json", "Accept-Language": "ru,en;q=0.9" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return extractComments(await res.json());
}

export function toCsv(rows) {
  const cols = ["date", "datePublished", "author", "title", "link", "hubs", "commentCount", "image", "summary", "text"];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = cols.join(",");
  const body = rows.map((r) =>
    cols.map((c) => esc(Array.isArray(r[c]) ? r[c].join("|") : r[c])).join(","),
  );
  return [head, ...body].join("\n");
}

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Self-contained, searchable reader page: data is rendered inline (no fetch, no
// server), so it opens straight from disk in any browser.
export function renderHtml(rows) {
  const sorted = [...rows].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const cards = sorted
    .map((r) => {
      const hubs = (r.hubs || []).map((h) => `<span class="hub">${esc(h)}</span>`).join(" ");
      const body = esc(r.text || r.summary || "").replace(/\n/g, "<br>");
      const date = String(r.datePublished || r.date || "").slice(0, 10);
      return `<article class="card" data-date="${esc(String(r.datePublished || r.date || ""))}" data-comments="${(r.comments || []).length}">
  <h2><a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.title)}</a></h2>
  <div class="meta">${esc(r.author || "")} · ${esc(date)}</div>
  <div class="hubs">${hubs}</div>
  <div class="snippet"></div>
  <details><summary>Read full text (${(r.text || "").length} chars)</summary><div class="body">${body}</div></details>${
        r.comments && r.comments.length
          ? `
  <details><summary>${r.comments.length} comments</summary><div class="comments">${r.comments
              .map(
                (c) =>
                  `<div class="cm" style="margin-left:${Math.min(c.level || 0, 8) * 14}px"><b>${esc(c.author)}</b> <span class="cmmeta">${esc(String(c.time || "").slice(0, 10))}${c.score != null ? ` · ${c.score > 0 ? "+" : ""}${esc(c.score)}` : ""}</span><div>${esc(c.text).replace(/\n/g, "<br>")}</div></div>`,
              )
              .join("")}</div></details>`
          : ""
      }
</article>`;
    })
    .join("\n");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>habr archive (${rows.length})</title>
<style>body{font:15px/1.55 -apple-system,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:16px;color:#222}
h1{font-size:20px}.count{color:#999;font-size:13px}
.controls{display:flex;gap:8px;margin:8px 0 16px}#q{flex:1;padding:8px;font-size:15px}#sort{padding:8px;font-size:14px}
.card{border:1px solid #e3e3e3;border-radius:8px;padding:12px 14px;margin:10px 0}
.card h2{font-size:17px;margin:0 0 4px}a{color:#1a64c7;text-decoration:none}a:hover{text-decoration:underline}
.meta{color:#777;font-size:13px}.hubs{margin:6px 0}
.hub{display:inline-block;background:#eef3fb;color:#33598f;border-radius:10px;padding:1px 8px;font-size:12px;margin:2px 2px 0 0;cursor:pointer}
.hub:hover{background:#dce7f7}.status{color:#777;font-size:13px;margin:0 0 10px;min-height:16px}
summary{cursor:pointer;color:#1a64c7;margin-top:6px}.body{margin-top:8px}
.comments{margin-top:8px}.cm{border-left:2px solid #eee;padding:3px 0 3px 8px;margin:6px 0;font-size:14px}
.cmmeta{color:#999;font-size:12px}
.snippet{display:none;margin-top:6px;font-size:13px;color:#444;background:#fffbe6;border:1px solid #f3e7b3;border-radius:4px;padding:3px 7px}
mark{background:#ffe58a;padding:0 1px;border-radius:2px}</style></head>
<body><h1>habr archive <span class="count">(${rows.length} articles)</span></h1>
<div class="controls"><input id="q" placeholder="search title, full text, comments…" autofocus>
<select id="sort"><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="comments">Most comments</option></select></div>
<div id="status" class="status"></div>
<div id="list">${cards}</div>
<script>
const list=document.getElementById('list'),q=document.getElementById('q'),sort=document.getElementById('sort');
const cards=[...list.children];
const base=cards.map(c=>c.textContent.replace(/\s+/g,' ').trim());
const baseLc=base.map(s=>s.toLowerCase());
function apply(){
  const v=q.value.trim().toLowerCase();
  cards.forEach((c,i)=>{
    const hit=!v||baseLc[i].includes(v);
    c.style.display=hit?'':'none';
    const sn=c.querySelector('.snippet');
    if(sn){
      if(v&&hit){
        const k=baseLc[i].indexOf(v),win=base[i].slice(Math.max(0,k-40),k+v.length+60).trim();
        const wl=win.toLowerCase(),j=wl.indexOf(v),E=x=>x.replace(/[&<>]/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[m]));
        sn.innerHTML=j<0?'…'+E(win)+'…':'…'+E(win.slice(0,j))+'<mark>'+E(win.slice(j,j+v.length))+'</mark>'+E(win.slice(j+v.length))+'…';
        sn.style.display='block';
      } else sn.style.display='none';
    }
  });
  const m=sort.value,vis=cards.filter(c=>c.style.display!=='none');
  vis.sort((a,b)=>m==='comments'?(+b.dataset.comments)-(+a.dataset.comments):m==='oldest'?(a.dataset.date||'').localeCompare(b.dataset.date||''):(b.dataset.date||'').localeCompare(a.dataset.date||''));
  for(const c of vis)list.appendChild(c);
  const raw=q.value.trim();
  document.getElementById('status').textContent=raw?(vis.length?vis.length+' of '+cards.length+' match “'+raw+'”':'No matches for “'+raw+'”'):'';
}
list.addEventListener('click',e=>{if(e.target.classList.contains('hub')){q.value=e.target.textContent;apply();scrollTo(0,0);}});
q.addEventListener('input',apply);sort.addEventListener('change',apply);
</script>
</body></html>`;
}

async function main() {
  // Fetch every configured feed (hubs/tags + explicit URLs) and merge, deduping
  // by link across feeds.
  const byFeedId = new Map();
  for (const f of feeds) {
    process.stdout.write(`Fetching ${f}\n`);
    try {
      const res = await fetchRetry(f, { headers: { "User-Agent": UA, "Accept-Language": "ru,en;q=0.9" } });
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

  // Enrich each current-feed article: full body + metadata (fullText) and/or the
  // comment thread (comments), backfilling records that lack them. Bounded to the
  // feed size, sequential with a polite delay between requests.
  if (full || comments) {
    const byId = new Map(merged.map((r) => [r.id, r]));
    const need = (r) => (full && !r.text) || (comments && r.comments === undefined);
    const targets = fresh.map((r) => byId.get(r.id)).filter((r) => r && need(r));
    let okCount = 0;
    let failCount = 0;
    process.stdout.write(`Enriching ${targets.length} article(s) `);
    for (const r of targets) {
      try {
        if (full && !r.text) {
          const art = await fetchArticle(r.link);
          r.text = art.text;
          r.datePublished = art.datePublished;
          r.dateModified = art.dateModified;
          r.image = art.image;
        }
        if (comments && r.comments === undefined) {
          const id = idFromLink(r.link);
          r.comments = id ? await fetchComments(id) : [];
          r.commentCount = r.comments.length;
        }
        okCount++;
        process.stdout.write(".");
      } catch {
        if (full && !r.text) r.text = "";
        if (comments && r.comments === undefined) {
          r.comments = [];
          r.commentCount = 0;
        }
        failCount++;
        process.stdout.write("x");
      }
      await sleep(delayMs);
    }
    process.stdout.write(`\nenriched: ${okCount} ok, ${failCount} failed\n`);
  }

  const dir = dirname(outFile);
  if (dir && dir !== "." && !existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(outFile, format === "csv" ? toCsv(merged) : JSON.stringify(merged, null, 2), "utf8");

  // Readable, searchable HTML view alongside the JSON store.
  if (format === "json" && htmlOut) {
    const htmlPath = outFile.replace(/\.json$/i, "") + ".html";
    writeFileSync(htmlPath, renderHtml(merged), "utf8");
    console.log(`reader: ${htmlPath}`);
  }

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

// Run only when executed directly (so selftest.mjs can import the pure helpers
// above without triggering a network collection).
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((e) => {
    console.error(e?.message || String(e));
    process.exit(1);
  });
}
