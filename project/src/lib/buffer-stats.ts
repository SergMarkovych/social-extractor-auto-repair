// ============================================================================
// Pure analytics over a collected buffer. No chrome / DOM imports so it can be
// unit-tested directly; the popup renders the result.
// ============================================================================

import type { PostRecord } from "./types";

export interface BufferStats {
  total: number;
  uniqueAuthors: number;
  topAuthors: { author: string; count: number }[];
  earliest: number | null; // epoch ms (oldest post ts), null if none parseable
  latest: number | null;
  withText: number;
  withPermalink: number;
  totalComments: number;
}

/** Compute summary stats from a profile's persisted posts. Pure + deterministic. */
export function bufferStats(posts: PostRecord[]): BufferStats {
  const authors = new Map<string, number>();
  let earliest: number | null = null;
  let latest: number | null = null;
  let withText = 0;
  let withPermalink = 0;
  let totalComments = 0;

  for (const p of posts) {
    const a = (p.author || "").trim();
    if (a) authors.set(a, (authors.get(a) || 0) + 1);
    if (p.text && p.text.trim()) withText++;
    if (p.permalink) withPermalink++;
    totalComments += Number(p.commentCount) || 0;
    const ts = typeof p.ts === "number" && !Number.isNaN(p.ts) ? p.ts : null;
    if (ts != null) {
      if (earliest == null || ts < earliest) earliest = ts;
      if (latest == null || ts > latest) latest = ts;
    }
  }

  const topAuthors = [...authors.entries()]
    .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
    .slice(0, 5)
    .map(([author, count]) => ({ author, count }));

  return {
    total: posts.length,
    uniqueAuthors: authors.size,
    topAuthors,
    earliest,
    latest,
    withText,
    withPermalink,
    totalComments,
  };
}
