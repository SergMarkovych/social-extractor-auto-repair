// ============================================================================
// Pure buffer search. No chrome / DOM imports so it can be unit-tested; the
// popup loads the buffer and renders the result.
// ============================================================================

import type { PostRecord } from "./types";

export interface PostMatch {
  author: string;
  snippet: string;
  permalink: string;
}

export interface SearchResult {
  count: number; // total matches (before the display limit)
  matches: PostMatch[];
}

/** A short excerpt of `text` centred on the first occurrence of `q`. */
export function snippet(text: string, q: string, span = 60): string {
  const t = text || "";
  const i = q ? t.toLowerCase().indexOf(q) : -1;
  if (i < 0) return t.slice(0, span * 2);
  const start = Math.max(0, i - span);
  const end = Math.min(t.length, i + q.length + span);
  return (start > 0 ? "…" : "") + t.slice(start, end) + (end < t.length ? "…" : "");
}

/** Case-insensitive substring search over author + text. */
export function searchPosts(posts: PostRecord[], query: string, limit = 20): SearchResult {
  const q = (query || "").trim().toLowerCase();
  if (!q) return { count: 0, matches: [] };
  const hits = posts.filter(
    (p) => (p.author || "").toLowerCase().includes(q) || (p.text || "").toLowerCase().includes(q),
  );
  const matches = hits.slice(0, limit).map((p) => ({
    author: p.author || "(anon)",
    snippet: snippet(p.text || "", q),
    permalink: p.permalink || "",
  }));
  return { count: hits.length, matches };
}
