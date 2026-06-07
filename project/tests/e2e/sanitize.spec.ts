/**
 * Unit tests for sanitize() (AB#369). Pins two properties:
 *  - already-safe ASCII keys are returned unchanged (existing buffers keep their
 *    namespace — no migration impact);
 *  - distinct lossy keys (Cyrillic, special chars) never collide onto one buffer.
 *
 * storage.ts uses chrome only inside function bodies, so importing it in Node is
 * fine (nothing runs at module load).
 */
import { test, expect } from "@playwright/test";
import { sanitize } from "../../src/lib/storage";

test("already-safe ASCII keys are unchanged (no migration impact)", () => {
  expect(sanitize("habr")).toBe("habr");
  expect(sanitize("facebook")).toBe("facebook");
  expect(sanitize("habr.com")).toBe("habr.com");
  expect(sanitize("a_b-c.d")).toBe("a_b-c.d");
});

test("distinct lossy keys never collide onto one namespace", () => {
  // Naively both Cyrillic names collapse to "____".
  expect(sanitize("Хабр")).not.toBe(sanitize("Тест"));
  // Special chars that all map to "_" must stay distinct too.
  expect(sanitize("a/b")).not.toBe(sanitize("a b"));
  expect(sanitize("a/b")).not.toBe(sanitize("a_b"));
  expect(sanitize("a b")).not.toBe(sanitize("a_b"));
});

test("sanitize is deterministic, key-safe, and handles empties", () => {
  expect(sanitize("Хабр")).toBe(sanitize("Хабр")); // stable
  expect(sanitize("Хабр")).toMatch(/^[\w.-]+$/); // result is namespace-safe
  expect(sanitize("a/b")).toMatch(/^[\w.-]+$/);
  expect(sanitize("")).toBe("default");
  expect(sanitize(null as unknown as string)).toBe("default");
});
