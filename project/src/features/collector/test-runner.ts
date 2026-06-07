// ============================================================================
// Test mode + field map. Read-only: zero clicks, zero collection. Validates
// that selectors resolve and extraction works before a real run is allowed.
// ============================================================================

import type {
  RuntimeConfig,
  TestReport,
  FieldMapResult,
  FieldMapEntry,
  DomSnapshot,
} from "../../lib/types";
import {
  topLevelPosts,
  getAuthor,
  getText,
  parseTime,
  getComments,
  fieldRegistry,
} from "./parser";
import { t, MESSAGES, type Language } from "../../lib/i18n";

function safeCount(sel: string): number {
  if (!sel) return 0;
  try {
    return document.querySelectorAll(sel).length;
  } catch {
    return -1; // invalid selector syntax
  }
}

function findButtons(root: ParentNode, needles: string[]): Element[] {
  const out: Element[] = [];
  for (const n of root.querySelectorAll('[role="button"], span, div[tabindex], button, a')) {
    const t = ((n as HTMLElement).innerText || "").trim().toLowerCase();
    if (!t || t.length > 60) continue;
    if ((needles || []).some((nd) => nd && t.includes(nd.toLowerCase()))) out.push(n);
  }
  return out;
}

export function looksBlocked(cfg: RuntimeConfig): boolean {
  const t = (document.body.innerText || "").toLowerCase();
  if ((cfg.blockedTexts || []).some((s) => s && t.includes(s.toLowerCase()))) return true;
  const frames = document.querySelectorAll<HTMLElement>('iframe[src*="captcha"]');
  for (const f of frames) {
    if (/api2\/anchor/.test(f.getAttribute("src") || "")) continue;
    const r = f.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
  }
  return false;
}

export function runTest(cfg: RuntimeConfig, lang: Language = "en"): TestReport {
  const report: TestReport = { ok: true, errors: [], warnings: [], info: [], samples: [] };

  const selFields: Record<string, string> = {
    postSelector: cfg.postSelector,
    authorSelector: cfg.authorSelector,
    textSelector: cfg.textSelector,
    permalinkSelector: cfg.permalinkSelector,
    timeSelector: cfg.timeSelector,
  };
  for (const [name, sel] of Object.entries(selFields)) {
    const c = safeCount(sel);
    if (c === -1) report.errors.push(t("test.selectorInvalid", lang, { name, sel }));
    else report.info.push(t("test.selectorCount", lang, { name, count: c }));
  }

  let posts: HTMLElement[] = [];
  try {
    posts = topLevelPosts(cfg);
  } catch (e) {
    report.errors.push(t("test.topLevelCrash", lang, { error: (e as Error).message }));
  }
  if (!posts.length) {
    report.errors.push(t("test.no_posts", lang, { sel: cfg.postSelector }));
  } else {
    report.info.push(t("test.top_posts", lang, { count: posts.length }));
  }

  let gotAuthor = 0, gotText = 0, gotTime = 0, gotPerma = 0;
  posts.slice(0, 2).forEach((a, i) => {
    let author: string | null = null;
    let text = "";
    let parsed = { permalink: null as string | null, label: "", ts: null as number | null };
    let comments: unknown[] = [];
    try { author = getAuthor(a, cfg); } catch { /* ignore */ }
    try { text = getText(a, cfg); } catch { /* ignore */ }
    try { parsed = parseTime(a, cfg); } catch { /* ignore */ }
    try { comments = getComments(a, cfg); } catch { /* ignore */ }
    if (author) gotAuthor++;
    if (text) gotText++;
    if (parsed.ts) gotTime++;
    if (parsed.permalink) gotPerma++;
    const empty = t("report.empty", lang);
    report.samples.push({
      index: i + 1,
      author: author || empty,
      textPreview: (text || empty).slice(0, 120),
      timeLabel: parsed.label || empty,
      tsParsed: parsed.ts ? new Date(parsed.ts).toISOString().slice(0, 10) : t("report.notRecognized", lang),
      permalink: parsed.permalink || t("report.none", lang),
      commentsFound: comments.length,
    });
  });

  if (posts.length) {
    if (!gotAuthor) report.warnings.push(t("test.author_missing", lang, { sel: cfg.authorSelector }));
    if (!gotText) report.errors.push(t("test.text_missing", lang, { sel: cfg.textSelector }));
    if (!gotTime) report.warnings.push(t("test.date_unrecognized", lang));
    if (!gotPerma) report.warnings.push(t("test.permalink_missing", lang));
  }

  const btnChecks: { code: string; needles: string[] }[] = [
    { code: "test.btn.expand", needles: cfg.expandTexts },
    { code: "test.btn.moreComments", needles: cfg.moreCommentsTexts },
    { code: "test.btn.moreReplies", needles: cfg.moreRepliesTexts },
  ];
  for (const { code, needles } of btnChecks) {
    const label = t(code, lang);
    let found = 0;
    try { found = findButtons(document.body, needles).length; } catch { /* ignore */ }
    report.info.push(t("test.buttons", lang, { label, count: found, texts: (needles || []).join(", ") || t("report.none", lang) }));
    if (!found) report.warnings.push(t("test.buttons_missing", lang, { label }));
  }

  if (looksBlocked(cfg)) report.errors.push(t("test.blocked_now", lang));
  else report.info.push(t("test.not_blocked", lang));

  if (cfg.minStep < 3000) report.warnings.push(t("test.minstep_low", lang, { minStep: cfg.minStep }));
  if (cfg.maxStep < cfg.minStep) report.errors.push(t("test.maxstep_lt_minstep", lang));
  if (cfg.scrollBackChance < 0 || cfg.scrollBackChance > 1) report.warnings.push(t("test.scrollback_range", lang));

  report.ok = report.errors.length === 0;
  report.verdict = report.ok
    ? report.warnings.length
      ? t("verdict.worksWithWarnings", lang)
      : t("verdict.allOk", lang)
    : t("verdict.criticalErrors", lang);
  return report;
}

