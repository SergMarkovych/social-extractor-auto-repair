/**
 * Profile-selector "heal" path, proven end-to-end (AB#279).
 *
 * The suspected reason a user's habr profile kept showing the FB [role="article"]
 * selector: nothing proved that opening the popup actually REWRITES a stored
 * profile from the stale FB defaults to the habr preset.
 *
 * healProfileSelectors() (src/lib/config.ts) is PURE storage logic — no page
 * navigation, no host permission. The flow is: build, load the unpacked
 * extension, SEED chrome.storage.local via the service worker, open the real
 * popup.html (which runs loadState() -> heals -> persists), then read the
 * profiles back and assert the heal happened exactly where it should and nowhere
 * else.
 *
 * Launch mode: HEADFUL. The MV3 background service worker does not register
 * under --headless=new in this Chromium build (verified: SW never fires, so the
 * extension id and storage seeding are unreachable) — the same constraint the
 * extension-flow spec hit. The heal logic itself is headless-agnostic; only the
 * SW registration forces headful here. No host permission / navigation needed,
 * so this stays far simpler than the flow spec.
 *
 * The expected habr preset values are pulled from src/lib/config.ts SITE_PRESETS
 * (read at test time) so the assertions stay in sync with the source of truth.
 *
 * One-time setup (Chromium is not bundled with @playwright/test by default):
 *   npx playwright install chromium
 *
 * Run (build first so .output/chrome-mv3 exists):
 *   npm run build
 *   npm run test:e2e
 */
import { test, expect, chromium, type BrowserContext, type Worker } from "@playwright/test";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT_PATH = path.resolve(here, "../../.output/chrome-mv3");
const CONFIG_TS = path.resolve(here, "../../src/lib/config.ts");

// FB DEFAULT_CONFIG selectors — the five values healProfileSelectors() treats as
// "untouched / never customized" and is allowed to rewrite.
const FB = {
  postSelector: '[role="article"]',
  authorSelector: "h3 a, h2 a, strong a",
  textSelector: 'div[dir="auto"]',
  permalinkSelector: 'a[href*="/posts/"], a[href*="/permalink/"]',
  timeSelector: 'a[aria-label], abbr[aria-label], [data-tooltip-content]',
};

interface SeedProfile {
  key: string;
  label: string;
  urlMatch: string;
  postSelector: string;
  authorSelector: string;
  textSelector: string;
  permalinkSelector: string;
  timeSelector: string;
}

function profile(over: Partial<SeedProfile> & Pick<SeedProfile, "key" | "urlMatch">): Record<string, unknown> {
  return {
    key: over.key,
    label: over.label ?? over.key,
    urlMatch: over.urlMatch,
    homeUrl: "",
    humanity: "careful",
    minStep: 8000,
    maxStep: 15000,
    readPauseEvery: 6,
    readPauseMin: 30000,
    readPauseMax: 90000,
    scrollBackChance: 0.2,
    sessionLimitMin: 20,
    saveEvery: 15,
    staleLimit: 4,
    maxEmptyStreak: 15,
    maxErrorStreak: 8,
    postSelector: over.postSelector ?? FB.postSelector,
    authorSelector: over.authorSelector ?? FB.authorSelector,
    textSelector: over.textSelector ?? FB.textSelector,
    permalinkSelector: over.permalinkSelector ?? FB.permalinkSelector,
    timeSelector: over.timeSelector ?? FB.timeSelector,
    expandTexts: ["see more", "ещё"],
    moreCommentsTexts: ["посмотреть ещё", "view more comment"],
    moreRepliesTexts: ["ответ", "repl"],
    blockedTexts: ["captcha", "security check", "проверка безопасности"],
    fields: {},
    schedule: { enabled: false, mode: "interval", everyHours: 4, dailyHour: 9, dailyMinute: 0, days: [] },
  };
}

/**
 * Read the five habr preset selector values straight from config.ts SITE_PRESETS
 * so this test fails loudly if the source-of-truth preset ever changes shape,
 * rather than silently asserting against a stale hardcoded copy.
 */
