/**
 * Repair status-UI resume + transient-status hygiene (AB#282 + repair freeze).
 *
 * Two regressions are pinned here, both reachable without the local repair-agent
 * (no localhost:7345 in CI), following the storage-seeding pattern of
 * heal-path.spec.ts:
 *
 *  Bug A (freeze): a stored active_repair_job must be RESUMED on popup init —
 *  init switches to the Log tab and immediately re-checks /status (no 2s wait).
 *  With no agent reachable, that immediate fetch fails and the popup renders the
 *  "agent not responding" message into #repairStatus. The point under test is
 *  that the resume PATH ran at all (proving resumeRepairPoll / the on-demand
 *  re-check is wired and fires on init), not the verdict text itself — surfacing
 *  a real verdict needs a live agent and is out of e2e scope.
 *
 *  Bug B (AB#282): switching popup tabs must reset the transient #status line,
 *  but must NOT clear the persistent #repairStatus verdict (intentionally sticky
 *  per AB#269).
 *
 * Launch mode: HEADFUL — the MV3 service worker does not register under
 * --headless=new in this Chromium build (same constraint as heal-path.spec.ts),
 * and SW access is needed to seed storage.
 *
 * One-time setup:
 *   npx playwright install chromium
 * Run (build first so .output/chrome-mv3 exists):
 *   npm run build
 *   npm run test:e2e
 */
import { test, expect, chromium, type BrowserContext, type Worker } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT_PATH = path.resolve(here, "../../.output/chrome-mv3");

let context: BrowserContext;
let serviceWorker: Worker;
let extensionId = "";

// log.ready in both shipped locales — the static #repairStatus baseline before
// any resume re-check rewrites it. The resume path is "fired" once the live
// status text differs from this in either locale (working step, verdict, or
// agent-no-response — all are valid proof the immediate re-check ran). This
// stays agnostic to whether a local repair-agent happens to be listening.
const REPAIR_BASELINE = ["Ready for a task.", "Готов принять задачу."];

function isResumedText(txt: string): boolean {
  const t = txt.trim();
  return t.length > 0 && !REPAIR_BASELINE.includes(t);
}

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
});

test.afterAll(async () => {
  await context?.close();
});

test("init resumes a stored repair job onto the Log tab and re-checks status immediately", async () => {
  await serviceWorker.evaluate(async () => {
    await chrome.storage.local.set({ active_repair_job: "job-resume-test" });
  });

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "domcontentloaded" });

  // init() switches to the Log tab when a stored job exists.
  await page.waitForFunction(
    () => document.querySelector(".tab.active")?.getAttribute("data-tab") === "log",
    null,
    { timeout: 15_000 },
  );

  // The immediate /status re-check runs on resume (no 2s wait) and rewrites
  // #repairStatus away from its log.ready baseline — proving the resume path
  // fired. Works whether or not a local repair-agent is listening.
  await page.waitForFunction(
    (baseline: string[]) => {
      const t = (document.getElementById("repairStatus")?.textContent || "").trim();
      return t.length > 0 && !baseline.includes(t);
    },
    REPAIR_BASELINE,
    { timeout: 10_000 },
  );

  await page.close();
});

test("switching tabs resets transient #status but keeps the persistent #repairStatus", async () => {
  await serviceWorker.evaluate(async () => {
    await chrome.storage.local.set({ active_repair_job: "job-tabswitch-test" });
  });

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "domcontentloaded" });

  await page.waitForFunction(
    () => document.querySelector(".tab.active")?.getAttribute("data-tab") === "log",
    null,
    { timeout: 15_000 },
  );
  // Let the resume's immediate status re-check settle into #repairStatus.
  await page.waitForFunction(
    (baseline: string[]) => {
      const t = (document.getElementById("repairStatus")?.textContent || "").trim();
      return t.length > 0 && !baseline.includes(t);
    },
    REPAIR_BASELINE,
    { timeout: 10_000 },
  );

  // Plant a stale transient message, as if some action left it on #status.
  await page.evaluate(() => {
    const s = document.getElementById("status");
    if (s) s.textContent = "STALE-TRANSIENT-MESSAGE";
  });
  // Switch to another tab and back.
  await page.click('.tab[data-tab="test"]');
  await page.click('.tab[data-tab="log"]');
  await page.waitForTimeout(200);

  const statusAfter = await page.evaluate(
    () => (document.getElementById("status")?.textContent || "").trim(),
  );
  const repairAfter = await page.evaluate(
    () => document.getElementById("repairStatus")?.textContent || "",
  );

  // Bug B: transient #status was reset, no longer the stale message.
  expect(statusAfter).not.toBe("STALE-TRANSIENT-MESSAGE");
  // Bug A / AB#269: persistent #repairStatus survives the tab switch.
  expect(isResumedText(repairAfter)).toBe(true);

  await page.close();
});
