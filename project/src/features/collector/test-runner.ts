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
  if (document.querySelector('iframe[src*="captcha"]')) return true;
  return false;
}

export function runTest(cfg: RuntimeConfig): TestReport {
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
    if (c === -1) report.errors.push(`Селектор ${name} некорректен (синтаксис): "${sel}"`);
    else report.info.push(`${name}: найдено ${c} элем.`);
  }

  let posts: HTMLElement[] = [];
  try {
    posts = topLevelPosts(cfg);
  } catch (e) {
    report.errors.push("topLevelPosts() упал: " + (e as Error).message);
  }
  if (!posts.length) {
    report.errors.push(`Постов не найдено по postSelector="${cfg.postSelector}". Проверьте селектор в DevTools.`);
  } else {
    report.info.push(`Постов верхнего уровня на странице: ${posts.length}`);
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
    report.samples.push({
      index: i + 1,
      author: author || "(пусто)",
      textPreview: (text || "(пусто)").slice(0, 120),
      timeLabel: parsed.label || "(пусто)",
      tsParsed: parsed.ts ? new Date(parsed.ts).toISOString().slice(0, 10) : "(не распознана)",
      permalink: parsed.permalink || "(нет)",
      commentsFound: comments.length,
    });
  });

  if (posts.length) {
    if (!gotAuthor) report.warnings.push(`authorSelector="${cfg.authorSelector}" не дал автора ни на одном из первых постов.`);
    if (!gotText) report.errors.push(`textSelector="${cfg.textSelector}" не дал текста — сбор будет пустым.`);
    if (!gotTime) report.warnings.push("Дата не распознаётся как абсолютная (ts). Отсечка по дате/авто-стоп по периоду НЕ сработают.");
    if (!gotPerma) report.warnings.push("permalink не извлекается → дедуп по хешу автор+текст (слабее).");
  }

  const btnChecks: Record<string, string[]> = {
    "развернуть (expandTexts)": cfg.expandTexts,
    "ещё комментарии (moreCommentsTexts)": cfg.moreCommentsTexts,
    "ещё ответы (moreRepliesTexts)": cfg.moreRepliesTexts,
  };
  for (const [label, needles] of Object.entries(btnChecks)) {
    let found = 0;
    try { found = findButtons(document.body, needles).length; } catch { /* ignore */ }
    report.info.push(`Кнопки "${label}": найдено ${found} (тексты: ${(needles || []).join(", ") || "—"})`);
    if (!found) report.warnings.push(`Кнопок "${label}" не найдено. Поправьте тексты под язык/вёрстку.`);
  }

  if (looksBlocked(cfg)) report.errors.push("⚠️ Сейчас индикатор капчи/чекпоинта. Сбор запускать НЕЛЬЗЯ.");
  else report.info.push("Индикаторов капчи/блокировки не видно.");

  if (cfg.minStep < 3000) report.warnings.push(`minStep=${cfg.minStep}мс очень мал — риск выглядеть ботом. ≥3000.`);
  if (cfg.maxStep < cfg.minStep) report.errors.push("maxStep меньше minStep — задержки сломаны.");
  if (cfg.scrollBackChance < 0 || cfg.scrollBackChance > 1) report.warnings.push("scrollBackChance вне 0..1.");

  report.ok = report.errors.length === 0;
  report.verdict = report.ok
    ? report.warnings.length
      ? "РАБОТАЕТ С ПРЕДУПРЕЖДЕНИЯМИ"
      : "ВСЁ ОК — можно запускать сбор"
    : "ЕСТЬ КРИТИЧЕСКИЕ ОШИБКИ — чините селекторы";
  return report;
}

export function fieldMap(cfg: RuntimeConfig): FieldMapResult {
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
    fields.push({
      field: name,
      desc: meta.desc,
      core: meta.core,
      available: rate > 0,
      fillRate: Math.round(rate * 100),
      example: example || "(пусто)",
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
