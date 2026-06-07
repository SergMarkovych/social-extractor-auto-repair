/**
 * Unit tests for the recurring-scheduler date math (AB#361).
 *
 * recurring-core.ts is pure (no chrome imports), so this runs in plain Node — no
 * browser launched. Covers interval + daily modes, weekday filters, and pins the
 * AB#361 bug: an interval+weekday schedule must never return a disallowed day.
 */
import { test, expect } from "@playwright/test";
import { computeNextRun } from "../../src/features/scheduler/recurring-core";
import type { ScheduleConfig } from "../../src/lib/types";

const sched = (o: Partial<ScheduleConfig>): ScheduleConfig =>
  ({ enabled: true, mode: "interval", everyHours: 4, dailyHour: 9, dailyMinute: 0, days: [], ...o } as ScheduleConfig);

test("interval, unrestricted: next run is exactly everyHours later", () => {
  const from = new Date(2024, 5, 5, 12, 0, 0, 0).getTime();
  const next = computeNextRun(sched({ mode: "interval", everyHours: 4, days: [] }), from);
  expect(next - from).toBe(4 * 3600_000);
});

test("interval + weekday filter never returns a disallowed day (AB#361)", () => {
  // A Saturday at noon; "every 2h, weekdays only" must land Mon–Fri, not Sunday.
  // The pre-fix 14-step guard returned a Sunday here.
  const sat = new Date(2024, 5, 1, 12, 0, 0, 0);
  expect(sat.getDay(), "fixture must be a Saturday").toBe(6);
  const next = computeNextRun(sched({ mode: "interval", everyHours: 2, days: [1, 2, 3, 4, 5] }), sat.getTime());
  expect(next).toBeGreaterThan(sat.getTime());
  expect([1, 2, 3, 4, 5], "next run must fall on an allowed weekday").toContain(new Date(next).getDay());
});

test("interval + weekday filter, hourly over a weekend still lands on a weekday", () => {
  const sun = new Date(2024, 5, 2, 23, 0, 0, 0); // Sunday late
  expect(sun.getDay()).toBe(0);
  const next = computeNextRun(sched({ mode: "interval", everyHours: 1, days: [1, 2, 3, 4, 5] }), sun.getTime());
  expect([1, 2, 3, 4, 5]).toContain(new Date(next).getDay());
});

test("daily: same day if HH:MM is still ahead, else next day", () => {
  const morning = new Date(2024, 5, 5, 8, 0, 0, 0).getTime();
  const n1 = computeNextRun(sched({ mode: "daily", dailyHour: 9, dailyMinute: 0, days: [] }), morning);
  expect(new Date(n1).getHours()).toBe(9);
  expect(new Date(n1).getDate()).toBe(5);

  const afterTime = new Date(2024, 5, 5, 10, 0, 0, 0).getTime();
  const n2 = computeNextRun(sched({ mode: "daily", dailyHour: 9, dailyMinute: 0, days: [] }), afterTime);
  expect(new Date(n2).getDate()).toBe(6);
});

test("daily + single weekday rolls forward to that weekday at HH:MM", () => {
  const wed = new Date(2024, 5, 5, 10, 0, 0, 0);
  expect(wed.getDay()).toBe(3); // Wednesday
  const next = computeNextRun(sched({ mode: "daily", dailyHour: 9, dailyMinute: 30, days: [1] }), wed.getTime());
  expect(new Date(next).getDay(), "must land on Monday").toBe(1);
  expect(new Date(next).getHours()).toBe(9);
  expect(new Date(next).getMinutes()).toBe(30);
  expect(next).toBeGreaterThan(wed.getTime());
});
