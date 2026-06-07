// ============================================================================
// Pure scheduling math for the recurring scheduler. No chrome / storage imports
// so it can be unit-tested directly. recurring.ts (the chrome-bound orchestrator)
// imports these.
// ============================================================================

import type { ScheduleConfig } from "../../lib/types";

/** Is a schedule actually active (enabled with sane values)? */
export function isActive(s: ScheduleConfig | undefined): s is ScheduleConfig {
  if (!s || !s.enabled) return false;
  if (s.mode === "interval") return s.everyHours >= 1;
  if (s.mode === "daily") return s.dailyHour >= 0 && s.dailyHour <= 23;
  return false;
}

/**
 * Compute the next run time (epoch ms) for a schedule, strictly after `from`.
 * Pure + deterministic given `from`; exported for unit tests.
 */
export function computeNextRun(s: ScheduleConfig, from: number = Date.now()): number {
  const fromDate = new Date(from);

  if (s.mode === "interval") {
    const everyHours = Math.max(1, s.everyHours);
    const stepMs = everyHours * 3600_000;
    let next = from + stepMs;
    // If weekday-limited, roll forward to an allowed day. The guard must span at
    // least 8 days (an allowed weekday is always within 7) — sized by the step so
    // a sub-daily interval can't exhaust it before reaching the next allowed day.
    if (s.days && s.days.length) {
      const maxSteps = Math.ceil((8 * 24) / everyHours);
      let guard = 0;
      while (!s.days.includes(new Date(next).getDay()) && guard++ < maxSteps) {
        next += stepMs;
      }
    }
    return next;
  }

  // mode === "daily": next occurrence of HH:MM in local time.
  const candidate = new Date(fromDate);
  candidate.setHours(s.dailyHour, s.dailyMinute || 0, 0, 0);
  if (candidate.getTime() <= from) candidate.setDate(candidate.getDate() + 1);
  // Respect weekday limits (rolls by whole days; 8 spans any weekday gap).
  if (s.days && s.days.length) {
    let guard = 0;
    while (!s.days.includes(candidate.getDay()) && guard++ < 8) {
      candidate.setDate(candidate.getDate() + 1);
    }
  }
  return candidate.getTime();
}
