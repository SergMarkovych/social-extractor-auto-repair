// ============================================================================
// Selector auto-suggest. Read-only heuristic that inspects the live page and
// proposes candidate selectors for a NEW or BROKEN site, so the user does not
// have to hand-craft them in DevTools. Suggestions are non-destructive — the
// popup shows them and the user explicitly applies + tests before saving.
//
// Strategy: a social feed is a list of structurally-similar containers. Find the
// repeated container (the "post"), then within a sample of those containers find
// the best sub-selector for author / text / time / permalink by fill rate.
// ============================================================================

import type { SelectorSuggestion, FieldSuggestion, SelectorSample } from "../../lib/types";

const MIN_POST_TEXT = 40; // a post container carries real text
const SAMPLE = 5; // how many matched posts to probe for field selectors

/** Candidate post-container selectors, strongest semantic signal first. */
const POST_CANDIDATES = [
  "article",
  "[role='article']",
  "[role='listitem']",
  "[data-testid='post']",
  "[role='feed'] > div",
  "main li",
  "li",
];

const AUTHOR_CANDIDATES = [
  "a.tm-user-info__username",
  "[class*='user-info'] a",
  "[class*='author'] a",
  "a[rel='author']",
  "header a",
  "h2 a",
  "h3 a",
  "a[href*='/user/']",
  "a[href*='/@']",
];
const TEXT_CANDIDATES = [
  "[class*='article-formatted-body']",
  "[class*='post-body']",
  "[class*='message']",
  "[dir='auto']",
  "[class*='content'] p",
  "p",
];
const TIME_CANDIDATES = ["time", "[datetime]", "[aria-label*='20']", "abbr[title]"];
const PERMALINK_CANDIDATES = [
  "a.tm-title__link",
  "a[href*='/posts/']",
  "a[href*='/articles/']",
  "a[href*='/permalink/']",
  "a[href*='/status/']",
  "a[href*='/p/']",
  "h1 a",
  "h2 a",
];

function safeAll(scope: ParentNode, sel: string): Element[] {
  try {
    return [...scope.querySelectorAll(sel)];
  } catch {
    return [];
  }
}
function textLen(el: Element): number {
  return ((el as HTMLElement).innerText || "").trim().length;
}