function habrPresetFromSource(): Record<string, string> {
  const src = readFileSync(CONFIG_TS, "utf8");
  const block = src.slice(src.indexOf('id: "habr"'));
  const grab = (field: string): string => {
    const m = block.match(new RegExp(`${field}:\\s*(".*?"|'.*?')`));
    if (!m) throw new Error(`could not read ${field} from config.ts habr preset`);
    return m[1].slice(1, -1);
  };
  return {
    postSelector: grab("postSelector"),
    authorSelector: grab("authorSelector"),
    textSelector: grab("textSelector"),
    permalinkSelector: grab("permalinkSelector"),
    timeSelector: grab("timeSelector"),
  };
}

let context: BrowserContext;
let serviceWorker: Worker;
let extensionId = "";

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

test("popup heals a stale-FB habr profile to the habr preset, preserving customized + non-preset profiles", async () => {
  const habrPreset = habrPresetFromSource();

  const seed = {
    profiles: {
      habrLegacy: profile({ key: "habrLegacy", urlMatch: "habr.com" }),
      habrCustom: profile({ key: "habrCustom", urlMatch: "habr.com", postSelector: "div.my-custom" }),
      fb: profile({ key: "fb", urlMatch: "facebook.com" }),
    },
    activeProfile: "habrLegacy",
  };

  // SEED storage via the SW, using the real storage keys (profiles / activeProfile).
  await serviceWorker.evaluate(async (s) => {
    await chrome.storage.local.set({ profiles: s.profiles, activeProfile: s.activeProfile });
  }, seed);

  // BEFORE snapshot (proves the seed is genuinely the stale FB shape).
  const before = (await serviceWorker.evaluate(async () => {
    const g = await chrome.storage.local.get("profiles");
    return g.profiles;
  })) as Record<string, SeedProfile>;

  // Open the real popup -> init() -> loadState() heals + persists.
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "domcontentloaded" });
  // Wait for a DOM signal that init finished: the profile <select> is populated.
  await page
    .waitForFunction(() => {
      const sel = document.getElementById("profile") as HTMLSelectElement | null;
      return !!sel && sel.options.length >= 3;
    }, null, { timeout: 15_000 })
    .catch(() => {});
  await page.waitForTimeout(500);

  // AFTER snapshot, read back through the SW.
  const after = (await serviceWorker.evaluate(async () => {
    const g = await chrome.storage.local.get("profiles");
    return g.profiles;
  })) as Record<string, SeedProfile>;

  const sels = (p: SeedProfile) => ({
    postSelector: p.postSelector,
    authorSelector: p.authorSelector,
    textSelector: p.textSelector,
    permalinkSelector: p.permalinkSelector,
    timeSelector: p.timeSelector,
  });

  console.log("\n[heal-path] BEFORE:");
  for (const k of Object.keys(before)) console.log(`  ${k.padEnd(12)} ${JSON.stringify(sels(before[k]))}`);
  console.log("[heal-path] AFTER:");
  for (const k of Object.keys(after)) console.log(`  ${k.padEnd(12)} ${JSON.stringify(sels(after[k]))}`);
  console.log("[heal-path] habr preset (from config.ts):", JSON.stringify(habrPreset), "\n");

  // 1) habrLegacy: stale FB defaults -> HEALED to the habr preset.
  expect(sels(after.habrLegacy), "habrLegacy must heal to the habr preset").toEqual(habrPreset);

  // 2) habrCustom: customized postSelector preserved; heal must NOT clobber it.
  expect(after.habrCustom.postSelector, "habrCustom postSelector must stay customized").toBe("div.my-custom");
  // its other four (FB defaults) must also be left alone, since heal only fires
  // when ALL five equal the FB defaults.
  expect(after.habrCustom.authorSelector).toBe(FB.authorSelector);
  expect(after.habrCustom.textSelector).toBe(FB.textSelector);
  expect(after.habrCustom.permalinkSelector).toBe(FB.permalinkSelector);
  expect(after.habrCustom.timeSelector).toBe(FB.timeSelector);

  // 3) fb: no preset for facebook -> unchanged FB defaults.
  expect(sels(after.fb), "facebook profile must be unchanged (no preset)").toEqual(FB);

  await page.close();
});

