// ============================================================================
// Pure, context-agnostic helpers. No DOM, no chrome.* beyond storage logging.
// ============================================================================

import type { LogLevel, LogEntry } from "./types";
import { appendLog } from "./storage";
import { t } from "./i18n";

export interface CodedLog {
  code: string;
  params?: Record<string, string | number>;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

export const rand = (a: number, b: number): number =>
  a + Math.floor(Math.random() * (b - a));

/** Parse social counts: "1.2K", "1,234", "5", with RU suffixes. */
export function parseCount(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = s.replace(/\s/g, "").match(/([\d.,]+)\s*([KkКМmМ])?/);
  if (!m) return null;
  let n = parseFloat(m[1].replace(/,/g, ""));
  const suf = (m[2] || "").toLowerCase();
  if (suf === "k" || suf === "к") n *= 1e3;
  if (suf === "m" || suf === "м") n *= 1e6;
  return Number.isNaN(n) ? null : Math.round(n);
}

/**
 * Storage-backed ring logger. Records only technical facts — never post text
 * or names — preserving the privacy guarantee from the spec.
 */
export class Logger {
  readonly session = "s" + Date.now().toString(36);

  constructor(
    private profileKey: () => string,
    private profileLabel: () => string | null,
    private url: () => string,
  ) {}

  private async write(
    level: LogLevel,
    where: string,
    message: unknown,
    extra?: Record<string, unknown>,
  ): Promise<void> {
    const entry: LogEntry = {
      t: new Date().toISOString(),
      level,
      where,
      msg: String((message as { message?: string })?.message ?? message ?? "").slice(0, 500),
      profile: this.profileLabel(),
      url: this.url(),
      session: this.session,
      ...(extra || {}),
    };
    try {
      await appendLog(this.profileKey(), entry);
    } catch {
      /* logging must never throw into the caller */
    }
    const tag = "[Extractor]";
    if (level === "error") console.error(tag, where, message, extra || "");
    else if (level === "warn") console.warn(tag, where, message, extra || "");
    else console.log(tag, where, message, extra || "");
  }

  err(where: string, e: unknown, extra?: Record<string, unknown>): Promise<void> {
    const stack = (e as { stack?: string })?.stack;
    return this.write("error", where, e, {
      stack: stack ? String(stack).slice(0, 800) : undefined,
      ...extra,
    });
  }
  warn(where: string, m: unknown, extra?: Record<string, unknown>): Promise<void> {
    return this.write("warn", where, m, extra);
  }
  info(where: string, m: unknown, extra?: Record<string, unknown>): Promise<void> {
    return this.write("info", where, m, extra);
  }

  coded(
    level: LogLevel,
    where: string,
    c: CodedLog,
    extra?: Record<string, unknown>,
  ): Promise<void> {
    return this.write(level, where, t(c.code, "en", c.params), {
      code: c.code,
      params: c.params,
      ...extra,
    });
  }
}
