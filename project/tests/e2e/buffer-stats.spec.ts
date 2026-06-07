/**
 * Unit tests for bufferStats (AB#372). Pure module -> runs in Node, no browser.
 */
import { test, expect } from "@playwright/test";
import { bufferStats } from "../../src/lib/buffer-stats";
import type { PostRecord } from "../../src/lib/types";

const post = (o: Partial<PostRecord>): PostRecord =>
  ({
    id: "x", permalink: "", author: "", text: "", timeLabel: "", ts: null,
    commentCount: 0, comments: [], scrapedAt: "", status: "complete", ...o,
  } as PostRecord);

test("counts, unique + top authors, comments, withText", () => {
  const s = bufferStats([
    post({ id: "1", author: "Alice", text: "hi", commentCount: 2 }),
    post({ id: "2", author: "Alice", text: "yo", commentCount: 3 }),
    post({ id: "3", author: "Bob", text: "", commentCount: 0 }),
    post({ id: "4", author: "", text: "anon" }),
  ]);
  expect(s.total).toBe(4);
  expect(s.uniqueAuthors).toBe(2); // Alice, Bob; empty author not counted
  expect(s.topAuthors[0]).toEqual({ author: "Alice", count: 2 });
  expect(s.topAuthors[1]).toEqual({ author: "Bob", count: 1 });
  expect(s.totalComments).toBe(5);
  expect(s.withText).toBe(3); // hi, yo, anon (Bob's "" excluded)
});

test("date range comes from ts; nulls ignored", () => {
  const s = bufferStats([
    post({ id: "1", ts: 1000 }),
    post({ id: "2", ts: 5000 }),
    post({ id: "3", ts: null }),
    post({ id: "4", ts: 3000 }),
  ]);
  expect(s.earliest).toBe(1000);
  expect(s.latest).toBe(5000);
});

test("withPermalink count, top-5 cap, deterministic tie-break", () => {
  const posts = [
    post({ id: "p1", permalink: "u1" }),
    post({ id: "p2", permalink: "" }),
    ...["A", "B", "C", "D", "E", "F"].map((a, i) => post({ id: "a" + i, author: a })),
  ];
  const s = bufferStats(posts);
  expect(s.withPermalink).toBe(1);
  expect(s.topAuthors.length).toBe(5); // capped
  expect(s.topAuthors.map((x) => x.author)).toEqual(["A", "B", "C", "D", "E"]); // count tie -> alpha
});

test("empty buffer", () => {
  const s = bufferStats([]);
  expect(s.total).toBe(0);
  expect(s.uniqueAuthors).toBe(0);
  expect(s.topAuthors).toEqual([]);
  expect(s.earliest).toBeNull();
  expect(s.latest).toBeNull();
  expect(s.totalComments).toBe(0);
});
