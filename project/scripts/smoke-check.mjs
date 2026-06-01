#!/usr/bin/env node
// ============================================================================
// Smoke gate (Move D). Run by Claude Code AFTER a repair, BEFORE telling the
// user "готово". Verifies the repair is actually sound instead of trusting it
// blindly. Exits non-zero on failure so an agent can branch on the result.
//
//   node scripts/smoke-check.mjs                  # build + selector sanity
//   node scripts/smoke-check.mjs repair_pack.json # also re-check selectors vs
//                                                  # the snapshot in the pack
//
// What it checks:
//   1. TypeScript compiles            (npm run compile)
//   2. Production build succeeds       (npm run build, output dir exists)
//   3. Default selectors look sane     (non-empty, valid-ish CSS)
//   4. If a pack is given: the CURRENT config.ts selectors are not the same
//      broken ones the pack reported as finding 0 elements.
// ============================================================================

import { execSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (m) => { console.error("SMOKE FAIL: " + m); process.exit(1); };
const ok = (m) => console.log("  ✓ " + m);

function run(cmd) {
  try { execSync(cmd, { cwd: root, stdio: "pipe" }); return true; }
  catch (e) { console.error(e.stdout?.toString() || "", e.stderr?.toString() || ""); return false; }
}

console.log("Smoke check…");

// 1. types
if (!run("npm run compile")) fail("tsc --noEmit не прошёл — почини типы.");
ok("типы компилируются");

// 2. build
if (!run("npm run build")) fail("npm run build упал.");
if (!existsSync(join(root, ".output/chrome-mv3/manifest.json"))) fail("сборка не дала manifest.json");
ok("прод-сборка собирается");

// 3. selectors present in config
const cfgPath = join(root, "src/lib/config.ts");
const cfg = readFileSync(cfgPath, "utf-8");
function readSelector(src, name) {
  // config.ts uses single OR double quotes; values may contain the other kind.
  const m = src.match(new RegExp(name + "\\s*:\\s*(['\"])([\\s\\S]*?)\\1"));
  return m ? m[2] : null;
}

for (const name of ["postSelector", "authorSelector", "textSelector"]) {
  const v = readSelector(cfg, name);
  if (v === null) fail(`в config.ts не найден ${name}`);
  if (!v.trim()) fail(`${name} в config.ts пустой`);
  ok(`${name} задан: "${v}"`);
}

// 4. pack cross-check — did we actually CHANGE the broken selectors?
const packArg = process.argv[2];
if (packArg && existsSync(packArg)) {
  const pack = JSON.parse(readFileSync(packArg, "utf-8"));
  const counts = pack?.domSnapshot?.selectorCounts || {};
  const oldSel = pack?.profile?.selectors || {};
  let stillBroken = [];
  for (const [name, n] of Object.entries(counts)) {
    if ((n === 0 || n === -1) && oldSel[name]) {
      const cur = readSelector(cfg, name);
      if (cur && cur === oldSel[name]) stillBroken.push(name);
    }
  }
  if (stillBroken.length) {
    fail(`селекторы всё ещё не изменены, хотя находили 0: ${stillBroken.join(", ")}. ` +
         `Обнови их по структуре из пакета.`);
  }
  ok("все сломанные селекторы из пакета были изменены");
}

console.log("\nSMOKE OK — можно говорить пользователю «готово».");
