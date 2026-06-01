// ============================================================================
// Recurring per-profile scheduler. Separate from scheduler.ts (which handles
// pauses BETWEEN sessions of one run). This module triggers a profile's
// collection on a repeating cadence — "every N hours" or "daily at HH:MM",
// optionally limited to certain weekdays.
//
// Design (service worker is stateless):
//   - One chrome.alarms alarm per scheduled profile: RECUR_PREFIX + key.
//   - Schedules live on the Profile (profile.schedule), default disabled.
//   - reconcileSchedules() is the single source of truth: it reads all
//     profiles and (re)arms or clears alarms to match. Called on install, on
//     cold start, and whenever the user edits a schedule.
//   - On fire, we find/open the profile's tab and start auto-collection via
//     the existing scheduler (startAuto), reusing all the safety machinery.
//
// Safety: this only removes the manual "click start". All humanity pauses,
// per-day caps, blocked/empty/error stops from scheduler.ts still apply.
// ============================================================================

import type { Profile, ScheduleConfig, RuntimeConfig } from "../../lib/types";
import { getProfiles, setProfiles, appendLog } from "../../lib/storage";
import { startAuto } from "./scheduler";

export const RECUR_PREFIX = "fb_recurring__";

async function bgLog(
  level: "error" | "warn" | "info",
  where: string,
  message: string,
  profKey?: string,
): Promise<void> {
  try {
    await appendLog(profKey || "default", {
      t: new Date().toISOString(),
      level,
      where: "recur:" + where,
      msg: String(message || "").slice(0, 500),
    });
  } catch {
    /* ignore */
  }
}

/** Is a schedule actually active (enabled with sane values)? */
function isActive(s: ScheduleConfig | undefined): s is ScheduleConfig {
  if (!s || !s.enabled) return false;
  if (s.mode === "interval") return s.everyHours >= 1;
  if (s.mode === "daily") return s.dailyHour >= 0 && s.dailyHour <= 23;
  return false;
}

/**
 * Compute the next run time (epoch ms) for a schedule, strictly after `from`.
 * Exported for unit-style checks.
 */
export function computeNextRun(s: ScheduleConfig, from: number = Date.now()): number {
  const fromDate = new Date(from);

  if (s.mode === "interval") {
    const stepMs = Math.max(1, s.everyHours) * 3600_000;
    let next = from + stepMs;
    // If weekday-limited, roll forward to an allowed day.
    if (s.days && s.days.length) {
      let guard = 0;
      while (!s.days.includes(new Date(next).getDay()) && guard++ < 14) {
        next += stepMs;
      }
    }
    return next;
  }

  // mode === "daily": next occurrence of HH:MM in local time.
  const candidate = new Date(fromDate);
  candidate.setHours(s.dailyHour, s.dailyMinute || 0, 0, 0);
  if (candidate.getTime() <= from) candidate.setDate(candidate.getDate() + 1);
  // Respect weekday limits.
  if (s.days && s.days.length) {
    let guard = 0;
    while (!s.days.includes(candidate.getDay()) && guard++ < 14) {
      candidate.setDate(candidate.getDate() + 1);
    }
  }
  return candidate.getTime();
}

/**
 * Read every profile and make chrome.alarms exactly match the set of enabled
 * schedules. Clears alarms for disabled/removed profiles, (re)arms the rest.
 * Persists computed nextRunAt back onto each profile for the UI to show.
 */
export async function reconcileSchedules(): Promise<void> {
  const profiles = await getProfiles();
  const existing = await chrome.alarms.getAll();
  const wanted = new Set<string>();
  let mutated = false;

  for (const key of Object.keys(profiles)) {
    const prof = profiles[key];
    const s = prof.schedule;
    if (!isActive(s)) continue;

    const alarmName = RECUR_PREFIX + key;
    wanted.add(alarmName);

    // Re-arm only if no live alarm exists for this profile (avoid resetting the
    // countdown on every reconcile).
    const live = existing.find((a) => a.name === alarmName);
    if (!live) {
      const next = computeNextRun(s);
      chrome.alarms.create(alarmName, { when: next });
      prof.schedule = { ...s, nextRunAt: next };
      mutated = true;
      await bgLog("info", "reconcile", `Запланирован запуск: ${new Date(next).toLocaleString()}`, key);
    } else if (s.nextRunAt !== live.scheduledTime) {
      prof.schedule = { ...s, nextRunAt: live.scheduledTime };
      mutated = true;
    }
  }

  // Clear alarms whose profile is no longer scheduled.
  for (const a of existing) {
    if (a.name.startsWith(RECUR_PREFIX) && !wanted.has(a.name)) {
      await chrome.alarms.clear(a.name);
    }
  }

  if (mutated) await setProfiles(profiles);
}

/** True if the alarm name belongs to this module. */
export function isRecurringAlarm(name: string): boolean {
  return name.startsWith(RECUR_PREFIX);
}

/** Build a RuntimeConfig from a stored profile (mirrors popup's runtimeCfg). */
function toRuntimeCfg(prof: Profile): RuntimeConfig {
  return { ...prof, _key: prof.key, _label: prof.label };
}

/**
 * Find a tab on the profile's site, or open one, then start auto-collection.
 * Returns false if it couldn't (and logs why).
 */
async function triggerProfile(prof: Profile): Promise<boolean> {
  const match = prof.urlMatch || "";
  let tabId: number | undefined;

  // Prefer an already-open tab on the site (less suspicious than a fresh one).
  if (match) {
    const tabs = await chrome.tabs.query({});
    const hit = tabs.find((t) => t.url && t.url.includes(match));
    if (hit?.id != null) tabId = hit.id;
  }
  // Otherwise open the profile's home URL in a background tab.
  if (tabId == null) {
    const url = prof.homeUrl || (match ? `https://${match}` : "");
    if (!url) {
      await bgLog("warn", "trigger", "Нет URL для открытия — пропуск", prof.key);
      return false;
    }
    const tab = await chrome.tabs.create({ url, active: false });
    tabId = tab.id;
    // Give the content script time to load before starting.
    await new Promise((r) => setTimeout(r, 8000));
  }
  if (tabId == null) return false;

  await startAuto({
    tabId,
    cfg: toRuntimeCfg(prof),
    cutoff: null,
    // Conservative defaults for unattended runs; profile timing still applies.
    maxSessionsPerDay: 4,
  });
  return true;
}

/**
 * Handle a recurring alarm firing: run the profile, then schedule the next
 * occurrence and persist bookkeeping.
 */
export async function onRecurringAlarm(name: string): Promise<void> {
  const key = name.slice(RECUR_PREFIX.length);
  const profiles = await getProfiles();
  const prof = profiles[key];
  if (!prof || !isActive(prof.schedule)) {
    await chrome.alarms.clear(name);
    return;
  }

  const now = Date.now();
  try {
    const ok = await triggerProfile(prof);
    await bgLog(ok ? "info" : "warn", "fire",
      ok ? "Плановый запуск профиля" : "Плановый запуск не удался", key);
  } catch (e) {
    await bgLog("error", "fire", (e as Error)?.message || String(e), key);
  }

  // Schedule the next occurrence regardless of this run's outcome.
  const next = computeNextRun(prof.schedule!, now);
  chrome.alarms.create(name, { when: next });
  prof.schedule = { ...prof.schedule!, lastRunAt: now, nextRunAt: next };
  await setProfiles(profiles);
}
