#!/usr/bin/env node
// ============================================================================
// Rebuild the searchable HTML reader from the existing JSON store — OFFLINE,
// no network. Lets you read your archive instantly without re-collecting.
// Run:  node view.mjs            (uses habr-articles.json -> habr-articles.html)
//       node view.mjs <in.json>
// ============================================================================
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { renderHtml } from "./collect.mjs";

const inFile = process.argv[2] || "habr-articles.json";
if (!existsSync(inFile)) {
  console.error(`No archive found at ${inFile}. Run collect first.`);
  process.exit(1);
}
let rows;
try {
  rows = JSON.parse(readFileSync(inFile, "utf8"));
} catch (e) {
  console.error(`${inFile} is not valid JSON: ${e.message}`);
  process.exit(1);
}
if (!Array.isArray(rows)) {
  console.error(`${inFile} does not contain an article array.`);
  process.exit(1);
}
const outFile = inFile.replace(/\.json$/i, "") + ".html";
writeFileSync(outFile, renderHtml(rows), "utf8");
console.log(`reader: ${outFile} (${rows.length} articles)`);
