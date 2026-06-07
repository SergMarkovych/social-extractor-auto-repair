# Generic Social Extractor — project specification (handoff)

> This document exists so that another chat/developer can continue work on the
> application without losing context. It covers: the goal, the requirements history,
> the architecture, a description of each file, the data formats, and the list of
> open tasks.

> **ℹ️ Update v1.0:** the 0.4 prototype (vanilla JS) was reworked to
> TypeScript + WXT. The product and behavior are the same, the data formats are preserved 1:1.
> Sections 3–4 below describe the original logic and remain essentially correct; the current
> file structure, changes, and the new UI are in **section 9** at the end of the document.
> Where details disagree, section 9 takes priority.
>
> **ℹ️ Update v1.1:** auto-repair via Claude was added (a button in the
> extension → a local agent → Claude Code fixes and rebuilds → status in the
> popup). Full description — **section 10**. Installation and usage — there
> and in `README.md` ("Auto-repair via Claude").
>
> **ℹ️ Update v1.2:** a per-profile auto-run schedule was added (every
> N hours or daily at a set time, disabled by default). Description —
> **section 11**.
>
> **ℹ️ Update v1.3:** a batch of usability + reliability work — **offline export**
> straight from `chrome.storage` with no open tab (AB#331); **selector auto-suggest**
> for new/broken sites, including div-soup sites and a live extraction preview
> (AB#333/334/349); a **persistent side-panel monitor** with Stop + Export controls
> (AB#338/351); the **"Open→test→start" flow moved into the background** so it survives
> the popup closing (AB#353); and the UI + developer surface made **English-only**
> (AB#339/345/350). Engine-safety behaviors (cutoff, empty/error streaks, scheduler
> reschedule + per-day cap) and the live collection pipeline gained deterministic +
> live e2e coverage (AB#284/285).
>
> **ℹ️ Update v1.4:** the in-extension data lifecycle is now complete — the buffer
> can be **exported as CSV** (flat table for spreadsheets, alongside the JSON
> export; AB#371), summarized in place via per-profile **quick stats** (total /
> unique + top authors / date range / fill rates / total comments; AB#372), and
> **searched** by author/text with snippet results on the Admin tab (AB#373). The
> pure helpers (`buildCsv`, `bufferStats`, `searchPosts`, plus the earlier
> scheduler/count/key math) are unit-tested directly. A security review also closed
> a **drive-by RCE** in the repair-agent (origin gating + path-traversal guard;
> AB#356/357) and hardened several parsers; see the repo's git history / ADO.

---

## 1. What this is and why

A local Chrome extension (Manifest V3) + a Python analyzer for **personal**
collection of posts and comments from the feeds of social platforms (initially —
Facebook groups), followed by offline analysis.

**The user's original task:** to collect, from the discussions of a financial FB group,
**what people advised buying** (stock / ETF / bond tickers, in the context of
a TFSA for Canada/US) and **what came of it** (mentions of the outcome). The
analysis itself the user does separately after export — the application should hand over
maximally annotated data.

**Top priority #1: do not get the user's account blocked.**
Priority #2: maximum automation (within the bounds of safety).

### Important caveats (ethical/legal)
- Automated collection violates the ToS of most platforms. The tool is for
  personal one-off/periodic analysis, not for large-scale scraping.
- User data is collected ONLY what is visible in the feed (badges, reactions,
  frequency of appearance). Visiting profiles for "tenure" is deliberately NOT done (a click =
  ban risk). "Account tenure" cannot be collected without risk — this is a deliberate decision.
- Logs do NOT contain post texts or names — only technical facts.

---

## 2. Requirements history (chronology of the user's requests)

1. How to pull, over a period, posts/comments about stock trading from an FB group.
2. Confirmation of the "local Chrome extension + analyzer" combination.
3. Don't click manually — the extension itself expands comments and all nested replies.
4. (Strategic breakdown + idea generator for the solution.)
5. Local saving + data template; the idea of "leaving it for a day to collect."
6. **Priority — don't get blocked.** The "A-braked" mode was chosen: auto-scroll,
   but slow, supervised, with incremental saving.
7. Human-likeness — configurable; all parameters for different sites are editable at runtime.
8. (Confirmation that this already exists; explanation of how to use it.)
9. Maximum automation: auto-resume of sessions (a background scheduler),
   annotation of advice/outcomes against the goal (advice/instrument/tfsa/region/outcome).
10. Test mode: safe validation of operation without collecting.
11. Collecting signals about users (badges/reactions/frequency) — the analyzer itself computes
    possible trust metrics. Visiting a profile for tenure — rejected (risk).
12. Logging errors to a file that can be sent in to update the program.
13. Extend the test: a field map (what's available / what's being collected) + collect checkboxes,
    a snapshot + a "Refresh" button.
14. Warnings about the consequences of weakening the safe mode — per platform.
15. Modularity: settings + data + log separately for each site (namespaced).
16. A tooltip on hover for each setting (purpose + why this default).
17. Debug mode: an expandable panel with live state.
18. A question about the tab structure → rework the popup into real tabs.
19. Stop conditions for prod/test mode (documented) + added an auto-stop on a
    streak of empty extractions / consecutive errors.
20. Onboarding flow: auto-selection of a profile by URL, a new-site wizard, a hint about
    the steps, a soft requirement to test before starting, a lastTestOk flag.
21. Admin tab: a list of profiles, open the site, an "open and start" checkbox,
    expandable statistics, actions (export/clear/delete), deleting a profile.
22. The "Open" button now first runs a test, and only on success → prod collection.
23. (This document + a zip.)

---

## 3. Architecture

```
┌─────────────┐   messages     ┌──────────────┐
│  popup.js   │ ─────────────► │  content.js  │  (on the site's page)
│ (UI/tabs)   │ ◄───────────── │ (collect/test)│
└─────┬───────┘                └──────┬───────┘
      │ AUTO_START/STOP               │ SESSION_DONE
      ▼                               ▼
┌──────────────┐               chrome.storage.local
│ background.js│◄──────────────  (namespaced by profile)
│ (scheduler)  │
└──────────────┘

JSON export ──► analyzer.py (offline annotation/metrics/log parsing)
```

- **popup** — the entire UI: tabs, profiles, settings, test, collection, log, debug, admin.
  Stores profiles in `chrome.storage.local` under the keys `profiles` and `activeProfile`.
- **content.js** — injected into all pages; does scrolling, expansion, parsing,
  testing, the field map; writes the buffer and the log. Gets its config at runtime from the popup.
- **background.js** — a service worker; the scheduler for auto-resuming sessions via
  `chrome.alarms`.
- **analyzer.py** — a separate Python program; reads the exported JSON, annotates advice,
  computes trust metrics per author, and can parse the log file.

### Message exchange (types)
`START, STOP, EXPORT, STATUS, PING, TEST, FIELD_MAP, SET_FIELDS, GET_LOG,
CLEAR_LOG, CLEAR, DEBUG_STATE` (popup→content);
`AUTO_START, AUTO_STOP, AUTO_STATUS, SESSION_DONE` (popup↔background);
content sends `SESSION_DONE` to background at the end of an auto-session.

---

## 4. Data model

### Profile (in chrome.storage.local → profiles[key])
```
{
  key, label, urlMatch, homeUrl,
  humanity, minStep, maxStep, readPauseEvery, readPauseMin, readPauseMax,
  scrollBackChance, saveEvery, sessionLimitMin, staleLimit,
  maxEmptyStreak, maxErrorStreak,
  postSelector, authorSelector, textSelector, permalinkSelector, timeSelector,
  expandTexts[], moreCommentsTexts[], moreRepliesTexts[], blockedTexts[],
  fields: { <fieldName>: true/false },   // collect choices from the field map
  lastTestOk: "YYYY-MM-DD"               // date of a successful test (or absent)
}
```

### Namespaced storage (per-site modularity)
- post buffer: `extract_buffer__<key>`
- log: `extract_log__<key>`
- profiles (shared): `profiles`, active: `activeProfile`
- scheduler state: `scheduler_state`

### Post record (buffer / export `generic-extract/v1`)
```
{
  id, permalink, author, text, timeLabel, ts,
  commentCount, comments: [{ author, text, depth, replyTo, authorProfile?, badges?, reactions? }],
  authorProfile?, badges?[], reactions?, commentCountShown?,
  edited?, outboundLinks?[], hasImage?, shares?,   // optional, per the field selection
  scrapedAt, status
}
```
Optional fields are written only if enabled in `profile.fields` (the field map).

### Log (`extractor-log/v1`)
```
{ _schema, _meta: { profile, url, exportedAt, entries, counts, currentConfigSelectors }, log: [ { t, level, where, msg, ... } ] }
```

---

## 5. Collection behavior (important for further work)

### Conditions for automatically stopping a session (endReason)
- `blocked` — text from blockedTexts or a captcha iframe was found.
- `session_end` — sessionLimitMin was exceeded, OR staleLimit steps without new posts.
- `cutoff` — a post older than the cutoff date was encountered (if set).
- `empty_streak` — maxEmptyStreak (default 15) posts in a row with no text and no author (selectors broken).
- `error_streak` — maxErrorStreak (default 8) processing errors in a row.

In auto mode, terminal reasons (`cutoff/blocked/empty_streak/error_streak`)
stop the ENTIRE series; `session_end` → a 60–120 min pause and the next session.

### Manual stop
The "Stop + download" button; closing/reloading the tab (there is incremental
saving every saveEvery posts).

### Safety ("human-likeness")
The paranoid/careful/fast presets set the delays. careful — default. Random
jitter on delays, "reading" pauses, occasional scrolling up, a session limit, pauses
between sessions, a sessions-per-day limit, an auto-stop on captcha. Warnings about
the consequences of weakening — per platform (risk_notes.template.json).

### Onboarding (when the popup opens)
Auto-selection of a profile by URL (the longest matching urlMatch); a step hint
(no test → Test; no fields → choose; buffer present → continue/restart).
The "Open" button in the admin: navigate to homeUrl → wait → auto-test → on
success prod collection (with a warning if the settings are risky).

---

## 6. analyzer.py — modes

```
# annotation of advice/outcomes + author metrics
python analyzer.py extract_*.json --since 2024-01-01 --format csv --out advice.csv --authors authors.json
# log parsing with auto-diagnosis
python analyzer.py --log extractor_log_*.json
# diagnosis of a repair pack (log + de-identified structure) → REPAIR-JSON for the agent
python analyzer.py --pack repair_pack_*.json
```
Annotates: advice (buy/sell/hold/mention), instrument (stock/etf/bond),
tfsa_mentioned, region (CA/US/both), outcome (up/down/profit/loss). Sorts by
relevance. Profiles which trust metrics are possible on the data, and aggregates
authors (frequency of appearance, average reactions, badges).

Heuristics (the KEYWORDS/BUY/SELL/ETF_HINTS/CA_HINTS dictionaries, etc.) — extensible to
the vocabulary of a specific group. This is signal extraction, NOT financial advice.

---

## 7. Open tasks / ideas for the future

- **outcome does not connect "advice in March" → "the stock rose by December"** — an
  external source of market data is needed; right now it catches the outcome only if it's in the same text.
- ✅ **Export from the admin no longer requires an open tab** (AB#331) — Admin export
  reads the buffer directly from `chrome.storage` and downloads the file from the popup (shared
  `buildExtract` → `generic-extract/v1`). Live export on the "Collect" tab still
  goes through the content script (there it needs the current session's buffer in memory).
- ✅ **The "Open→test→start" flow now runs in the background** (AB#353) — navigate →
  wait-for-content-script → test → start moved into the service worker via
  `OPEN_AND_START`; the popup keeps the risk-confirm then hands off and may close.
  A failed pre-start test surfaces via a notification; the engine starts regardless
  of whether the popup is still open.
- ✅ **Auto-suggestion of selectors** (AB#333/334/349) — a "Suggest selectors" button on
  the "Test" tab scans the page (a read-only heuristic in `features/collector/suggest.ts`):
  it finds the repeating post container — semantic *and* obfuscated div-soup sites
  (AB#334) — and the best author/text/time/permalink selectors by fill-rate, shows a
  live **preview** of what they actually extract from the first post (AB#349), and on
  "Apply" fills in the settings (the user checks them + Test before saving). Closes out
  manual selection via DevTools.
- ✅ **Auto-repair via Claude** — added (see section 10). Closes out the manual
  cycle "caught a breakage → DevTools → edit the profile": a button in the extension →
  a local agent → Claude Code fixes and rebuilds → status in the popup.
- **Native tooltips with a ~1s delay** — could be replaced with custom ones if desired.
- ✅ **Extension icon** — added (16/32/48/128, see section 9).
- ✅ **Side-panel monitor** (AB#338/351) — a persistent `chrome.sidePanel` that polls the
  active tab's live state and survives the popup closing, with **Stop + Export** controls
  so a long collection can be controlled without reopening the popup.
- Hard physical isolation of profiles (right now it's logical, via namespace) — if needed.

---

## 8. Testing/validation

JS files are checked with `node --check`. Python — with `ast.parse`. The logic of the thresholds,
auto-selection, and the test→prod flow was checked via emulation in Node (without a browser).
A full browser test on live FB was not performed — the default selectors are
designed for the current FB markup and will EXPECTEDLY need editing on a redesign (this
is what the test mode, the field map, the log, and the auto-diagnosis are for).

---

## 9. Refactor v1.0 (TypeScript + WXT)

The 0.4 prototype (flat `popup.js`/`content.js`/`background.js` in vanilla JS) was
brought up to industry standards. **The behavior and data formats did not change** —
`analyzer.py` works without edits; the export schemas `generic-extract/v1` and
`extractor-log/v1` are preserved 1:1.

### 9.1 Stack
- **WXT** — generates the MV3 manifest from a single source (`wxt.config.ts`), HMR,
  cross-browser builds. The manifest is no longer hand-edited.
- **TypeScript (strict)** — type safety for cross-context messages.
- **Vanilla TS in the popup** (no React — the UI is tabs with simple controls).

### 9.2 File structure (replaces the "one file each" from section 3)
```
src/
  lib/
    types.ts        domain types (Profile, PostRecord, LogEntry, SchedulerState…)
    messaging.ts    a typed message bus (discriminated union) + validation
    storage.ts      a typed chrome.storage repository + schemaVersion + migrate()
    config.ts       defaults, presets, the profile factory (as data)
    util.ts         pure helpers + the storage logger
    popup-data.ts   hint texts (HELP) and per-platform risk notes (RISK)
    system.ts       collection of system metrics for the System admin tab
  features/
    collector/parser.ts       pure DOM reading (the former get*/parse* from content.js)
    collector/test-runner.ts  test mode + the field map (read-only)
    collector/engine.ts       the Collector class: session state and the collection loop
    scheduler/scheduler.ts    auto-resume (the former background.js), stateless
  entrypoints/
    background.ts   service worker: migrations + routing messages to the scheduler
    content.ts      a thin adapter: validates messages → Collector/test-runner
    popup/          index.html + main.ts (the former popup.js)
  public/_locales/{en,ru}/   the i18n scaffold
  public/icon/               icons 16/32/48/128 (PNG)
design/             the source SVGs of the icons (not included in the build)
```
Rule: business logic — only in `lib/` and `features/`, not in the DOM/UI layer.

### 9.3 Message exchange
The same types as in section 3.5, but now as a single discriminated union in
`lib/messaging.ts` (`ContentMessage | BackgroundMessage`). All calls go through
the typed `send()` / `sendToTab()`; incoming messages are checked by
`isTrustedMessage()` (sender = our extension, type from the union).

### 9.4 Storage and migrations
`lib/storage.ts` — the single point of access to `chrome.storage.local`. The keys are the
same (`profiles`, `activeProfile`, `extract_buffer__<key>`, `extract_log__<key>`,
`scheduler_state`) plus `schemaVersion`. `migrate()` runs on
`onInstalled` and on the SW's cold start; upgrades one version step at a time.

### 9.5 Permission changes (least-privilege)
- `host_permissions` narrowed from `*://*/*` to Facebook; other sites — via
  `optional_host_permissions` on request, not at install.
- The unused `downloads` and `scripting` were removed. What remains: `storage`, `tabs`,
  `alarms`, `notifications` — exactly what the code invokes.
- The XSS vector was eliminated: rendering via `textContent`/DOM, no `innerHTML` with data.

### 9.6 New in the UI
- **Icons** 16/32/48/128 (the "feed rows + collection node" concept). The large sizes are
  detailed, the small ones — a simplified variant for the toolbar. Closes out the old open
  task about the missing `icon.png`.
- **Admin tab → two sub-tabs:**
  - **Profiles** — the previous profile list (statistics + actions).
  - **System** — diagnostics: the extension version and the data schema version
    (saved / current), `chrome.storage` usage (`getBytesInUse` + a bar
    with an 80% threshold), aggregates (profiles, tested, posts, log entries,
    errors/warnings, the largest profile), the scheduler state, and the
    environment (browser/platform/language/network). A "Refresh metrics" button.

### 9.7 Build and verification
`npm install` → `npm run compile` (`tsc --noEmit`, passes) → `npm run build`
(a prod build in `.output/chrome-mv3/`, passes). Loading: `chrome://extensions`
→ "Load unpacked" → the `.output/chrome-mv3/` folder.

---

## 10. Auto-repair via Claude (v1.1)

Closes out the manual cycle of fixing selectors and adding features. The user
works in the extension; when something breaks or needs improvement — they describe
the task in the popup and press a button, after which everything happens by itself, and the status
comes back to the popup.

### 10.1 Why
~90% of the tool's breakages are stale FB CSS selectors (these are *data* in
`config.ts`/the profile, not a code bug). Before: caught a breakage → DevTools → a manual
search for selectors → an edit → a retest. Now: a button → diagnosis → fix →
rebuild → verdict, with no human involvement in the code.

### 10.2 Architecture
A browser extension cannot run programs on the PC (sandbox). The bridge is a
local agent `scripts/repair-agent.mjs` (Node.js) at `http://localhost:7345`:
```
Extension (Repair tab)
   │  POST /repair  { repair-job/v1: message, log, domSnapshot, files }
   ▼
repair-agent.mjs ──spawn──► claude -p  (Claude Code, reads CLAUDE.md)
   │                              │ diagnosis (analyzer.py --pack) → edit of
   │                              │ selectors/code → the smoke-check.mjs gate
   │  GET /status?job=<id>        │ → write the verdict to incoming/verdict_<id>.txt
   ▼ ◄────────────────────────────┘
The extension shows the status: working | done | error
```
Plain localhost HTTP. NOT Native Messaging — no registry, no host manifest,
no binding to the extension ID. `host_permissions` gets a narrow
`http://localhost:7345/*`.

### 10.3 Components
- **UI**: the "Repair" tab (`popup/index.html` + `main.ts`) — a task textarea,
  a file input (base64), a send button, polling `/status` every 2s, a status
  line. The `DOM_SNAPSHOT` message (`messaging.ts`) pulls the de-identified
  page structure from `test-runner.ts::domSnapshot()`.
- **Agent**: `scripts/repair-agent.mjs` — an HTTP server, writes the task to
  `incoming/<jobId>/job.json` + the attached files, launches Claude Code in
  print mode (`claude -p --dangerously-skip-permissions`, prompt via stdin),
  serves the status/verdict.
- **Instructions**: `CLAUDE.md` — how to fix (diagnosis → repair level →
  mandatory gate → verdict to the verdict file).
- **Gate**: `scripts/smoke-check.mjs` — `compile` + `build` + a check that the
  selectors are non-empty + (with a pack) a check that the broken selectors were actually changed.
  Protection against a false "done".
- **Diagnosis**: `analyzer.py --pack` — reads `repair-pack/v1`, prints
  REPAIR-JSON (`cause`: stale_selectors | parser_bug | blocked | clean | unknown).
- **Autostart installation**: `install-agent.ps1` — places a VBS wrapper in the Windows
  Startup folder, launches the agent in the background, checks `/ping`.

### 10.4 Privacy
Only the technical structure (tags/classes/role/aria/
data-*/the shape of links) and the log go to the agent and to Claude — WITHOUT post
texts, names, or real URLs. The same privacy barrier as the log (`util.ts::Logger`).
The scrubbing — in `test-runner.ts::domSnapshot()` (the `scrub`/`skeleton` functions).

### 10.5 New data formats
- `dom-snapshot/v1` — the de-identified page structure (`types.ts::DomSnapshot`).
- `repair-pack/v1` — log + structure + the profile's selectors (manual export via a button).
- `repair-job/v1` — the same + the user's `message` + `files` (sent to the agent).
The collection schema `generic-extract/v1` and the log schema `extractor-log/v1` did NOT change —
`analyzer.py` is compatible.

### 10.6 Installation and usage
Installation (once): `npm install` → `install-agent.ps1`. Requires Node.js and
Claude Code (`claude` in PATH). Reload the extension to grant localhost.
Usage: the Repair tab → describe the task (for selector breakages keep the
FB tab open) → optionally attach files → "Send" → read the status.
The manual path without the agent: "Save pack" → `claude "fix per the pack in incoming/"`.

### 10.7 Boundaries / risks
- The agent must be running (autostart). The status "agent not responding" = not running.
- `--dangerously-skip-permissions` lets Claude act without step-by-step
  confirmations — acceptable for a personal tool under the user's control.
- `cause=parser_bug` (editing TS code) requires a strong model; selector repair
  works on any.
- On `cause=blocked` the code is not touched — this is account protection (priority #1).

---

## 11. Per-profile auto-run schedule (v1.2)

A per-profile recurring run of collection on a schedule. Disabled by default for
all profiles — nothing runs until the user explicitly enables it.

### 11.1 Data model
A `schedule?: ScheduleConfig` field on `Profile` (`types.ts`):
- `enabled` — on/off (default false);
- `mode` — "interval" (every N hours) | "daily" (daily at HH:MM);
- `everyHours` — for interval;
- `dailyHour` / `dailyMinute` — for daily (local time);
- `days[]` — a restriction by day of week (0=Sun…6=Sat; empty = every day);
- `lastRunAt` / `nextRunAt` — internal, set by the scheduler.

The v1→v2 schema migration (`storage.ts`) sets a default (disabled)
schedule on existing profiles.

### 11.2 Mechanics
`features/scheduler/recurring.ts` — separate from `scheduler.ts` (which manages
the pauses WITHIN a single run). One `chrome.alarms` per profile with an enabled
schedule (`fb_recurring__<key>`). `reconcileSchedules()` — the single
source of truth: reads all profiles and brings the alarms into agreement
(creates/clears them), invoked on install, cold start, and on the
`RECONCILE_SCHEDULES` message from the popup after an edit. `computeNextRun()` computes the
next time accounting for the mode and the days of week. On firing
(`onRecurringAlarm`) it finds an open tab for the site or opens `homeUrl` in the
background, waits for the content script to load, and runs `startAuto()` — reusing
the entire safe mechanism (human-like pauses, the daily limit, the stops on
blocked/empty/error). Then it schedules the next run.

### 11.3 UI
The "Auto-run schedule" block on the Profile tab: an enable checkbox (graying out the body
when disabled), a mode selector (interval/daily with field switching), hours/time,
days of week, a "Save schedule" button, a status line with the time of the next
run. Saving writes the profile and sends `RECONCILE_SCHEDULES`.

### 11.4 Safety
The schedule does NOT speed up collection or raise the risk: it merely replaces the manual
"Start" click. All of the profile's timings, limits, and auto-stops act as usual. On a
block signal the session will stop the same way as on a manual run.
