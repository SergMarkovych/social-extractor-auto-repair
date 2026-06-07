// ============================================================================
// Side-panel monitor. A PERSISTENT view of the live collection state that does
// not die when the popup closes (the popup's Debug tab only lives while the
// popup is open — Chrome popups close on blur). Polls the active tab's content
// script for DEBUG_STATE and renders the shared debug lines.
// ============================================================================

import { sendToTab } from "../../lib/messaging";
import { renderDebugLines } from "../../lib/debug-view";
import { getLanguagePreference } from "../../lib/storage";
import { t, type Language } from "../../lib/i18n";

let lang: Language = "en";
// The site tab the panel is currently monitoring (null when none is scriptable).
let monitoredTabId: number | null = null;

async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

const $ = (id: string) => document.getElementById(id);

/** Enable/disable the controls: Export needs a content script; Stop needs a run. */
function setControls(hasScript: boolean, running: boolean): void {
  const stop = $("panelStop") as HTMLButtonElement | null;
  const exp = $("panelExport") as HTMLButtonElement | null;
  if (stop) stop.disabled = !(hasScript && running);
  if (exp) exp.disabled = !hasScript;
}

async function tick(): Promise<void> {
  const panel = $("panel");
  const meta = $("meta");
  if (!panel || !meta) return;

  const tab = await activeTab();
  if (!tab || tab.id == null || !/^https?:/.test(tab.url || "")) {
    monitoredTabId = null;
    meta.textContent = t("monitor.noTab", lang);
    panel.textContent = "";
    setControls(false, false);
    return;
  }
  const d = (await sendToTab(tab.id, { type: "DEBUG_STATE" })) as unknown as
    | (Record<string, unknown> & { ok?: boolean; running?: boolean })
    | undefined;
  if (!d || !d.ok) {
    monitoredTabId = null;
    meta.innerHTML = `<span class="dot off"></span>${t("monitor.noScript", lang)}`;
    panel.textContent = "";
    setControls(false, false);
    return;
  }
  monitoredTabId = tab.id;
  const running = !!d.running;
  meta.innerHTML =
    `<span class="dot ${running ? "on" : "off"}"></span>` +
    (running ? t("debug.collecting", lang) : t("debug.stopped", lang));
  panel.textContent = renderDebugLines(d, lang).join("\n");
  setControls(true, running);
}

function flash(key: string): void {
  const s = $("panelStatus");
  if (s) s.textContent = t(key, lang);
}

async function onStop(): Promise<void> {
  if (monitoredTabId == null) return;
  const r = await sendToTab(monitoredTabId, { type: "STOP" });
  flash(r && (r as { ok?: boolean }).ok ? "monitor.stopped" : "monitor.actFailed");
  void tick();
}

async function onExport(): Promise<void> {
  if (monitoredTabId == null) return;
  const r = await sendToTab(monitoredTabId, { type: "EXPORT" });
  flash(r && (r as { ok?: boolean }).ok ? "monitor.exported" : "monitor.actFailed");
}

async function init(): Promise<void> {
  lang = await getLanguagePreference();
  const title = $("title");
  if (title) title.textContent = t("monitor.title", lang);
  const stop = $("panelStop");
  const exp = $("panelExport");
  if (stop) stop.textContent = t("monitor.stop", lang);
  if (exp) exp.textContent = t("monitor.export", lang);
  stop?.addEventListener("click", () => void onStop());
  exp?.addEventListener("click", () => void onExport());
  void tick();
  setInterval(() => void tick(), 1000);
}

void init();
