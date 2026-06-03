#!/usr/bin/env node
// ============================================================================
// Export the collected archive to Markdown — one file per article (YAML
// frontmatter + full body + threaded comments). Drop the folder into Obsidian,
// Logseq, or any notes app. OFFLINE: reads the JSON store, writes files.
// Run:  node export-md.mjs            (habr-articles.json -> markdown/)
//       node export-md.mjs <in.json>
// ============================================================================
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const inFile = process.argv[2] || "habr-articles.json";
const outDir = "markdown";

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

const slug = (s) =>
  String(s || "")
    .replace(/[<>:"/\\|?*\n\r]+/g, " ")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "article";
const idOf = (link) => (String(link).match(/\/articles\/(\d+)/) || [])[1] || null;
const yaml = (v) => `"${String(v ?? "").replace(/"/g, "'").replace(/[\r\n]+/g, " ")}"`;

function mdComments(comments) {
  if (!comments || !comments.length) return "";
  const lines = comments.map((c) => {
    const indent = "  ".repeat(Math.min(c.level || 0, 8));
    const score = c.score != null ? ` [${c.score > 0 ? "+" : ""}${c.score}]` : "";
    const date = String(c.time || "").slice(0, 10);
    const text = String(c.text || "").replace(/\s+/g, " ").trim();
    return `${indent}- **${c.author}**${score} ${date}: ${text}`;
  });
  return `\n## Comments (${comments.length})\n\n${lines.join("\n")}\n`;
}

if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
let n = 0;
for (const r of rows) {
  const id = idOf(r.link) || String(n + 1);
  const frontmatter = [
    "---",
    `title: ${yaml(r.title)}`,
    `author: ${yaml(r.author)}`,
    `date: ${String(r.datePublished || r.date || "").slice(0, 10)}`,
    `link: ${r.link}`,
    `hubs: [${(r.hubs || []).map(yaml).join(", ")}]`,
    `comments: ${r.commentCount ?? (r.comments ? r.comments.length : 0)}`,
    "---",
  ].join("\n");
  const body = String(r.text || r.summary || "").trim();
  const md = `${frontmatter}\n\n# ${r.title}\n\n${body}\n${mdComments(r.comments)}`;
  writeFileSync(join(outDir, `${id}-${slug(r.title)}.md`), md, "utf8");
  n++;
}
console.log(`wrote ${n} markdown file(s) to ${outDir}/`);
