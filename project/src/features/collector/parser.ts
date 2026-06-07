// ============================================================================
// DOM parser. Pure read-only extraction — every function takes the element
// scope + config and returns data. No side effects, no clicking, no state.
// This is the "thin DOM adapter" layer; orchestration lives in the loop.
// ============================================================================

import type { RuntimeConfig, CommentRecord, OptionalFieldName } from "../../lib/types";
import { parseCount } from "../../lib/util";

export interface ParsedTime {
  permalink: string | null;
  label: string;
  ts: number | null;
}

export function topLevelPosts(cfg: RuntimeConfig): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(cfg.postSelector)].filter(
    (a) => !a.parentElement || !a.parentElement.closest(cfg.postSelector),
  );
}

export function getAuthor(a: Element, cfg: RuntimeConfig): string | null {
  const x = a.querySelector<HTMLElement>(cfg.authorSelector);
  return x ? x.innerText.trim() : null;
}

export function getText(a: Element, cfg: RuntimeConfig): string {
  const blocks = [...a.querySelectorAll<HTMLElement>(cfg.textSelector)]
    .map((d) => d.innerText.trim())
    .filter(Boolean);
  return blocks.slice(0, 6).sort((x, y) => y.length - x.length)[0] || "";
}

export function parseTime(a: Element, cfg: RuntimeConfig): ParsedTime {
  const link = cfg.permalinkSelector
    ? a.querySelector<HTMLAnchorElement>(cfg.permalinkSelector)
    : null;
  // The <a> generic is only a cast — a misconfigured permalinkSelector can match
  // a non-anchor, whose .href is undefined. Guard so it yields null instead of
  // throwing (which would error-streak the whole session).
  const href = (link as HTMLAnchorElement | null)?.href;
  const permalink = typeof href === "string" ? href.split("?")[0] : null;
  const tEl = cfg.timeSelector ? a.querySelector(cfg.timeSelector) : null;
  const label = tEl
    ? tEl.getAttribute("aria-label") ||
      tEl.getAttribute("data-tooltip-content") ||
      tEl.getAttribute("datetime") ||
      (tEl as HTMLElement).innerText ||
      ""
    : "";
  const ts = Date.parse(label);
  return { permalink, label, ts: Number.isNaN(ts) ? null : ts };
}

/** Author profile link as a stable id — we read it, we never click it. */
export function getAuthorProfile(scope: Element): string | null {
  const links = [
    ...scope.querySelectorAll<HTMLAnchorElement>(
      'a[href*="/user/"], a[href*="/groups/"][href*="/user/"], a[role="link"][href*="facebook.com/"]',
    ),
  ];
  for (const l of links) {
    const h = l.href.split("?")[0];
    if (/\/user\/|profile\.php|facebook\.com\/[^/]+$/.test(h)) return h;
  }
  return null;
}

export function getBadges(scope: Element): string[] {
  const txt = ((scope as HTMLElement).innerText || "").slice(0, 400).toLowerCase();
  const found: string[] = [];
  const map: Record<string, string[]> = {
    admin: ["admin", "администратор"],
    moderator: ["moderator", "модератор"],
    top_contributor: ["top contributor", "топ-участник", "топ участник"],
    author: ["author", "автор"],
    verified: ["verified", "подтвержд"],
  };
  for (const [k, words] of Object.entries(map)) {
    if (words.some((w) => txt.includes(w))) found.push(k);
  }
  scope.querySelectorAll("[aria-label]").forEach((el) => {
    const al = (el.getAttribute("aria-label") || "").toLowerCase();
    if (al.includes("top contributor") && !found.includes("top_contributor"))
      found.push("top_contributor");
  });
  return found;
}

export function getReactions(scope: Element): number | null {
  let best: number | null = null;
  scope.querySelectorAll("[aria-label]").forEach((el) => {
    const al = el.getAttribute("aria-label") || "";
    if (/reaction|нравит|like|отмет/i.test(al)) {
      const n = parseCount(al);
      if (n != null && (best == null || n > best)) best = n;
    }
  });
  return best;
}

export function getCommentCountShown(scope: Element): number | null {
  let best: number | null = null;
  scope.querySelectorAll('[role="button"], a, span').forEach((el) => {
    const t = (el as HTMLElement).innerText || "";
    if (/comment|коммент/i.test(t)) {
      const n = parseCount(t);
      if (n != null && (best == null || n > best)) best = n;
    }
  });
  return best;
}

