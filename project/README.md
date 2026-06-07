# Generic Social Extractor — v1.0 (refactored)

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![WXT](https://img.shields.io/badge/built%20with-WXT-67D55E)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)

A local Chrome extension (Manifest V3) + a Python analyzer for **personal**
collection and analysis of posts/comments from social network feeds. Priority #1 — don't
get the account blocked. The full product specification — `docs/SPEC.md`.

> ⚠️ Automated collection violates the ToS of most platforms. For
> personal analysis only, with safe settings, under supervision.

This is a reworked version of prototype 0.4: the same product and behavior, but
brought up to industry standards (TypeScript, WXT, a typed message
bus, typed storage with migrations, layer separation,
least-privilege permissions). The exported data formats are preserved 1:1, so
that `analyzer.py` works without changes.

## Stack

- **WXT** — generates the MV3 manifest, HMR, cross-browser build from a single codebase.
- **TypeScript (strict)** — type safety for cross-context messages.
- **Vanilla TS in the popup** — the UI is tabs with simple controls; React isn't needed,
  a minimal bundle and fast startup matter more.

## Structure

```
src/
  lib/                 # shared, context-independent code
    types.ts           # domain types (Profile, PostRecord, Log, …)
    messaging.ts       # TYPED message bus (discriminated union) + validation
    storage.ts         # typed chrome.storage repository + schemaVersion + migrate()
    config.ts          # defaults, "humanness" presets, profile factory (as data)
    util.ts            # pure helpers + storage logger
    popup-data.ts      # hint texts and per-platform risk notes (as data)
    system.ts          # collection of system metrics for the admin System tab
  features/
    collector/
      parser.ts        # pure DOM reading (field extraction)
      test-runner.ts   # test mode + field map (read-only, zero actions)
      engine.ts        # Collector: session state, scroll/expand/collect loop
    scheduler/
      scheduler.ts     # auto-resume of sessions (chrome.alarms), stateless
  entrypoints/
    background.ts      # service worker: migrations, routing messages to the scheduler
    content.ts         # thin adapter: validates messages → Collector/test-runner
    popup/             # UI (index.html + main.ts)
  public/
    _locales/en/       # i18n scaffold (English-only)
    icon/              # icons 16/32/48/128 (PNG, ready)
analyzer/analyzer.py   # offline analyzer (+ --pack mode: diagnosis of a repair pack)
scripts/
  repair-agent.mjs     # local agent: bridge extension↔Claude Code (localhost:7345)
  smoke-check.mjs      # gate: compile + build + selector check before "done"
CLAUDE.md              # instructions for Claude Code (how to fix/add features)
install-agent.ps1      # auto-start the agent on Windows login (set up once)
incoming/              # the agent drops tasks (job.json) and verdicts here
design/                # source SVGs of the icons (for edits; not included in the build)
docs/SPEC.md           # product specification
```

Rule: business logic lives in `lib/` and `features/`, never in the DOM/UI layer.

## Build

```bash
npm install          # installs WXT + TS, runs wxt prepare
npm run compile      # tsc --noEmit (type checking)
npm run build        # prod build → .output/chrome-mv3/
npm run dev          # dev mode with HMR
npm run zip          # zip for the Web Store
```

Loading the unpacked extension: `chrome://extensions` → "Developer mode" →
"Load unpacked" → select `.output/chrome-mv3/`.

## Auto-start schedule (per profile)

On the **Profile** tab, every profile has an "Auto-start schedule" block.
By default it's **disabled for all**. Once enabled, you can set:
- "every N hours" mode (e.g., news every 4 hours) OR "daily at HH:MM";
- a restriction by days of the week (nothing selected = every day).

On schedule, the extension finds/opens the site tab itself and starts collection.
This is **not** an acceleration — it uses the same human pauses, the daily limit on
sessions, and the auto-stops on block/empty/errors as the manual "Start AUTO";
the schedule merely removes the manual click. Implementation: one `chrome.alarms` per
profile (`background` → `features/scheduler/recurring.ts`); the time of the next
run is shown under the "Save schedule" button.

## Popup tabs

Profile · Settings · Test · Collect · **Repair** · Debug · Admin. The profile selector
at the top is shared across all tabs — it determines the active site. The **Repair** tab
(formerly "Log") — a task field + file attachment + a "Send for repair" button
(see the "Auto-repair via Claude" section); the manual log and pack are in the
"Advanced" sub-section.

The **Admin** tab is split into two sub-tabs:
- **Profiles** — a search box over the active profile's collected posts (author/text,
  with snippets), a list of profiles with statistics (posts in the buffer, test status,
  log) and per-profile actions: make active, **Export** (JSON, straight from storage —
  no open tab needed), **Export CSV** (flat table for spreadsheets), **Stats** (quick
  in-popup summary: posts / unique + top authors / date range / fill rates / comments),
  clear buffer, delete.
- **System** — diagnostics: extension version and data schema version
  (saved / current), storage usage (`getBytesInUse` + a bar),
  data aggregates (profiles, posts, log entries, errors/warnings),
  the auto-mode scheduler's state, and the environment (browser, platform, language,
  network). The "Refresh metrics" button rebuilds the snapshot.

