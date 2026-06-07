// ============================================================================
// Shared debug-state renderer. Turns a DEBUG_STATE response into display lines.
// Used by both the popup's Debug tab and the persistent side-panel monitor so
// the two views can never drift. Pure: takes the state + language, returns lines.
// ============================================================================

import { fmtBytes } from "./system";
import { t, type Language } from "./i18n";

function fmtMs(ms: number | null, lang: Language): string {
  if (ms == null) return t("debug.dash", lang);
  const s = Math.round(ms / 1000);
  return s < 60 ? t("debug.secs", lang, { s }) : t("debug.minssecs", lang, { m: Math.floor(s / 60), s: s % 60 });
}

function logLine(
  e: { code?: string; params?: Record<string, string | number>; msg?: string },
  lang: Language,
): string {
  return e.code ? t(e.code, lang, e.params) : e.msg || "";
}

/** Render a DEBUG_STATE response into display lines (empty-ish → a single note). */
export function renderDebugLines(d: Record<string, unknown> | undefined, lang: Language): string[] {
  if (!d || !d.ok) return [t("debug.noResponse", lang)];
  const g = (k: string) => d[k] as never;
  const dash = t("debug.dash", lang);
  const L: string[] = [];
  L.push(t("debug.state", lang, {
    state: d.running ? t("debug.collecting", lang) : t("debug.stopped", lang),
    auto: d.autoMode ? t("debug.auto", lang) : "",
  }));
  L.push(t("debug.statusLine", lang, { status: t(String(d.status || ""), lang) || dash }));
  if (d.endReason) L.push(t("debug.endReason", lang, { reason: String(d.endReason) }));
  L.push("", t("debug.profile", lang, { profile: String(d.profile) }));
  L.push(t("debug.bufferLine", lang, { total: String(d.total), size: fmtBytes(Number(d.bytes) || 0), gained: String(d.sessionGained) }));
  L.push(t("debug.cutoffLine", lang, { cutoff: (d.cutoff as string) || t("debug.unset", lang) }), "");
  L.push(t("debug.postsOnPage", lang, { count: String(d.postsOnPage) }));
  L.push(t("debug.streaks", lang, {
    empty: String(d.emptyStreak ?? 0), maxEmpty: String(d.maxEmptyStreak ?? dash),
    error: String(d.errorStreak ?? 0), maxError: String(d.maxErrorStreak ?? dash),
  }));
  L.push(t("debug.expandClicks", lang, { clicks: String(d.expandClicks) }));
  L.push(t("debug.pageHeight", lang, { height: String(d.pageHeight) }));
  L.push(t("debug.nextStep", lang, { ms: fmtMs(g("nextActionInMs"), lang) }));
  if (d.sessionElapsedMs != null) L.push(t("debug.sessionElapsed", lang, { elapsed: fmtMs(g("sessionElapsedMs"), lang), limit: fmtMs(g("sessionLimitMs"), lang) }));
  L.push("", t("debug.lastPost", lang, { author: t(String(d.lastPostAuthor || ""), lang) || dash }));
  if (d.lastPostPreview) L.push(t("debug.lastPostPreview", lang, { preview: String(d.lastPostPreview) }));
  L.push("", t("debug.logHeader", lang));
  const tail = (d.logTail as { level: string; t: string; where: string; msg: string; code?: string; params?: Record<string, string | number> }[]) || [];
  tail.forEach((e) => {
    const icon = e.level === "error" ? "❌" : e.level === "warn" ? "⚠️" : "·";
    L.push(`${icon} ${(e.t || "").slice(11, 19)} ${e.where}: ${logLine(e, lang)}`);
  });
  if (!tail.length) L.push(t("debug.logEmpty", lang));
  return L;
}