/** Top-level matches for a post-candidate selector (not nested in another match). */
function topLevelMatches(sel: string): Element[] {
  const all = safeAll(document, sel).filter((e) => textLen(e) >= MIN_POST_TEXT);
  return all.filter((e) => !e.parentElement || !e.parentElement.closest(sel));
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function scoreSelector(sel: string): { selector: string; count: number; score: number } | null {
  const m = topLevelMatches(sel);
  if (m.length < 2) return null; // a feed repeats; a single match is not a feed
  return { selector: sel, count: m.length, score: Math.min(m.length, 50) + median(m.map(textLen)) / 200 };
}

const MAX_SCAN = 4000; // bound the generic scan on huge pages

/**
 * Generic container detection for div-soup sites (no semantic article/role,
 * hashed classes): the class shared by the most text-bearing siblings is the
 * likely post container. Repetition is the signal — even an ugly hashed class is
 * a valid selector until the site redeploys (when the user re-runs suggest).
 */
function genericCandidates(): string[] {
  const byKey = new Map<string, number>();
  let scanned = 0;
  for (const el of document.body.querySelectorAll("[class]")) {
    if (++scanned > MAX_SCAN) break;
    if (textLen(el) < MIN_POST_TEXT) continue;
    const tag = el.tagName.toLowerCase();
    for (const cls of (el as HTMLElement).classList) {
      if (cls.length < 2 || cls.length > 40) continue;
      const key = `${tag}.${cls}`;
      byKey.set(key, (byKey.get(key) ?? 0) + 1);
    }
  }
  return [...byKey.entries()]
    .filter(([, n]) => n >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([k]) => k);
}

/** Pick the best post-container selector by repetition + text mass. */
function bestPost(): { selector: string; count: number } | null {
  let best: { selector: string; count: number; score: number } | null = null;
  for (const sel of [...POST_CANDIDATES, ...genericCandidates()]) {
    const sc = scoreSelector(sel);
    if (sc && (!best || sc.score > best.score)) best = sc;
  }
  return best ? { selector: best.selector, count: best.count } : null;
}

/** Fill rate of a candidate selector across sample posts, gated by a validity test. */
function fillRate(samples: Element[], sel: string, valid: (el: Element) => boolean): number {
  let hit = 0;
  for (const post of samples) {
    const el = (() => {
      try {
        return post.querySelector(sel);
      } catch {
        return null;
      }
    })();
    if (el && valid(el)) hit++;
  }
  return samples.length ? hit / samples.length : 0;
}

/** Best candidate selector for a field, by fill rate (and a length tiebreak for text). */
function bestField(
  samples: Element[],
  candidates: string[],
  valid: (el: Element) => boolean,
  weight?: (el: Element) => number,
): FieldSuggestion | null {
  let best: { selector: string; fill: number; w: number } | null = null;
  for (const sel of candidates) {
    const fill = fillRate(samples, sel, valid);
    if (fill === 0) continue;
    let w = 0;
    if (weight) {
      for (const post of samples) {
        const el = (() => {
          try {
            return post.querySelector(sel);
          } catch {
            return null;
          }
        })();
        if (el && valid(el)) w += weight(el);
      }
    }
    if (!best || fill > best.fill || (fill === best.fill && w > best.w)) {
      best = { selector: sel, fill, w };
    }
  }
  return best ? { selector: best.selector, fill: Math.round(best.fill * 100) } : null;
}

const nonEmptyShortText = (el: Element): boolean => {
  const len = textLen(el);
  return len > 0 && len < 80;
};
const hasText = (el: Element): boolean => textLen(el) > 0;
const hasHref = (el: Element): boolean => !!(el as HTMLAnchorElement).getAttribute?.("href");
const isParseableTime = (el: Element): boolean => {
  const label =
    el.getAttribute("datetime") ||
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    (el as HTMLElement).innerText ||
    "";
  return !Number.isNaN(Date.parse(label));
};

function pickText(post: Element, sel: string | undefined, cap: number): string {
  if (!sel) return "";
  try {
    return ((post.querySelector<HTMLElement>(sel)?.innerText || "").trim()).slice(0, cap);
  } catch {
    return "";
  }
}

/** Extract what the chosen selectors actually pull from the first matched post. */
function sampleFrom(post: Element, fields: SelectorSuggestion["fields"]): SelectorSample {
  let time = "";
  if (fields.timeSelector) {
    try {
      const el = post.querySelector(fields.timeSelector.selector);
      time = (
        el?.getAttribute("datetime") ||
        el?.getAttribute("aria-label") ||
        el?.getAttribute("title") ||
        (el as HTMLElement | null)?.innerText ||
        ""
      ).trim().slice(0, 40);
    } catch { /* ignore */ }
  }
  let permalink = "";
  if (fields.permalinkSelector) {
    try {
      const el = post.querySelector<HTMLAnchorElement>(fields.permalinkSelector.selector);
      permalink = (el?.getAttribute("href") || "").split("?")[0].slice(0, 80);
    } catch { /* ignore */ }
  }
  return {
    author: pickText(post, fields.authorSelector?.selector, 60),
    text: pickText(post, fields.textSelector?.selector, 120),
    time,
    permalink,
  };
}

/**
 * Inspect the current page and propose selectors for the 5 collector fields.
 * Pure read-only; returns a structured suggestion the popup renders for review.
 */
export function suggestSelectors(): SelectorSuggestion {
  const url = location.href.split("?")[0];
  const post = bestPost();
  if (!post) {
    return {
      ok: false,
      url,
      post: null,
      fields: { authorSelector: null, textSelector: null, timeSelector: null, permalinkSelector: null },
      sample: null,
      confidence: 0,
      note: "no-repeated-container",
    };
  }

  const samples = topLevelMatches(post.selector).slice(0, SAMPLE);
  const fields = {
    authorSelector: bestField(samples, AUTHOR_CANDIDATES, nonEmptyShortText),
    textSelector: bestField(samples, TEXT_CANDIDATES, hasText, (el) => textLen(el)),
    timeSelector: bestField(samples, TIME_CANDIDATES, isParseableTime),
    permalinkSelector: bestField(samples, PERMALINK_CANDIDATES, hasHref),
  };

  const fillVals = Object.values(fields).map((f) => (f ? f.fill / 100 : 0));
  const confidence = fillVals.reduce((a, b) => a + b, 0) / fillVals.length;

  return {
    ok: true,
    url,
    post,
    fields,
    sample: samples.length ? sampleFrom(samples[0], fields) : null,
    confidence: Math.round(confidence * 100) / 100,
    note: `${post.selector} ×${post.count}`,
  };
}
