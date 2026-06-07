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

async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

const $ = (id: string) => document.getElementById(id);

async function tick(): Promise<void> {
  const panel = $("panel");
  const meta = $("meta");
  if (!panel || !meta) return;

  const tab = await activeTab();
  if (!tab || tab.id == null || !/^https?:/.test(tab.url || "")) {
    meta.textContent = t("monitor.noTab", lang);
    panel.textContent = "";
    return;
  }
  const d = (await sendToTab(tab.id, { type: "DEBUG_STATE" })) as unknown as
    | (Record<string, unknown> & { ok?: boolean; running?: boolean })
    | undefined;
  if (!d || !d.ok) {
    meta.innerHTML = `<span class="dot off"></span>${t("monitor.noScript", lang)}`;
    panel.textContent = "";
    return;
  }
  const running = !!d.running;
  meta.innerHTML =
    `<span class="dot ${running ? "on" : "off"}"></span>` +
    (running ? t("debug.collecting", lang) : t("debug.stopped", lang));
  panel.textContent = renderDebugLines(d, lang).join("\n");
}

async function init(): Promise<void> {
  lang = await getLanguagePreference();
  const title = $("title");
  if (title) title.textContent = t("monitor.title", lang);
  void tick();
  setInterval(() => void tick(), 1000);
}

void init();
