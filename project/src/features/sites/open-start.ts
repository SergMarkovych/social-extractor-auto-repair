// ============================================================================
// Resilient "open → test → start" flow. Runs in the service worker so it
// survives the popup closing — the popup hands off here and may close
// immediately. Navigates the tab, waits for the content script, runs a TEST,
// and only START-s on a passing test. Because the popup may be gone by the time
// a result is known, outcomes surface via a notification (and the profile's
// lastTestOk is persisted so the popup reflects it on reopen).
// ============================================================================

import type { RuntimeConfig, TestReport } from "../../lib/types";
import { sendToTab } from "../../lib/messaging";
import { getProfiles, setProfiles } from "../../lib/storage";
import { t } from "../../lib/i18n";

export interface OpenStartParams {
  key: string;
  tabId: number;
  homeUrl: string;
  cfg: RuntimeConfig;
  cutoff: string | null;
}

function notify(message: string): void {
  try {
    chrome.notifications.create({
      type: "basic",
      iconUrl: "icon/128.png",
      title: t("open.bg.title", "en"),
      message,
    });
  } catch {
    /* notifications optional */
  }
}

async function waitForReady(tabId: number, maxMs = 15000): Promise<boolean> {
  const t0 = Date.now();
  // Small settle so the PING lands on the freshly-navigated page, not the old one.
  await new Promise((r) => setTimeout(r, 600));
  while (Date.now() - t0 < maxMs) {
    const r = await sendToTab(tabId, { type: "PING" });
    if (r && (r as { ready?: boolean }).ready) return true;
    await new Promise((res) => setTimeout(res, 800));
  }
  return false;
}

async function recordTestOk(key: string, ok: boolean): Promise<void> {
  try {
    const profiles = await getProfiles();
    const p = profiles[key];
    if (!p) return;
    if (ok) p.lastTestOk = new Date().toISOString().slice(0, 10);
    else delete p.lastTestOk;
    await setProfiles(profiles);
  } catch {
    /* best-effort */
  }
}

export async function openAndStart(p: OpenStartParams): Promise<{ ok: boolean; reason?: string }> {
  try {
    await chrome.tabs.update(p.tabId, { url: p.homeUrl });
  } catch {
    notify(t("open.bg.navFailed", "en"));
    return { ok: false, reason: "nav" };
  }

  if (!(await waitForReady(p.tabId))) {
    notify(t("open.bg.noPage", "en"));
    return { ok: false, reason: "no-page" };
  }

  const report = (await sendToTab(p.tabId, { type: "TEST", cfg: p.cfg, lang: "en" })) as
    | TestReport
    | undefined;
  const ok = !!report && report.ok !== false;
  await recordTestOk(p.key, ok);
  if (!ok) {
    notify(t("open.bg.testFailed", "en"));
    return { ok: false, reason: "test" };
  }

  await sendToTab(p.tabId, { type: "START", cfg: p.cfg, cutoff: p.cutoff, auto: false });
  notify(t("open.bg.started", "en", { label: p.cfg.label || p.key }));
  return { ok: true };
}