export function fieldMap(cfg: RuntimeConfig, lang: Language = "en"): FieldMapResult {
  const reg = fieldRegistry(cfg);
  const selected = cfg.fields || null;
  let posts: HTMLElement[] = [];
  try { posts = topLevelPosts(cfg); } catch { /* ignore */ }
  const sample = posts.slice(0, Math.min(8, posts.length));

  const fields: FieldMapEntry[] = [];
  for (const [name, meta] of Object.entries(reg)) {
    let filled = 0;
    let example: string | null = null;
    for (const a of sample) {
      let v: unknown = null;
      try { v = meta.fn(a); } catch { /* ignore */ }
      const ok = v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length);
      if (ok) {
        filled++;
        if (example === null) {
          example = (Array.isArray(v) ? v.join(", ") : String(v)).slice(0, 80);
        }
      }
    }
    const rate = sample.length ? filled / sample.length : 0;
    let collect: boolean;
    if (selected && Object.prototype.hasOwnProperty.call(selected, name)) {
      collect = !!(selected as Record<string, boolean>)[name];
    } else {
      collect = meta.core || rate > 0;
    }
    const descKey = "field." + name;
    const desc = MESSAGES[lang][descKey] !== undefined ? t(descKey, lang) : meta.desc;
    fields.push({
      field: name,
      desc,
      core: meta.core,
      available: rate > 0,
      fillRate: Math.round(rate * 100),
      example: example || "(empty)",
      collect,
    });
  }
  return { ok: true, postsSampled: sample.length, postsOnPage: posts.length, fields };
}

// ============================================================================
// DOM snapshot for remote selector repair (Move A).
// Captures the STRUCTURE around posts (tags, classes, role/aria/data-* attrs,
// link href shapes) but strips all human content — no post text, no names, no
// raw hrefs. This is the material Claude Code needs to fix stale selectors
// WITHOUT guessing, while preserving the spec's privacy guarantee (logs/
// snapshots never carry post text or names).
// ============================================================================