export function getEdited(scope: Element): boolean | null {
  const t = ((scope as HTMLElement).innerText || "").toLowerCase();
  return /edited|изменено|ред\./.test(t) ? true : null;
}

export function getOutboundLinks(scope: Element): string[] | null {
  const hrefs = [...scope.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')]
    .map((a) => a.href)
    .filter((h) => !/facebook\.com/.test(h));
  return hrefs.length ? hrefs.slice(0, 10) : null;
}

export function getHasImage(scope: Element): boolean | null {
  return scope.querySelector('img[src*="scontent"], img[referrerpolicy]') ? true : null;
}

export function getShares(scope: Element): number | null {
  let best: number | null = null;
  scope.querySelectorAll('[role="button"], a, span').forEach((el) => {
    const t = (el as HTMLElement).innerText || "";
    if (/share|поделил/i.test(t)) {
      const n = parseCount(t);
      if (n != null && (best == null || n > best)) best = n;
    }
  });
  return best;
}

export function getComments(a: Element, cfg: RuntimeConfig): CommentRecord[] {
  const inner = [...a.querySelectorAll<HTMLElement>(cfg.postSelector)].filter((c) => c !== a);
  return inner
    .map((c) => {
      let depth = 0;
      let p: Element | null = c.parentElement;
      while (p && p !== a) {
        if (p.matches && p.matches(cfg.postSelector)) depth++;
        p = p.parentElement;
      }
      return {
        author: getAuthor(c, cfg),
        authorProfile: getAuthorProfile(c),
        badges: getBadges(c),
        reactions: getReactions(c),
        text: [...c.querySelectorAll<HTMLElement>(cfg.textSelector)]
          .map((d) => d.innerText.trim())
          .filter(Boolean)
          .join(" ")
          .slice(0, 4000),
        depth,
        replyTo: null,
      } as CommentRecord;
    })
    .filter((c) => c.text);
}

export function idFor(a: Element, parsed: ParsedTime, cfg: RuntimeConfig): string {
  return parsed.permalink || "hash:" + (getAuthor(a, cfg) || "") + "|" + getText(a, cfg).slice(0, 80);
}

// --- field registry: name -> {desc, core, extractor} -----------------------
export interface FieldMeta {
  desc: string;
  core: boolean;
  fn: (a: Element) => unknown;
}

export function fieldRegistry(cfg: RuntimeConfig): Record<string, FieldMeta> {
  return {
    author: { desc: "Author", core: true, fn: (a) => getAuthor(a, cfg) },
    text: { desc: "Post text", core: true, fn: (a) => getText(a, cfg) },
    ts: { desc: "Absolute date (for period cutoff)", core: false, fn: (a) => parseTime(a, cfg).ts },
    permalink: { desc: "Post link (dedup)", core: false, fn: (a) => parseTime(a, cfg).permalink },
    authorProfile: { desc: "Author profile (id, without visiting)", core: false, fn: (a) => getAuthorProfile(a) },
    badges: { desc: "Role badges (admin/mod/top)", core: false, fn: (a) => { const b = getBadges(a); return b.length ? b : null; } },
    reactions: { desc: "Reactions (engagement)", core: false, fn: (a) => getReactions(a) },
    commentCountShown: { desc: "Shown comment count", core: false, fn: (a) => getCommentCountShown(a) },
    edited: { desc: "'Edited' marker", core: false, fn: (a) => getEdited(a) },
    outboundLinks: { desc: "Outbound links in the post", core: false, fn: (a) => getOutboundLinks(a) },
    hasImage: { desc: "Has image", core: false, fn: (a) => getHasImage(a) },
    shares: { desc: "'Shares' count", core: false, fn: (a) => getShares(a) },
  };
}

/** Optional-field extractors used by the collector when a field is enabled. */
export const OPTIONAL_EXTRACTORS: Record<
  OptionalFieldName,
  (a: Element, cfg: RuntimeConfig) => unknown
> = {
  ts: (a, cfg) => parseTime(a, cfg).ts,
  permalink: (a, cfg) => parseTime(a, cfg).permalink,
  authorProfile: (a) => getAuthorProfile(a),
  badges: (a) => getBadges(a),
  reactions: (a) => getReactions(a),
  commentCountShown: (a) => getCommentCountShown(a),
  edited: (a) => getEdited(a),
  outboundLinks: (a) => getOutboundLinks(a),
  hasImage: (a) => getHasImage(a),
  shares: (a) => getShares(a),
};
