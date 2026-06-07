// ============================================================================
// Pure social-count parser. No chrome / DOM imports so it can be unit-tested
// directly (util.ts re-exports it; util.ts itself is chrome-bound via Logger).
// ============================================================================

/**
 * Parse social counts: "1.2K", "1,234", "3M", "5К"/"2М" (RU), case-insensitive.
 * Returns a rounded integer, or null if there's no number.
 */
export function parseCount(s: string | null | undefined): number | null {
  if (!s) return null;
  // Suffixes: latin K/M and Cyrillic К/М (both cases). The previous class
  // duplicated Cyrillic М and omitted latin uppercase M, so "3M" parsed as 3.
  const m = s.replace(/\s/g, "").match(/([\d.,]+)([KkMmКкМм])?/);
  if (!m) return null;
  const suf = (m[2] || "").toLowerCase();
  // With a K/M suffix the base is a small number, so a lone separator is a
  // decimal point ("1.2K" === "1,2K" === 1200). Without a suffix, separators are
  // thousands grouping ("1,234" === 1234).
  const raw = suf ? m[1].replace(/,/g, ".") : m[1].replace(/[.,]/g, "");
  let n = parseFloat(raw);
  if (suf === "k" || suf === "к") n *= 1e3;
  if (suf === "m" || suf === "м") n *= 1e6;
  return Number.isNaN(n) ? null : Math.round(n);
}