/** Attributes that carry structure (safe) vs content (must be scrubbed). */
const STRUCTURAL_ATTRS = new Set([
  "role", "aria-label", "aria-hidden", "tabindex", "type",
  "data-testid", "data-visualcompletion", "data-ad-comet-preview",
]);

/** Redact anything that could be a name, text, or personal URL. */
function scrub(value: string): string {
  return value
    .replace(/https?:\/\/[^\s"']+/g, "<url>")
    .replace(/\S+@\S+/g, "<email>")
    .replace(/\d{4,}/g, "<num>")
    .slice(0, 40);
}

/** Skeleton of one element: tag + classes + structural attrs, no text. */
function skeleton(el: Element, depth: number, maxDepth: number): string {
  const tag = el.tagName.toLowerCase();
  const cls = (el.getAttribute("class") || "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .join(".");
  const attrs: string[] = [];
  for (const name of el.getAttributeNames()) {
    if (!STRUCTURAL_ATTRS.has(name) && !name.startsWith("data-")) continue;
    const raw = el.getAttribute(name) || "";
    // aria-label / data-* may contain names → scrub; role/type are safe enums.
    const v = name === "role" || name === "type" ? raw : scrub(raw);
    attrs.push(`${name}="${v}"`);
  }
  // For anchors, record the href SHAPE (path pattern) — never the real href.
  if (tag === "a") {
    const href = (el as HTMLAnchorElement).getAttribute("href") || "";
    const shape = href
      .replace(/^https?:\/\/[^/]+/, "")
      .replace(/\d+/g, "N")
      .replace(/=[^&]+/g, "=X")
      .slice(0, 50);
    attrs.push(`href~="${shape}"`);
  }
  const head = `${"  ".repeat(depth)}<${tag}${cls ? "." + cls : ""}${attrs.length ? " " + attrs.join(" ") : ""}>`;
  if (depth >= maxDepth) return head + (el.children.length ? " …" : "");
  const kids = [...el.children]
    .slice(0, 8)
    .map((c) => skeleton(c, depth + 1, maxDepth))
    .join("\n");
  return kids ? head + "\n" + kids : head;
}

/**
 * Build a privacy-safe structural snapshot of the current page around posts,
 * plus the live counts each selector resolves to. Sent to disk next to the log
 * so an external agent (Claude Code) can repair selectors precisely.
 */
export function domSnapshot(cfg: RuntimeConfig): DomSnapshot {
  let posts: HTMLElement[] = [];
  try { posts = topLevelPosts(cfg); } catch { /* ignore */ }

  const selectorCounts: Record<string, number> = {};
  for (const [name, sel] of Object.entries({
    postSelector: cfg.postSelector,
    authorSelector: cfg.authorSelector,
    textSelector: cfg.textSelector,
    permalinkSelector: cfg.permalinkSelector,
    timeSelector: cfg.timeSelector,
  })) {
    selectorCounts[name] = safeCount(sel);
  }

  // Skeleton of up to 2 posts (or, if none matched, likely post containers so
  // the agent can SEE what the new structure looks like).
  const roots: Element[] = posts.length
    ? posts.slice(0, 2)
    : [...document.querySelectorAll('[role="article"], [role="feed"] > div')].slice(0, 2);

  const skeletons = roots.map((r) => skeleton(r, 0, 5));

  return {
    _schema: "dom-snapshot/v1",
    capturedAt: new Date().toISOString(),
    url: location.href.split("?")[0],
    currentSelectors: {
      postSelector: cfg.postSelector,
      authorSelector: cfg.authorSelector,
      textSelector: cfg.textSelector,
      permalinkSelector: cfg.permalinkSelector,
      timeSelector: cfg.timeSelector,
    },
    selectorCounts,
    postsOnPage: posts.length,
    skeletons,
  };
}
