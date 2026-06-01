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

export const ALARM = "fb_next_session";

async function bgLog(
  level: "error" | "warn" | "info",
  where: string,
  message: string,
  profKey: string | undefined,
  extra?: Record<string, unknown>,
): Promise<void> {
  try {
    await appendLog(profKey || "default", {
      t: new Date().toISOString(),
      level,
      where: "bg:" + where,
      msg: String(message || "").slice(0, 500),
      ...(extra || {}),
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
      await bgLog("warn", "runSession", "Вкладка не отвечает, перенос сессии", s.cfg.key);
      chrome.alarms.create(ALARM, { delayInMinutes: rand(s.pauseMinMin, s.pauseMaxMin) });
      return;
    }
    await bgLog("info", "runSession", "Сессия запущена планировщиком", s.cfg.key, {
      sessionsToday: s.sessionsToday,
    });
  } catch (e) {
    await bgLog("error", "runSession", (e as Error)?.message || String(e), s.cfg.key);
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

    const msgByReason: Record<string, string> = {
      cutoff: `Дошли до даты отсечки. Постов: ${count}`,
      blocked: "Остановлено: похоже на капчу/чекпоинт.",
      empty_streak: "Остановлено: пустые посты — селекторы сломаны.",
      error_streak: "Остановлено: серия ошибок подряд.",
    };
    try {
      chrome.notifications.create({
        type: "basic",
        iconUrl: "icon/128.png",
        title: "Авто-сбор остановлен",
        message: msgByReason[reason] || "Сбор завершён.",
      });
    } catch {
      /* notifications optional */
    }
    await bgLog(reason === "cutoff" ? "info" : "error", "onSessionDone", msgByReason[reason] || reason, s.cfg.key);
    return;
  }

  const delay = rand(s.pauseMinMin, s.pauseMaxMin);
  chrome.alarms.create(ALARM, { delayInMinutes: delay });
}
