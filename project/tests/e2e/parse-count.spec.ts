/**
 * Unit tests for parseCount (AB#367). Pure module -> runs in Node, no browser.
 * Pins the million-suffix bug (latin "M" was omitted from the suffix class) and
 * the decimal-comma handling.
 */
import { test, expect } from "@playwright/test";
import { parseCount } from "../../src/lib/parse-count";

test("latin K/M suffixes (incl. the omitted uppercase M)", () => {
  expect(parseCount("1.2K")).toBe(1200);
  expect(parseCount("3M")).toBe(3_000_000); // was 3 before the fix
  expect(parseCount("1.2M")).toBe(1_200_000); // was 1
  expect(parseCount("5k")).toBe(5000);
  expect(parseCount("2m")).toBe(2_000_000);
});

test("cyrillic К/М suffixes, both cases", () => {
  expect(parseCount("5К")).toBe(5000); // Cyrillic capital Ka
  expect(parseCount("5к")).toBe(5000); // Cyrillic small ka (was unmatched)
  expect(parseCount("2М")).toBe(2_000_000); // Cyrillic capital Em
  expect(parseCount("2м")).toBe(2_000_000); // Cyrillic small em (was unmatched)
});

test("decimal comma vs thousands grouping", () => {
  expect(parseCount("1,2K")).toBe(1200); // decimal comma + suffix (was 12000)
  expect(parseCount("1,234")).toBe(1234); // thousands grouping
  expect(parseCount("12,345")).toBe(12345);
  expect(parseCount("1.2K")).toBe(1200);
});

test("plain numbers, trailing words, and junk", () => {
  expect(parseCount("5")).toBe(5);
  expect(parseCount("0")).toBe(0);
  expect(parseCount("1.2K reactions")).toBe(1200); // trailing text ignored
  expect(parseCount("")).toBeNull();
  expect(parseCount(null)).toBeNull();
  expect(parseCount(undefined)).toBeNull();
  expect(parseCount("no digits here")).toBeNull();
});
