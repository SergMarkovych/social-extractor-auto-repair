/**
 * End-to-end load test for the auto-inject fix (AB#270).
 *
 * Mirrors the real failure: after an unpacked-extension reload, an already-open
 * tab needs the content script, and every popup action must reach it. This test
 * launches Chromium with the BUILT extension, opens an https page the extension
 * is allowed to script, injects content-scripts/content.js the same way
 * ensureContentScript() does, and PINGs it — proving the inject-then-message
 * path works without a manual reload.
 *
 * Target host: facebook.com is statically matched in the built manifest, so the
 * extension already holds host access (no optional-permission user gesture is
 * available in headless automation). The request is intercepted and fulfilled
 * locally — the real network is never touched.
 *
 * One-time setup (Chromium is not bundled with @playwright/test by default):
 *   npx playwright install chromium
 *
 * Run (build first so .output/chrome-mv3 exists):
 *   npm run build
 *   npm run test:e2e
 *
 * This test is intentionally OUTSIDE the smoke gate (scripts/smoke-check.mjs):
 * the gate must stay runnable without a downloaded browser.
 */
import { test, expect, chromium, type BrowserContext } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT_PATH = path.resolve(here, "../../.output/chrome-mv3");
const TARGET = "https://www.facebook.com/";

let context: BrowserContext;

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext("", {
    headless: false,
    args: [
      "--headless=new",
      `--disable-extensions-except=${EXT_PATH}`,
      `--load-extension=${EXT_PATH}`,
    ],
  });
});

test.afterAll(async () => {
  await context?.close();
});

async function resolveExtensionId(ctx: BrowserContext): Promise<string> {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 20_000 });
  return sw.url().split("/")[2];
}

test("content script injects and answers PING on a fresh tab", async () => {
  const extensionId = await resolveExtensionId(context);
  expect(extensionId).toMatch(/^[a-p]{32}$/);

  const page = await context.newPage();
  await page.route(`${TARGET}**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>stub</title><body></body>" }),
  );
  await page.goto(TARGET, { waitUntil: "domcontentloaded" });

  const sw = context.serviceWorkers()[0];
  const injected = await sw.evaluate(async (url: string) => {
    const tabs = await chrome.tabs.query({ url: url + "*" });
    const tabId = tabs[0]?.id;
    if (tabId == null) return { ok: false, ready: false, reInjectOk: false, reason: "no-tab" };
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content-scripts/content.js"],
    });
    const res = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content-scripts/content.js"],
    });
    const res2 = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    return {
      ok: true,
      ready: (res as { ready?: boolean })?.ready === true,
      reInjectOk: (res2 as { ready?: boolean })?.ready === true,
      reason: "",
    };
  }, TARGET);

  expect(injected.ok, `inject path failed: ${injected.reason}`).toBeTruthy();
  expect(injected.ready).toBeTruthy();
  expect(injected.reInjectOk, "guard should keep the script responsive after re-injection").toBeTruthy();
});
