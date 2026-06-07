/**
 * Storage migration coverage (AB#360).
 *
 * migrate() is the project's self-described "top cause of post-update breakage",
 * yet every other spec starts from fresh storage, so the migration path had zero
 * coverage. This test exercises the REAL migrate() across an extension restart:
 * it uses a FIXED user-data-dir so chrome.storage.local persists between two
 * launches — launch 1 seeds v1-shaped data, launch 2's service-worker cold-start
 * runs migrate() on it. It also seeds a corrupt (null) profile entry to prove the
 * defensive guard keeps a bad entry from crashing the whole migration.
 *
 * Launch mode: HEADFUL (the MV3 service worker doesn't register under
 * --headless=new in this Chromium build).
 */
import { test, expect, chromium, type BrowserContext, type Worker } from "@playwright/test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT_PATH = path.resolve(here, "../../.output/chrome-mv3");

async function resolveSW(ctx: BrowserContext): Promise<Worker> {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 20_000 });
  return sw;
}
function launch(dir: string): Promise<BrowserContext> {
  return chromium.launchPersistentContext(dir, {
    headless: false,
    args: [`--disable-extensions-except=${EXT_PATH}`, `--load-extension=${EXT_PATH}`],
  });
}

test("v1 storage migrates to v2 on cold-start: schedule added, data kept, corrupt entry survives", async () => {
  test.setTimeout(90_000);
  const userDir = path.join(os.tmpdir(), `se-migration-${process.pid}`);
  fs.rmSync(userDir, { recursive: true, force: true });

  // --- Launch 1: seed v1-shaped data (no schedule on the profile) ---
  let ctx = await launch(userDir);
  let sw = await resolveSW(ctx);
  // Wait for the startup migrate() (empty -> v2) to FINISH before seeding, so its
  // async tail can't clobber our v1 seed (that race would be in the test, not the
  // code under test).
  await sw.evaluate(async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const g = await chrome.storage.local.get("schemaVersion");
      if (g["schemaVersion"] === 2) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  });
  await sw.evaluate(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({
      schemaVersion: 1,
      profiles: {
        habr: { key: "habr", label: "habr", urlMatch: "habr.com", postSelector: "article" },
        broken: null, // corrupt entry — must not crash the migration
      },
      activeProfile: "habr",
    });
  });
  const before = await sw.evaluate(async () => {
    const g = await chrome.storage.local.get(null);
    const profiles = g["profiles"] as Record<string, { schedule?: unknown }>;
    return { v: g["schemaVersion"], hasSchedule: !!profiles?.habr?.schedule };
  });
  await ctx.close();

  // --- Launch 2: same dir -> SW cold-start runs migrate() on the v1 data ---
  ctx = await launch(userDir);
  sw = await resolveSW(ctx);
  let after: { v: unknown; schedule?: { enabled?: boolean }; urlMatch?: string; brokenPresent?: boolean } = { v: 0 };
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    after = await sw.evaluate(async () => {
      const g = await chrome.storage.local.get(null);
      const profiles = (g["profiles"] || {}) as Record<string, { schedule?: { enabled?: boolean }; urlMatch?: string }>;
      return {
        v: g["schemaVersion"],
        schedule: profiles.habr?.schedule,
        urlMatch: profiles.habr?.urlMatch,
        brokenPresent: "broken" in profiles,
      };
    });
    if (after.v === 2 && after.schedule) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  await ctx.close();
  fs.rmSync(userDir, { recursive: true, force: true });

  console.log(
    `[migration] before v=${before.v} hasSchedule=${before.hasSchedule} | ` +
      `after v=${after.v} schedule.enabled=${after.schedule?.enabled} urlMatch=${after.urlMatch} brokenKept=${after.brokenPresent}`,
  );

  expect(before.v, "seed must be v1").toBe(1);
  expect(before.hasSchedule, "seed profile must lack a schedule").toBe(false);
  expect(after.v, "schemaVersion must advance to 2").toBe(2);
  expect(after.schedule, "profile must gain a default schedule").toBeTruthy();
  expect(after.schedule?.enabled, "the default schedule is disabled").toBe(false);
  expect(after.urlMatch, "existing profile data must be preserved").toBe("habr.com");
  expect(after.brokenPresent, "the corrupt entry must survive (guard didn't crash the migration)").toBe(true);
});
