// ============================================================================
// Service worker entrypoint. Stateless and event-driven: runs migrations on
// install, routes validated messages to the scheduler, re-arms the alarm.
// ============================================================================

import { defineBackground } from "wxt/sandbox";
import { isTrustedMessage, type BackgroundMessage } from "../lib/messaging";
import { migrate, getSchedulerState } from "../lib/storage";
import {
  ALARM,
  startAuto,
  stopAuto,
  runSession,
  onSessionDone,
} from "../features/scheduler/scheduler";
import {
  reconcileSchedules,
  isRecurringAlarm,
  onRecurringAlarm,
} from "../features/scheduler/recurring";
import {
  registerForOrigin,
  injectNow,
  reconcileRegistrations,
} from "../features/sites/site-access";
import { openAndStart } from "../features/sites/open-start";

function setBadge(count: number, running: boolean): void {
  void chrome.action.setBadgeBackgroundColor({ color: running ? "#1a7f37" : "#777777" });
  void chrome.action.setBadgeText({ text: count > 0 ? String(count) : running ? "·" : "" });
}

export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(() => {
    void migrate().then(() => reconcileSchedules()).catch((e) => console.error("migrate/reconcile failed", e));
    void reconcileRegistrations();
  });
  // also migrate + reconcile on cold start (SW wakes without onInstalled)
  void migrate().then(() => reconcileSchedules());
  void reconcileRegistrations();

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!isTrustedMessage(msg, sender)) return false;
    const m = msg as BackgroundMessage;
    (async () => {
      switch (m.type) {
        case "AUTO_START":
          await startAuto({
            tabId: m.tabId,
            cfg: m.cfg,
            cutoff: m.cutoff,
            maxSessionsPerDay: m.maxSessionsPerDay,
            pauseMinMin: m.pauseMinMin,
            pauseMaxMin: m.pauseMaxMin,
          });
          sendResponse({ ok: true });
          break;
        case "AUTO_STOP":
          await stopAuto();
          sendResponse({ ok: true });
          break;
        case "OPEN_AND_START": {
          // Resilient open→test→start in the SW: survives the popup closing.
          const r = await openAndStart({
            key: m.key,
            tabId: m.tabId,
            homeUrl: m.homeUrl,
            cfg: m.cfg,
            cutoff: m.cutoff,
          });
          sendResponse(r);
          break;
        }
        case "AUTO_STATUS":
          sendResponse({ ok: true, state: await getSchedulerState() });
          break;
        case "SESSION_DONE":
          await onSessionDone(m.reason, m.count);
          sendResponse({ ok: true });
          break;
        case "PROGRESS":
          setBadge(m.count, m.running);
          sendResponse({ ok: true });
          break;
        case "RECONCILE_SCHEDULES":
          await reconcileSchedules();
          sendResponse({ ok: true });
          break;
        case "ENABLE_SITE":
          try {
            await registerForOrigin(m.origin);
            await injectNow(m.tabId);
            sendResponse({ ok: true });
          } catch (e) {
            sendResponse({ ok: false, error: String(e) });
          }
          break;
      }
    })();
    return true;
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void runSession();
    else if (isRecurringAlarm(alarm.name)) void onRecurringAlarm(alarm.name);
  });
});