## What changed in the refactor

**Security / permissions (least-privilege):**
- `host_permissions` narrowed from `http://*/*`, `https://*/*` down to Facebook; other
  sites — via `optional_host_permissions` on request, not at install time.
- Removed the unused `downloads` and `scripting` permissions.
- The declared permissions now exactly match the `chrome.*` APIs that are called.
- Eliminated an XSS vector: everything is rendered via `textContent`/DOM, nowhere is there
  `innerHTML` with user data.
- Messages from the content script are validated by sender and type.

**Architecture / maintainability:**
- TypeScript strict instead of untyped JS.
- A single typed message bus (discriminated union) instead of ~20 string
  `msg.type` literals scattered across 4 files.
- A typed repository for `chrome.storage` instead of 19 direct calls.
- `schemaVersion` + `migrate()` from day one (protection against breakage on updates).
- Layer separation: parsing (pure reading) / test / engine / scheduler / UI.
- i18n scaffold (`_locales/`).

**New in the UI:**
- Extension icons (16/32/48/128).
- The Admin tab is split into the **Profiles** and **System** (metrics) sub-tabs.

## Analyzer

```bash
python3 analyzer/analyzer.py extract_*.json --since 2024-01-01 --format csv --out advice.csv --authors authors.json
python3 analyzer/analyzer.py --log extractor_log_*.json      # log parsing
python3 analyzer/analyzer.py --pack repair_pack_*.json        # diagnosis of a repair pack (log + structure)
```

## Auto-repair via Claude (the main innovation)

When FB changes its layout (selectors break) or a new feature is needed, there's no need
to dig into the code by hand. The extension has a **Repair** tab: describe the task in words,
optionally attach files, click **"🚀 Send for repair"** — Claude Code itself will
diagnose, fix, rebuild, and return the status right into the popup.

### How it works
A browser extension can't run programs on the PC (sandbox). That's why
between the extension and Claude Code there's a local agent `scripts/repair-agent.mjs`
(Node.js), listening on `http://localhost:7345`:

```
Extension (button) ──POST /repair──► repair-agent.mjs ──► claude -p (Claude Code)
       ▲                                    │                       │ reads CLAUDE.md,
       │                                    │                       │ fixes, smoke-check gate
       └──────GET /status───────────────────┘ ◄─────── verdict.txt ◄─┘
```
This is plain localhost HTTP — **without** Native Messaging, the registry, or binding to an ID.
`CLAUDE.md` in the project root is the instruction Claude Code follows to fix:
diagnosis via `analyzer.py --pack` → editing selectors in `config.ts` (data)
or code (`parser.ts`/`engine.ts`) → the mandatory `scripts/smoke-check.mjs` gate
→ verdict. Privacy: only the technical structure of the page and the
log go to the agent — without post texts and names.

### Installing auto-repair (one time)
```powershell
# 1. extension dependencies
cd D:\git\<repo>\project
npm install

# 2. the agent to auto-start on Windows login (sets it up and offers to launch right away)
powershell -ExecutionPolicy Bypass -File install-agent.ps1
```
Requires an installed **Claude Code** (the `claude` command in PATH) and **Node.js**.
After installation, reload the extension in `chrome://extensions` so that it
picks up the `http://localhost:7345/*` permission.

### Usage (each time)
1. In the popup → the **Repair** tab.
2. Describe the task: "post text isn't being collected" or "add reshare collection".
   For broken selectors, keep the FB tab open — then an
   anonymized page structure will be attached and the repair will be precise.
3. Optionally **📎 Attach files**.
4. **🚀 Send for repair**. The status line will show progress: "Fixing…" →
   "✅ Done, reload the extension" (or "⚠️ this is a block, didn't touch the code").
5. If selectors/code were changed — reload the extension in `chrome://extensions`
   and refresh the site tab. Run the **Test** tab before real collection.

### Manual mode (without the agent, a fallback path)
The Repair tab → "Advanced" → **"🛠 Save a repair pack"** downloads
`repair_pack_*.json`. Put it in `incoming/` and in PowerShell:
```powershell
cd D:\git\<repo>\project
claude "fix using the pack in incoming/"
```

### Agent diagnostics
```powershell
node scripts\repair-agent.mjs          # run manually, watch the log in the window
curl http://localhost:7345/ping        # check that it responds
```
The "agent not responding" status in the popup = the agent isn't running (check auto-start/Node).


## Icons

Ready in `src/public/icon/` (16/32/48/128 PNG). The concept — feed rows with
a mint "collection node" on a highlighted row; the large sizes are detailed, the small ones
(16/32) — a simplified variant for readability in the toolbar. The source SVGs — in
`design/` (edit them and regenerate the PNGs via cairosvg).

## Next steps (Phase 4–5, not part of this refactor)

- Tests (unit on `lib/`, e2e on collection) — see the testing-hardening phase of the skill.
- Before publishing — a staged rollout to the Web Store (although collecting feeds from FB almost
  certainly won't pass Web Store review; the tool is intended for local
  installation via "Load unpacked").
