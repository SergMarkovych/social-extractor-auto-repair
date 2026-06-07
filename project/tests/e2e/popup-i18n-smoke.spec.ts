/**
 * Popup i18n + console smoke (AB#348).
 *
 * Complements popup-sweep (which checks control PRESENCE) by validating that the
 * shipped popup actually RENDERS correctly:
 *   1. No JS console errors / pageerrors during init + tab navigation.
 *   2. No leaked i18n keys — after applyStaticI18n runs, no element's text equals
 *      its own data-i18n key (which is exactly what happens when a MESSAGES.en
 *      entry is missing; the English-only refactor + new monitor/suggest keys are
 *      the kind of change that can introduce this).
 *   3. No Cyrillic in the rendered UI (the extension is English-only — AB#339/345).
 *   4. The new feature controls render English (suggest, monitor).
 *   5. The side-panel page loads with no error.
 *
 * Launch mode: HEADFUL (the MV3 service worker doesn't register under
 * --headless=new in this Chromium build — same constraint as the other specs).
 */
import { test, expect, chromium, type BrowserContext, type Page, type Worker } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT_PATH = path.resolve(here, "../../.output/chrome-mv3");
const SHOTS = path.resolve(here, "screenshots");
const TABS = ["profile", "settings", "test", "collect", "log", "debug", "admin"] as const;

let context: BrowserContext;
let serviceWorker: Worker;
let extensionId = "";
const consoleErrors: string[] = [];

function watchErrors(page: Page, label: string): void {
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(`[${label}] console.error: ${m.text()}`);
  });
  page.on("pageerror", (e) => consoleErrors.push(`[${label}] pageerror: ${e.message}`));
}

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext("", {
    headless: false,
    args: [`--disable-extensions-except=${EXT_PATH}`, `--load-extension=${EXT_PATH}`],
  });
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 20_000 });
  serviceWorker = sw;
  extensionId = serviceWorker.url().split("/")[2];
  expect(extensionId).toMatch(/^[a-p]{32}$/);
});

test.afterAll(async () => {
  await context?.close();
});

test("popup renders English across all tabs: no leaked keys, no Cyrillic, no console errors", async () => {
  const popup = await context.newPage();
  watchErrors(popup, "popup");
  await popup.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "domcontentloaded" });
  // Let applyStaticI18n run.
  await popup.waitForFunction(() => {
    const el = document.querySelector('[data-tab="profile"]');
    return !!el && (el.textContent || "").trim().length > 0;
  }, null, { timeout: 8_000 });

  const leakedKeys: string[] = [];
  const cyrillicHits: string[] = [];

  for (const tab of TABS) {
    await popup.click(`.tab[data-tab="${tab}"]`);
    await popup.waitForTimeout(150);

    // (a) No element's text equals its own data-i18n key (= a missing en string).
    const leaks = await popup.evaluate(() => {
      const out: string[] = [];
      for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-i18n]"))) {
        const key = el.getAttribute("data-i18n") || "";
        const txt = (el.textContent || "").trim();
        if (key && txt === key) out.push(key);
      }
      return out;
    });
    for (const k of leaks) if (!leakedKeys.includes(k)) leakedKeys.push(`${tab}:${k}`);

    // (b) No Cyrillic in the visible section text.
    const sectionText = await popup
      .locator(`.tab-section[data-section="${tab}"]`)
      .innerText()
      .catch(() => "");
    const cyr = sectionText.match(/[Ѐ-ӿ]/g);
    if (cyr) cyrillicHits.push(`${tab}: ${cyr.length} cyrillic`);

    await popup.screenshot({ path: path.join(SHOTS, `i18n-smoke-${tab}.png`) });
  }

  // (c) New-feature controls render English (not the raw key, not empty).
  await popup.click('.tab[data-tab="test"]');
  const suggestText = (await popup.locator("#suggest").textContent())?.trim() ?? "";
  await popup.click('.tab[data-tab="debug"]');
  const monitorText = (await popup.locator("#openMonitor").textContent())?.trim() ?? "";

  await popup.close();

  console.log(
    `[i18n-smoke] leakedKeys=${leakedKeys.length} cyrillic=${cyrillicHits.length} ` +
      `consoleErrors=${consoleErrors.length} suggest="${suggestText}" monitor="${monitorText}"`,
  );

  expect(leakedKeys, `untranslated i18n keys leaked into the UI: ${leakedKeys.join(", ")}`).toEqual([]);
  expect(cyrillicHits, `Cyrillic found in the English-only UI: ${cyrillicHits.join("; ")}`).toEqual([]);
  expect(suggestText, "#suggest must render an English label").toMatch(/suggest/i);
  expect(monitorText, "#openMonitor must render an English label").toMatch(/monitor/i);
  expect(consoleErrors, `console errors during popup use: ${consoleErrors.join(" | ")}`).toEqual([]);
});

test("side-panel page loads with no console error", async () => {
  const before = consoleErrors.length;
  const panel = await context.newPage();
  watchErrors(panel, "sidepanel");
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`, { waitUntil: "domcontentloaded" });
  await panel.waitForFunction(
    () => (document.getElementById("meta")?.textContent || "").length > 0,
    null,
    { timeout: 6_000 },
  );
  await panel.waitForTimeout(300);
  await panel.close();
  const newErrors = consoleErrors.slice(before);
  expect(newErrors, `side-panel console errors: ${newErrors.join(" | ")}`).toEqual([]);
});
