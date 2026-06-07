/**
 * Exhaustive popup-element sweep (AB#286).
 *
 * The other e2e specs prove specific behavior paths (inject, heal, repair-resume,
 * live habr selectors). None of them prove that EVERY interactive control the
 * popup ships actually exists and that the popup's own navigation + form wiring
 * works. This spec is the "test all elements" pass:
 *
 *   1. Presence — every documented control id from popup/index.html exists in the
 *      live popup DOM (fails loudly if the HTML drifts and a control is dropped).
 *   2. Navigation — each of the 7 tabs activates its section; admin sub-tabs switch.
 *   3. Form wiring — choosing a humanity preset populates the settings inputs from
 *      HUMANITY_PRESETS (proves a control drives the form, not just renders).
 *   4. Live panel — the Debug tab starts polling and rewrites #debugBody.
 *   5. A screenshot of every tab lands in tests/e2e/screenshots/sweep-popup-*.png.
 *
 * Launch mode: HEADFUL — the MV3 service worker does not register under
 * --headless=new in this Chromium build (same constraint as heal-path.spec.ts),
 * and SW access is needed to seed profiles so the popup is fully populated.
 *
 * One-time setup:
 *   npx playwright install chromium
 * Run (build first so .output/chrome-mv3 exists):
 *   npm run build
 *   npm run test:e2e
 */
import { test, expect, chromium, type BrowserContext, type Page, type Worker } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT_PATH = path.resolve(here, "../../.output/chrome-mv3");
const SHOTS = path.resolve(here, "screenshots");

const TABS = ["profile", "settings", "test", "collect", "log", "debug", "admin"] as const;

// Every interactive control the popup ships, grouped by the tab that owns it.
// Day checkboxes use data-day (no id) and are counted separately.
const INVENTORY: Record<string, string[]> = {
  profilebar: ["profile", "newProfile", "pin"],
  profile: [
    "label", "urlMatch", "save",
    "schedEnabled", "schedMode", "schedEveryHours", "schedHour", "schedMinute",
    "schedSave", "schedStatus",
  ],
  settings: [
    "humanity", "riskWarn",
    "minStep", "maxStep", "readPauseEvery", "scrollBackChance", "readPauseMin", "readPauseMax",
    "saveEvery", "sessionLimitMin", "staleLimit", "maxEmptyStreak", "maxErrorStreak", "cutoff",
    "postSelector", "authorSelector", "textSelector", "permalinkSelector", "timeSelector",
    "expandTexts", "moreCommentsTexts", "moreRepliesTexts", "blockedTexts",
    "reapplyPreset", "saveSettings",
  ],
  test: ["enableSite", "test", "fieldMap", "fields"],
  collect: [
    "pauseMinMin", "pauseMaxMin", "maxSessionsPerDay",
    "autoStart", "autoStop", "start", "stop", "refresh", "export", "clear",
  ],
  log: [
    "repairMsg", "repairFiles", "repairAttach", "repairSend", "repairAttached", "repairStatus",
    "getLog", "clearLog", "repairPack",
  ],
  debug: ["debugBody"],
  admin: ["adminSummary", "bufferSearch", "bufferSearchResult", "adminList", "systemPanel"],
  global: ["status", "onboard"],
};

function seedProfile(key: string, urlMatch: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key, label: key, urlMatch, homeUrl: "",
    humanity: "careful",
    minStep: 8000, maxStep: 15000, readPauseEvery: 6, readPauseMin: 30000, readPauseMax: 90000,
    scrollBackChance: 0.2, sessionLimitMin: 20, saveEvery: 15, staleLimit: 4,
    maxEmptyStreak: 15, maxErrorStreak: 8,
    postSelector: '[role="article"]', authorSelector: "h3 a, h2 a, strong a",
    textSelector: 'div[dir="auto"]', permalinkSelector: 'a[href*="/posts/"], a[href*="/permalink/"]',
    timeSelector: 'a[aria-label], abbr[aria-label], [data-tooltip-content]',
    expandTexts: ["see more"], moreCommentsTexts: ["comment"], moreRepliesTexts: ["repl"],
    blockedTexts: ["captcha", "security check", "проверка безопасности"],
    fields: {},
    schedule: { enabled: false, mode: "interval", everyHours: 4, dailyHour: 9, dailyMinute: 0, days: [] },
    ...over,
  };
}

let context: BrowserContext;
let serviceWorker: Worker;
let extensionId = "";
let page: Page;

async function resolveServiceWorker(ctx: BrowserContext): Promise<Worker> {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 20_000 });
  return sw;
}

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext("", {
    headless: false,
    args: [`--disable-extensions-except=${EXT_PATH}`, `--load-extension=${EXT_PATH}`],
  });
  serviceWorker = await resolveServiceWorker(context);
  extensionId = serviceWorker.url().split("/")[2];
  expect(extensionId).toMatch(/^[a-p]{32}$/);

  await serviceWorker.evaluate(async (seed) => {
    await chrome.storage.local.set(seed);
  }, {
    profiles: {
      habrMain: seedProfile("habrMain", "habr.com"),
      fbGroup: seedProfile("fbGroup", "facebook.com"),
    },
    activeProfile: "habrMain",
  });

  page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "domcontentloaded" });
  await page
    .waitForFunction(() => {
      const sel = document.getElementById("profile") as HTMLSelectElement | null;
      return !!sel && sel.options.length >= 2;
    }, null, { timeout: 15_000 })
    .catch(() => {});
});

