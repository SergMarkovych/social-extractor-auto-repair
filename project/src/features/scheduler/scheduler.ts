// ============================================================================
// Auto-resume scheduler. Lives in the service worker, which is stateless and
// dies when idle — so every step re-hydrates state from storage and uses
// chrome.alarms (not timers) to schedule the next session.
//
// Safety priority #1: large randomized pauses, per-day session cap. This is
// NOT a speed-up — it just removes the manual click between sessions.
// ============================================================================

import type { EndReason, SchedulerState, RuntimeConfig } from "../../lib/types";
import { TERMINAL_REASONS } from "../../lib/types";
import { rand } from "../../lib/util";
import {
  getSchedulerState,
  setSchedulerState,
  appendLog,
} from "../../lib/storage";
import { sendToTab } from "../../lib/messaging";
import { healProfileSelectors } from "../../lib/config";
import { t } from "../../lib/i18n";

export const ALARM = "fb_next_session";

async function bgLogCoded(
  level: "error" | "warn" | "info",
  where: string,
  code: string,
  profKey: string | undefined,
  params?: Record<string, string | number>,
  extra?: Record<string, unknown>,
): Promise<void> {
  try {
    await appendLog(profKey || "default", {
      t: new Date().toISOString(),
      level,
      where: "bg:" + where,
      msg: t(code, "en", params).slice(0, 500),
      code,
      params,
      ...(extra || {}),
    });
  } catch {
    /* ignore */
  }
}

async function bgLogError(
  where: string,
  message: string,
  profKey: string | undefined,
): Promise<void> {
  try {
    await appendLog(profKey || "default", {
      t: new Date().toISOString(),
      level: "error",
      where: "bg:" + where,
      msg: String(message || "").slice(0, 500),
    });
  } catch {
    /* ignore */
  }
}

export interface AutoStartParams {
  tabId: number;
  cfg: RuntimeConfig;
  cutoff: string | null;
  maxSessionsPerDay?: number;
  pauseMinMin?: number;
  pauseMaxMin?: number;
}

export async function startAuto(p: AutoStartParams): Promise<void> {
  const state: SchedulerState = {
    active: true,
    tabId: p.tabId,
    cfg: p.cfg,
    cutoff: p.cutoff,
    sessionsToday: 0,
    sessionsDate: new Date().toDateString(),
    maxSessionsPerDay: p.maxSessionsPerDay ?? 8,
    pauseMinMin: p.pauseMinMin ?? 60,
    pauseMaxMin: p.pauseMaxMin ?? 120,
    startedAt: Date.now(),
    lastReason: null,
  };
  await setSchedulerState(state);
  await runSession();
}

export async function stopAuto(): Promise<void> {
  const s = await getSchedulerState();
  if (s) {
    s.active = false;
    await setSchedulerState(s);
  }
  await chrome.alarms.clear(ALARM);
}

export async function runSession(): Promise<void> {
  const s = await getSchedulerState();
  if (!s || !s.active) return;

  const today = new Date().toDateString();
  if (s.sessionsDate !== today) {
    s.sessionsDate = today;
    s.sessionsToday = 0;
  }
  if (s.sessionsToday >= s.maxSessionsPerDay) {
    await setSchedulerState(s);
    chrome.alarms.create(ALARM, { delayInMinutes: rand(360, 480) });
    return;
  }

  s.sessionsToday += 1;
  // Heal a stale cfg snapshot frozen at startAuto() time: a scheduler state
  // persisted across an extension update keeps its old cfg, so scheduled runs
  // keep false-blocking on the generic blockedTexts default even after the
  // stored profile was healed on popup open. Re-heal here; idempotent.
  const healedCfg = healProfileSelectors(s.cfg) as RuntimeConfig;
  if (healedCfg !== s.cfg) s.cfg = healedCfg;
  await setSchedulerState(s);

  try {
    await chrome.tabs.update(s.tabId, { active: false }); // don't steal focus
    const resp = await sendToTab(s.tabId, {
      type: "START",
      cfg: s.cfg,
      cutoff: s.cutoff,
      auto: true,
    });
    if (!resp) {
      await bgLogCoded("warn", "runSession", "sched.tab_unresponsive", s.cfg.key);
      chrome.alarms.create(ALARM, { delayInMinutes: rand(s.pauseMinMin, s.pauseMaxMin) });
      return;
    }
    await bgLogCoded("info", "runSession", "sched.session_started_by_scheduler", s.cfg.key, undefined, {
      sessionsToday: s.sessionsToday,
    });
  } catch (e) {
    await bgLogError("runSession", (e as Error)?.message || String(e), s.cfg.key);
    chrome.alarms.create(ALARM, { delayInMinutes: rand(s.pauseMinMin, s.pauseMaxMin) });
  }
}

export async function onSessionDone(reason: EndReason, count: number): Promise<void> {
  const s = await getSchedulerState();
  if (!s || !s.active) return;
  s.lastReason = reason;
  await setSchedulerState(s);

  if (TERMINAL_REASONS.includes(reason)) {
    s.active = false;
    await setSchedulerState(s);
    await chrome.alarms.clear(ALARM);
    await sendToTab(s.tabId, { type: "EXPORT" });

    const codeByReason: Record<string, string> = {
      cutoff: "sched.reached_cutoff",
      blocked: "sched.blocked",
      empty_streak: "sched.empty_streak",
      error_streak: "sched.error_streak",
    };
    const reasonCode = codeByReason[reason];
    const reasonParams = reason === "cutoff" ? { count } : undefined;
    const reasonText = reasonCode ? t(reasonCode, "en", reasonParams) : t("sched.notify_done", "en");
    try {
      chrome.notifications.create({
        type: "basic",
        iconUrl: "icon/128.png",
        title: t("sched.notify_title", "en"),
        message: reasonText,
      });
    } catch {
      /* notifications optional */
    }
    if (reasonCode) {
      await bgLogCoded(
        reason === "cutoff" ? "info" : "error",
        reason === "blocked" ? "onSessionDone.blocked" : "onSessionDone",
        reasonCode,
        s.cfg.key,
        reasonParams,
      );
    } else {
      await bgLogError("onSessionDone", reason, s.cfg.key);
    }
    return;
  }

  const delay = rand(s.pauseMinMin, s.pauseMaxMin);
  chrome.alarms.create(ALARM, { delayInMinutes: delay });
}