test("blockedTexts heals to the preset even when selectors are already correct, but preserves a customized block list (AB#286)", async () => {
  const habrPreset = habrPresetFromSource();
  const habrSels = {
    postSelector: habrPreset.postSelector,
    authorSelector: habrPreset.authorSelector,
    textSelector: habrPreset.textSelector,
    permalinkSelector: habrPreset.permalinkSelector,
    timeSelector: habrPreset.timeSelector,
  };
  const DEFAULT_BLOCKED = ["captcha", "security check", "проверка безопасности"];

  // Two habr profiles whose selectors are ALREADY correct (so the selector gate
  // does NOT fire) — isolating the independent blockedTexts heal:
  //  - habrStaleBlocks: still carries the generic default blockedTexts -> must heal to [].
  //  - habrCustomBlocks: user-customized blockedTexts -> must be left untouched.
  const seed = {
    profiles: {
      habrStaleBlocks: { ...profile({ key: "habrStaleBlocks", urlMatch: "habr.com", ...habrSels }), blockedTexts: DEFAULT_BLOCKED },
      habrCustomBlocks: { ...profile({ key: "habrCustomBlocks", urlMatch: "habr.com", ...habrSels }), blockedTexts: ["my-own-block-token"] },
    },
    activeProfile: "habrStaleBlocks",
  };

  await serviceWorker.evaluate(async (s) => {
    await chrome.storage.local.set({ profiles: s.profiles, activeProfile: s.activeProfile });
  }, seed);

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "domcontentloaded" });
  await page
    .waitForFunction(() => {
      const sel = document.getElementById("profile") as HTMLSelectElement | null;
      return !!sel && sel.options.length >= 2;
    }, null, { timeout: 15_000 })
    .catch(() => {});
  await page.waitForTimeout(500);

  const after = (await serviceWorker.evaluate(async () => {
    const g = await chrome.storage.local.get("profiles");
    return g.profiles;
  })) as Record<string, SeedProfile & { blockedTexts: string[] }>;

  console.log("[heal-path/blockedTexts] habrStaleBlocks.blockedTexts:", JSON.stringify(after.habrStaleBlocks.blockedTexts));
  console.log("[heal-path/blockedTexts] habrCustomBlocks.blockedTexts:", JSON.stringify(after.habrCustomBlocks.blockedTexts));

  // stale default -> healed to the habr preset's empty list (false-block fix).
  expect(after.habrStaleBlocks.blockedTexts, "stale default blockedTexts must heal to []").toEqual([]);
  // selectors were already correct and must stay correct (heal did not clobber).
  expect(after.habrStaleBlocks.postSelector).toBe(habrSels.postSelector);
  // a customized block list must survive untouched.
  expect(after.habrCustomBlocks.blockedTexts, "customized blockedTexts must be preserved").toEqual(["my-own-block-token"]);

  await page.close();
});

test('"Re-apply site preset" button rewrites a wrong-selector habr profile to the preset (AB#289)', async () => {
  const habrPreset = habrPresetFromSource();
  // Wrong, non-FB-default selectors so auto-heal does NOT fire — isolating the button.
  const seed = {
    profiles: {
      habrWrong: profile({ key: "habrWrong", urlMatch: "habr.com", postSelector: "div.wrong-post", permalinkSelector: "a.wrong-link" }),
    },
    activeProfile: "habrWrong",
  };
  await serviceWorker.evaluate(async (s) => {
    await chrome.storage.local.set({ profiles: s.profiles, activeProfile: s.activeProfile });
  }, seed);

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "domcontentloaded" });
  await page
    .waitForFunction(() => {
      const sel = document.getElementById("profile") as HTMLSelectElement | null;
      return !!sel && sel.options.length >= 1;
    }, null, { timeout: 15_000 })
    .catch(() => {});

  await page.click('.tab[data-tab="settings"]');
  await page.click("#reapplyPreset");
  await page.waitForTimeout(400);

  const after = (await serviceWorker.evaluate(async () => {
    const g = await chrome.storage.local.get("profiles");
    return g.profiles;
  })) as Record<string, SeedProfile>;

  console.log("[heal-path/reapply] after postSelector:", after.habrWrong.postSelector, "permalink:", after.habrWrong.permalinkSelector);
  expect(after.habrWrong.postSelector, "postSelector reset to preset").toBe(habrPreset.postSelector);
  expect(after.habrWrong.permalinkSelector, "permalinkSelector reset to preset").toBe(habrPreset.permalinkSelector);
  expect(after.habrWrong.authorSelector, "authorSelector reset to preset").toBe(habrPreset.authorSelector);

  await page.close();
});