test.afterAll(async () => {
  await context?.close();
});

test("every documented popup control is present in the DOM", async () => {
  const missing: string[] = [];
  const rows: string[] = ["\n[popup-sweep] ELEMENT INVENTORY"];
  for (const [group, ids] of Object.entries(INVENTORY)) {
    rows.push(`  [${group}]`);
    for (const id of ids) {
      const handle = await page.$(`#${id}`);
      const tag = handle ? await handle.evaluate((el) => el.tagName.toLowerCase()) : "—";
      rows.push(`    ${handle ? "ok " : "MISS"}  #${id.padEnd(18)} <${tag}>`);
      if (!handle) missing.push(id);
    }
  }
  // data-day checkboxes (schedule day picker) — counted, not id'd.
  const dayCount = await page.locator('#schedDays input[type="checkbox"][data-day]').count();
  rows.push(`  [schedule-days] ${dayCount} day checkboxes`);
  console.log(rows.join("\n"));

  expect(missing, `missing controls: ${missing.join(", ")}`).toEqual([]);
  expect(dayCount, "schedule must expose 7 day checkboxes").toBe(7);
});

test("all 7 tabs activate their section and screenshot each", async () => {
  for (const tab of TABS) {
    await page.click(`.tab[data-tab="${tab}"]`);
    const activeTab = await page.evaluate(() => document.querySelector(".tab.active")?.getAttribute("data-tab"));
    const activeSection = await page.evaluate(
      () => document.querySelector(".tab-section.active")?.getAttribute("data-section"),
    );
    expect(activeTab, `tab button ${tab} must become active`).toBe(tab);
    expect(activeSection, `section ${tab} must become visible`).toBe(tab);
    await page.screenshot({ path: path.join(SHOTS, `sweep-popup-${tab}.png`) });
  }
});

test("admin sub-tabs switch between profiles and system", async () => {
  await page.click('.tab[data-tab="admin"]');
  await page.click('.subtab[data-subtab="system"]');
  expect(
    await page.evaluate(() => document.querySelector(".subsection.active")?.getAttribute("data-subsection")),
  ).toBe("system");
  await page.click('.subtab[data-subtab="profiles"]');
  expect(
    await page.evaluate(() => document.querySelector(".subsection.active")?.getAttribute("data-subsection")),
  ).toBe("profiles");
  // the seeded profiles must render in the admin list
  const listText = await page.locator("#adminList").innerText();
  expect(listText.length, "admin list must render the seeded profiles").toBeGreaterThan(0);
});

test("humanity preset control drives the settings form (paranoid -> slow delays)", async () => {
  await page.click('.tab[data-tab="settings"]');
  await page.selectOption("#humanity", "paranoid");
  expect(await page.inputValue("#minStep"), "paranoid minStep").toBe("15000");
  expect(await page.inputValue("#maxStep"), "paranoid maxStep").toBe("30000");

  await page.selectOption("#humanity", "fast");
  expect(await page.inputValue("#minStep"), "fast minStep").toBe("3000");
  expect(await page.inputValue("#maxStep"), "fast maxStep").toBe("7000");
});

test("Debug tab starts polling and rewrites the live-state panel against the active tab", async () => {
  // pollDebug() targets the ACTIVE browser tab and injects the content script
  // there. In isolation the active tab is the extension page itself (not
  // scriptable), so give the poll a real, scriptable target: a facebook stub
  // (facebook.com is statically matched in the manifest). Bring it to front so
  // chrome.tabs.query({active}) returns it, then the popup's 1s poll renders
  // its DEBUG_STATE.
  const target = await context.newPage();
  await target.route("https://www.facebook.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>stub</title><body></body>" }),
  );
  await target.goto("https://www.facebook.com/", { waitUntil: "domcontentloaded" });

  await page.bringToFront();
  await page.click('.tab[data-tab="debug"]');
  const placeholder = (await page.locator("#debugBody").innerText()).trim();

  // Make the scriptable stub the active tab so the next poll tick can reach it.
  await target.bringToFront();

  await page.waitForFunction(
    (initial: string) => {
      const t = (document.getElementById("debugBody")?.textContent || "").trim();
      return t.length > 0 && t !== initial;
    },
    placeholder,
    { timeout: 8_000 },
  );
  const after = (await page.locator("#debugBody").innerText()).trim();
  expect(after, "debug panel must rewrite from its placeholder once polling reaches a tab").not.toBe(placeholder);
  await target.close();
  await page.bringToFront();
});

test("PROGRESS messages drive the toolbar badge (live count, then clear) (AB#289)", async () => {
  await page.bringToFront();
  await page.evaluate(() => chrome.runtime.sendMessage({ type: "PROGRESS", count: 7, running: true }));
  await page.waitForTimeout(300);
  let txt = await serviceWorker.evaluate(() => chrome.action.getBadgeText({}));
  expect(txt, "running PROGRESS shows the live count on the badge").toBe("7");

  await page.evaluate(() => chrome.runtime.sendMessage({ type: "PROGRESS", count: 0, running: false }));
  await page.waitForTimeout(300);
  txt = await serviceWorker.evaluate(() => chrome.action.getBadgeText({}));
  expect(txt, "done with zero collected clears the badge").toBe("");
});
