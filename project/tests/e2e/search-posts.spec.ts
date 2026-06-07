/**
 * Unit tests for searchPosts + snippet (AB#373). Pure -> runs in Node.
 */
import { test, expect } from "@playwright/test";
import { searchPosts, snippet } from "../../src/lib/search-posts";
import type { PostRecord } from "../../src/lib/types";

const post = (o: Partial<PostRecord>): PostRecord =>
  ({
    id: "x", permalink: "", author: "", text: "", timeLabel: "", ts: null,
    commentCount: 0, comments: [], scrapedAt: "", status: "complete", ...o,
  } as PostRecord);

test("matches author and text, case-insensitive", () => {
  const posts = [
    post({ id: "1", author: "Alice", text: "bought an ETF" }),
    post({ id: "2", author: "Bob", text: "sold ALICE corp shares" }),
    post({ id: "3", author: "Carol", text: "nothing relevant" }),
  ];
  const r = searchPosts(posts, "alice");
  expect(r.count).toBe(2); // Alice (author) + "ALICE corp" (text)
  expect(r.matches.map((m) => m.author).sort()).toEqual(["Alice", "Bob"]);
});

test("empty / whitespace query -> no matches", () => {
  const r = searchPosts([post({ author: "x", text: "y" })], "  ");
  expect(r.count).toBe(0);
  expect(r.matches).toEqual([]);
});

test("display limit caps matches, but count is the total", () => {
  const posts = Array.from({ length: 30 }, (_, i) => post({ id: "p" + i, text: "keyword here" }));
  const r = searchPosts(posts, "keyword", 20);
  expect(r.count).toBe(30);
  expect(r.matches.length).toBe(20);
});

test("snippet windows around the match with ellipses", () => {
  const text = "x".repeat(200) + "NEEDLE" + "y".repeat(200);
  const s = snippet(text, "needle", 10);
  expect(s).toContain("NEEDLE");
  expect(s.startsWith("…")).toBe(true);
  expect(s.endsWith("…")).toBe(true);
  expect(s.length).toBeLessThan(60); // windowed, not the full 406 chars
});

test("snippet of short text with no match returns a prefix", () => {
  expect(snippet("short text", "zzz", 60)).toBe("short text");
});
