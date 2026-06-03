#!/usr/bin/env node
// ============================================================================
// Combined reader: merge every collected source (habr + Reddit) into ONE
// searchable HTML page, date-sorted, each item tagged with its source so you
// can filter by clicking "habr" or "reddit". OFFLINE — reads the JSON stores.
// Run:  node view-all.mjs   ->  combined.html
// ============================================================================
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { renderHtml } from "./collect.mjs";

const sources = [
  { file: "habr-articles.json", tag: "habr" },
  { file: "reddit-posts.json", tag: "reddit" },
];

const all = [];
for (const s of sources) {
  if (!existsSync(s.file)) continue;
  try {
    const rows = JSON.parse(readFileSync(s.file, "utf8"));
    if (Array.isArray(rows)) for (const r of rows) all.push({ ...r, hubs: [s.tag, ...(r.hubs || [])] });
  } catch (e) {
    console.error(`${s.file}: ${e.message}`);
  }
}
if (!all.length) {
  console.error("No archives found. Run collect.cmd / reddit.cmd first.");
  process.exit(1);
}
writeFileSync("combined.html", renderHtml(all), "utf8");
console.log(`combined reader: combined.html (${all.length} items from ${sources.filter((s) => existsSync(s.file)).length} source(s))`);
