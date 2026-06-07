// ============================================================================
// Popup UI logic. Thin over the typed message bus and storage repository.
// All data-bearing rendering uses textContent / DOM nodes — never innerHTML
// with data — closing the XSS vector from the v0.4 popup.
// ============================================================================

import type {
  Profile,
  TestReport,
  FieldMapResult,
  RuntimeConfig,
  ScheduleConfig,
  SelectorSuggestion,
} from "../../lib/types";
import { send, sendToTab } from "../../lib/messaging";
import {
  getProfiles,
  setProfiles,
  getActiveProfileKey,
  setActiveProfileKey,
  loadBuffer,
  buildExtract,
  buildCsv,
  getLog,
  clearBuffer,
  clearLog,
  sanitize,
  getLanguagePreference,
  getActiveRepairJob,
  setActiveRepairJob,
} from "../../lib/storage";
import {
  DEFAULT_CONFIG,
  HUMANITY_PRESETS,
  makeProfile,
  defaultSchedule,
  healProfileSelectors,
  presetForHost,
} from "../../lib/config";
import { HELP, RISK_NOTE, platformForHost } from "../../lib/popup-data";
import { collectSystemMetrics, fmtBytes, type SystemMetrics } from "../../lib/system";
import { t, type Language } from "../../lib/i18n";
import { renderDebugLines } from "../../lib/debug-view";
import { bufferStats } from "../../lib/buffer-stats";
import { searchPosts } from "../../lib/search-posts";

let lang: Language = "en";

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T | null;

/** Download text content from the popup context (no site tab required). */
function downloadText(text: string, filename: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Download a JSON object from the popup context (no site tab required). */
function downloadJson(obj: unknown, filename: string): void {
  downloadText(JSON.stringify(obj, null, 2), filename, "application/json");
}

const NUM = [
  "minStep", "maxStep", "readPauseEvery", "readPauseMin", "readPauseMax",
  "scrollBackChance", "saveEvery", "sessionLimitMin", "staleLimit",
  "maxEmptyStreak", "maxErrorStreak",
] as const;
const TXT = [
  "label", "urlMatch", "postSelector", "authorSelector", "textSelector",
  "permalinkSelector", "timeSelector",
] as const;
const LIST = ["expandTexts", "moreCommentsTexts", "moreRepliesTexts", "blockedTexts"] as const;

interface PopupState {
  activeProfile: string;
  profiles: Record<string, Profile>;
}
const state: PopupState = { activeProfile: "facebook", profiles: {} };

let currentHost = "";
let currentUrl = "";
let bufferCountForActive = 0;
let debugTimer: ReturnType<typeof setInterval> | null = null;
let resumeRepairPoll: ((jobId: string) => Promise<void>) | null = null;
let refreshRepairFromStore: (() => Promise<void>) | null = null;

function setStatus(text: string): void {
  const el = $("status");
  if (el) el.textContent = text;
}

function applyStaticI18n(): void {
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(key, lang);
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-placeholder]").forEach((el) => {
    const key = el.getAttribute("data-i18n-placeholder");
    if (key) (el as HTMLInputElement | HTMLTextAreaElement).placeholder = t(key, lang);
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    const key = el.getAttribute("data-i18n-title");
    if (key) el.title = t(key, lang);
  });
}

function rerenderActiveTab(): void {
  const active = document.querySelector<HTMLElement>(".tab.active")?.dataset.tab || "profile";
  void refreshOnboard();
  renderScheduleStatus(activeProfile()?.schedule || defaultSchedule());
  installTooltips();
  if (active === "admin") {
    const sub = document.querySelector<HTMLElement>(".subtab.active")?.dataset.subtab || "profiles";
    if (sub === "profiles") void renderAdmin();
    else void renderSystem();
  }
}

// --- the default Facebook profile (created on first run) -------------------
function defaultFacebookProfile(): Profile {
  const p = makeProfile("Facebook group", "https://www.facebook.com/groups");
  return {
    ...p,
    key: "facebook",
    urlMatch: "facebook.com/groups",
    expandTexts: ["see more", "ещё", "показать больше", "подробнее"],
    moreCommentsTexts: ["посмотреть ещё", "показать ещё", "view more comment", "previous comment"],
    moreRepliesTexts: ["ответ", "repl", "показать все ответы"],
    blockedTexts: ["captcha", "проверка безопасности", "security check", "необычная активность", "unusual activity", "временно заблокированы", "temporarily blocked"],
  };
}

// --- tab + URL helpers ------------------------------------------------------
async function activeTab(): Promise<chrome.tabs.Tab> {
  if (new URLSearchParams(location.search).has("pinned")) {
    const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: "normal" });
    if (t) return t;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}
async function detectHost(): Promise<void> {
  try {
    const tab = await activeTab();
    currentUrl = tab.url || "";
    currentHost = new URL(currentUrl).hostname.replace(/^www\./, "");
  } catch {
    currentHost = "";
    currentUrl = "";
  }
}
function activeProfile(): Profile {
  return state.profiles[state.activeProfile];
}

// --- per-site runtime access -----------------------------------------------
function originPatternFor(tab: chrome.tabs.Tab): string | null {
  try {
    const u = new URL(tab.url || "");
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}
function isFacebookOrigin(pattern: string): boolean {
  return /:\/\/(www\.)?facebook\.com\//i.test(pattern);
}
async function refreshSiteAccess(): Promise<void> {
  const btn = $("enableSite");
  const hint = $("enableSiteHint");
  const hide = () => {
    if (btn) btn.style.display = "none";
    if (hint) hint.style.display = "none";
  };
  if (!btn) return;
  const tab = await activeTab();
  const pattern = originPatternFor(tab);
  if (!pattern || isFacebookOrigin(pattern)) { hide(); return; }
  let granted = false;
  try { granted = await chrome.permissions.contains({ origins: [pattern] }); } catch { granted = false; }
  if (granted) { hide(); return; }
  btn.textContent = t("site.enableBtn", lang);
  btn.style.display = "";
  if (hint) { hint.textContent = t("site.enableHint", lang); hint.style.display = ""; }
}
const CONTENT_JS = "content-scripts/content.js";

async function pingTab(tabId: number): Promise<boolean> {
  try {
    const r = await sendToTab(tabId, { type: "PING" });
    return !!(r && (r as { ready?: boolean }).ready);
  } catch {
    return false;
  }
}

async function ensureContentScript(
  tabId: number,
  originPattern: string | null,
): Promise<boolean> {
  if (await pingTab(tabId)) return true;
  let permitted = false;
  if (originPattern && isFacebookOrigin(originPattern)) {
    permitted = true;
  } else if (originPattern) {
    try { permitted = await chrome.permissions.contains({ origins: [originPattern] }); }
    catch { permitted = false; }
  }
  if (!permitted) return false;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [CONTENT_JS] });
  } catch {
    return false;
  }
  return pingTab(tabId);
}

async function ensureForActiveTab(): Promise<{ tab: chrome.tabs.Tab; ready: boolean }> {
  const tab = await activeTab();
  if (tab.id == null) return { tab, ready: false };
  const ready = await ensureContentScript(tab.id, originPatternFor(tab));
  return { tab, ready };
}

function notReadyStatus(): void {
  setStatus(t("status.notInjected", lang));
}

function runtimeCfg(p: Profile): RuntimeConfig {
  return { ...p, _key: p.key, _label: p.label };
}
function profileKeySafe(key: string): string {
  return sanitize(key);
}

// --- persistence ------------------------------------------------------------
async function loadState(): Promise<void> {
  const profiles = await getProfiles();
  const active = await getActiveProfileKey();
  state.profiles = Object.keys(profiles).length ? profiles : { facebook: defaultFacebookProfile() };
  state.activeProfile = active && state.profiles[active] ? active : Object.keys(state.profiles)[0];
  for (const k of Object.keys(state.profiles)) {
    if (!state.profiles[k].key) state.profiles[k].key = k;
  }
  let healed = false;
  for (const k of Object.keys(state.profiles)) {
    const next = healProfileSelectors(state.profiles[k]);
    if (next !== state.profiles[k]) {
      state.profiles[k] = next;
      healed = true;
    }
  }
  if (healed) await setProfiles(state.profiles);
}
async function persist(): Promise<void> {
  await setProfiles(state.profiles);
  await setActiveProfileKey(state.activeProfile);
}

// --- form <-> profile -------------------------------------------------------
function fillProfileSelect(): void {
  const sel = $<HTMLSelectElement>("profile");
  if (!sel) return;
  sel.textContent = "";
  for (const key of Object.keys(state.profiles)) {
    const o = document.createElement("option");
    o.value = key;
    o.textContent = state.profiles[key].label || key;
    if (key === state.activeProfile) o.selected = true;
    sel.appendChild(o);
  }
}
function setVal(id: string, v: string | number): void {
  const el = $<HTMLInputElement>(id);
  if (el) el.value = String(v ?? "");
}
function getVal(id: string): string {
  return $<HTMLInputElement>(id)?.value ?? "";
}
function formFromProfile(p: Profile): void {
  setVal("humanity", p.humanity || "custom");
  NUM.forEach((k) => setVal(k, (p as unknown as Record<string, unknown>)[k] as number));
  TXT.forEach((k) => setVal(k, (p as unknown as Record<string, unknown>)[k] as string));
  LIST.forEach((k) => setVal(k, (p[k] || []).join(", ")));
  scheduleToForm(p.schedule || defaultSchedule());
}
// --- schedule UI helpers ----------------------------------------------------
function scheduleToForm(s: ScheduleConfig): void {
  const en = $("schedEnabled") as HTMLInputElement | null;
  if (en) en.checked = !!s.enabled;
  setVal("schedMode", s.mode || "interval");
  setVal("schedEveryHours", s.everyHours ?? 4);
  setVal("schedHour", s.dailyHour ?? 9);
  setVal("schedMinute", s.dailyMinute ?? 0);
  const days = s.days || [];
  document.querySelectorAll<HTMLInputElement>('#schedDays input[data-day]').forEach((cb) => {
    cb.checked = days.includes(Number(cb.dataset.day));
  });
  syncScheduleUi();
  renderScheduleStatus(s);
}

function scheduleFromForm(): ScheduleConfig {
  const en = $("schedEnabled") as HTMLInputElement | null;
  const days: number[] = [];
  document.querySelectorAll<HTMLInputElement>('#schedDays input[data-day]').forEach((cb) => {
    if (cb.checked) days.push(Number(cb.dataset.day));
  });
  return {
    enabled: !!en?.checked,
    mode: (getVal("schedMode") || "interval") as ScheduleConfig["mode"],
    everyHours: Math.max(1, parseInt(getVal("schedEveryHours") || "4", 10)),
    dailyHour: Math.min(23, Math.max(0, parseInt(getVal("schedHour") || "9", 10))),
    dailyMinute: Math.min(59, Math.max(0, parseInt(getVal("schedMinute") || "0", 10))),
    days,
  };
}

function syncScheduleUi(): void {
  const en = ($("schedEnabled") as HTMLInputElement | null)?.checked;
  const body = $("schedBody");
  if (body) {
    body.style.opacity = en ? "1" : "0.5";
    body.style.pointerEvents = en ? "auto" : "none";
  }
  const mode = getVal("schedMode") || "interval";
  const iv = $("schedInterval");
  const dl = $("schedDaily");
  if (iv) iv.style.display = mode === "interval" ? "" : "none";
  if (dl) dl.style.display = mode === "daily" ? "" : "none";
}

function renderScheduleStatus(s: ScheduleConfig): void {
  const el = $("schedStatus");
  if (!el) return;
  if (!s.enabled) { el.textContent = t("schedule.disabled", lang); return; }
  const when = s.mode === "interval"
    ? t("schedule.everyHours", lang, { hours: s.everyHours })
    : t("schedule.dailyAt", lang, { time: `${String(s.dailyHour).padStart(2, "0")}:${String(s.dailyMinute).padStart(2, "0")}` });
  const dayKeys = ["schedule.day.sun", "schedule.day.mon", "schedule.day.tue", "schedule.day.wed", "schedule.day.thu", "schedule.day.fri", "schedule.day.sat"];
  const days = (s.days && s.days.length)
    ? t("schedule.byDays", lang, { days: s.days.map((d) => t(dayKeys[d], lang)).join(",") })
    : t("schedule.everyDay", lang);
  const next = s.nextRunAt ? t("schedule.next", lang, { when: new Date(s.nextRunAt).toLocaleString() }) : "";
  el.textContent = t("schedule.enabledStatus", lang, { when, days, next });
}

function profileFromForm(): Profile {
  const prev = activeProfile() || ({} as Profile);
  const p = { ...DEFAULT_CONFIG } as unknown as Profile;
  p.key = state.activeProfile;
  p.humanity = (getVal("humanity") || "careful") as Profile["humanity"];
  NUM.forEach((k) => ((p as unknown as Record<string, unknown>)[k] = parseFloat(getVal(k))));
  TXT.forEach((k) => ((p as unknown as Record<string, unknown>)[k] = getVal(k).trim()));
  LIST.forEach(
    (k) => (p[k] = getVal(k).split(",").map((s) => s.trim()).filter(Boolean)),
  );
  p.fields = prev.fields || {};
  if (prev.lastTestOk) p.lastTestOk = prev.lastTestOk;
  p.homeUrl = prev.homeUrl || currentUrl || "";
  // Schedule is edited via its own controls/Save button — preserve it here so
  // saving the profile form doesn't wipe it.
  p.schedule = prev.schedule || defaultSchedule();
  return p;
}
function applyPresetToForm(name: string): void {
  if (name === "custom" || !(name in HUMANITY_PRESETS)) {
    updateRiskWarning();
    return;
  }
  const pr = HUMANITY_PRESETS[name as keyof typeof HUMANITY_PRESETS];
  for (const [k, v] of Object.entries(pr)) setVal(k, v as number);
  updateRiskWarning();
}

// --- risk warnings ----------------------------------------------------------
function isRisky(): string[] {
  const minStep = parseFloat(getVal("minStep")) || 0;
  const sess = parseFloat(getVal("sessionLimitMin")) || 0;
  const pauseMin = parseFloat(getVal("pauseMinMin")) || 60;
  const maxPerDay = parseFloat(getVal("maxSessionsPerDay")) || 8;
  const reasons: string[] = [];
  if (getVal("humanity") === "fast") reasons.push(t("risk.reason.fast", lang));
  if (minStep && minStep < 5000) reasons.push(t("risk.reason.minStep", lang, { minStep }));
  if (sess && sess > 30) reasons.push(t("risk.reason.session", lang, { sess }));
  if (pauseMin && pauseMin < 30) reasons.push(t("risk.reason.pause", lang, { pause: pauseMin }));
  if (maxPerDay && maxPerDay > 12) reasons.push(t("risk.reason.perDay", lang, { perDay: maxPerDay }));
  return reasons;
}
function updateRiskWarning(): void {
  const box = $("riskWarn");
  if (!box) return;
  const reasons = isRisky();
  if (!reasons.length) {
    box.style.display = "none";
    box.textContent = "";
    return;
  }
  const p = platformForHost(currentHost, lang);
  const lines = [
    t("risk.warnHeader", lang, { reasons: reasons.join("; ") }),
    t("risk.consequencesFor", lang, { label: p.label }),
    ...p.items.map((i) => "  • " + i),
    "",
    RISK_NOTE[lang],
  ];
  box.textContent = lines.join("\n");
  box.style.display = "block";
}
function confirmIfRisky(): boolean {
  const reasons = isRisky();
  if (!reasons.length) return true;
  const p = platformForHost(currentHost, lang);
  const msg =
    t("risk.confirmHeader", lang, { reasons: reasons.join("; ") }) + "\n\n" +
    t("risk.confirmConsequences", lang, { label: p.label }) + "\n" +
    p.items.map((i) => "• " + i).join("\n") +
    `\n\n${RISK_NOTE[lang]}\n\n` + t("risk.confirmContinue", lang);
  return confirm(msg);
}

// --- profile matching / onboarding -----------------------------------------
function matchingProfiles(): string[] {
  const url = (currentUrl || "").toLowerCase();
  const hits: { key: string; len: number }[] = [];
  for (const key of Object.keys(state.profiles)) {
    const um = (state.profiles[key].urlMatch || "").trim().toLowerCase();
    if (um && url.includes(um)) hits.push({ key, len: um.length });
  }
  hits.sort((a, b) => b.len - a.len);
  return hits.map((h) => h.key);
}
async function getBufferCount(key: string): Promise<number> {
  try {
    return (await loadBuffer(key)).length;
  } catch {
    return 0;
  }
}
function renderOnboard(info: { matched: number; ambiguous: boolean }): void {
  const box = $("onboard");
  if (!box) return;
  const prof = activeProfile() || ({} as Profile);
  const tested = !!prof.lastTestOk;
  const fieldsChosen = !!prof.fields && Object.keys(prof.fields).length > 0;
  box.textContent = "";

  if (info.matched === 0) {
    box.textContent = t("onboard.newSite", lang);
    box.style.background = "#fff7e6";
    box.style.borderColor = "#ffd591";
    return;
  }

  const label = prof.label || state.activeProfile;
  const parts: string[] = [];
  parts.push(
    info.ambiguous
      ? t("onboard.matchedAmbiguous", lang, { matched: info.matched, label })
      : t("onboard.matchedOne", lang, { label }),
  );
  if (!tested) parts.push(t("onboard.stepTest", lang));
  else if (!fieldsChosen) parts.push(t("onboard.stepFields", lang, { date: prof.lastTestOk || "" }));
  else if (bufferCountForActive > 0) parts.push(t("onboard.stepBuffer", lang, { count: bufferCountForActive }));
  else parts.push(t("onboard.stepReady", lang));
  box.textContent = parts.join(" ");
  box.style.background = "#eef4ff";
  box.style.borderColor = "#cfe0ff";
}
async function refreshOnboard(info?: { matched: number; ambiguous: boolean }): Promise<void> {
  bufferCountForActive = await getBufferCount(state.activeProfile);
  const m = matchingProfiles().length;
  renderOnboard(info || { matched: m, ambiguous: m > 1 });
}
async function autoMatchProfile(): Promise<{ matched: number; ambiguous: boolean }> {
  const hits = matchingProfiles();
  if (hits.length >= 1) {
    state.activeProfile = hits[0];
    await persist();
    fillProfileSelect();
    formFromProfile(activeProfile());
    return { matched: hits.length, ambiguous: hits.length > 1 };
  }
  return { matched: 0, ambiguous: false };
}

// --- tooltips ---------------------------------------------------------------
function installTooltips(): void {
  for (const [id, text] of Object.entries(HELP[lang])) {
    const el = $(id);
    if (!el) continue;
    el.title = text;
    let label: HTMLElement | null = null;
    const prev = el.previousElementSibling as HTMLElement | null;
    if (prev && prev.tagName === "LABEL") label = prev;
    else label = el.closest("div")?.querySelector("label") ?? null;
    if (label && !label.querySelector(".help-q")) {
      label.title = text;
      const q = document.createElement("span");
      q.className = "help-q";
      q.textContent = " ?";
      q.title = text;
      label.appendChild(q);
    }
  }
}

// --- test + field map -------------------------------------------------------
function renderReport(r: TestReport | undefined): string {
  if (!r || (!r.ok && !r.errors)) return t("report.noResponse", lang);
  const lines: string[] = [t("report.verdict", lang, { verdict: r.verdict || "" }), ""];
  if (r.errors.length) {
    lines.push(t("report.errors", lang));
    r.errors.forEach((e) => lines.push("  • " + e));
    lines.push("");
  }
  if (r.warnings.length) {
    lines.push(t("report.warnings", lang));
    r.warnings.forEach((w) => lines.push("  • " + w));
    lines.push("");
  }
  if (r.samples?.length) {
    lines.push(t("report.samples", lang));
    r.samples.forEach((s) => {
      lines.push(t("report.samplePost", lang, { index: s.index, author: s.author }));
      lines.push(t("report.sampleText", lang, { text: s.textPreview }));
      lines.push(t("report.sampleMeta", lang, { label: s.timeLabel, ts: s.tsParsed, comments: s.commentsFound }));
    });
    lines.push("");
  }
  lines.push(t("report.details", lang));
  r.info.forEach((i) => lines.push("  • " + i));
  return lines.join("\n");
}

function renderFieldMap(map: FieldMapResult | undefined): void {
  const box = $("fields");
  if (!box) return;
  box.textContent = "";
  if (!map || !map.fields) {
    box.textContent = t("fieldmap.noData", lang);
    return;
  }
  const hdr = document.createElement("div");
  hdr.className = "fldhdr";
  const span = document.createElement("span");
  span.className = "small";
  span.textContent = t("fieldmap.summary", lang, { onPage: map.postsOnPage, sampled: map.postsSampled });
  hdr.appendChild(span);
  box.appendChild(hdr);

  map.fields.forEach((f) => {
    const row = document.createElement("div");
    row.className = "fld" + (f.core ? " core" : "") + (f.available ? "" : " unavail");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = f.collect;
    cb.disabled = f.core;
    cb.dataset.field = f.field;
    row.appendChild(cb);
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = f.field;
    row.appendChild(name);
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = t("fieldmap.example", lang, { desc: f.desc, example: f.example });
    row.appendChild(meta);
    const rate = document.createElement("span");
    rate.className = "rate";
    rate.textContent = f.available ? f.fillRate + "%" : t("fieldmap.unavailable", lang);
    row.appendChild(rate);
    box.appendChild(row);
  });

  const ctrl = document.createElement("div");
  ctrl.className = "fldhdr";
  const refresh = document.createElement("button");
  refresh.textContent = t("btn.refreshFieldMap", lang);
  refresh.onclick = runFieldMap;
  const saveSel = document.createElement("button");
  saveSel.textContent = t("btn.saveSelection", lang);
  saveSel.onclick = saveFieldSelection;
  ctrl.append(refresh, saveSel);
  box.appendChild(ctrl);
}

async function runFieldMap(): Promise<void> {
  state.profiles[state.activeProfile] = profileFromForm();
  const cfg = runtimeCfg(activeProfile());
  setStatus(t("status.scanning", lang));
  const { tab, ready } = await ensureForActiveTab();
  if (!ready) {
    renderFieldMap(undefined);
    notReadyStatus();
    await refreshSiteAccess();
    return;
  }
  const map = tab.id != null ? await sendToTab(tab.id, { type: "FIELD_MAP", cfg, lang }) : undefined;
  renderFieldMap(map);
  setStatus(map?.fields ? t("status.fieldMapUpdated", lang) : t("status.fieldMapNoResponse", lang));
}
async function saveFieldSelection(): Promise<void> {
  const boxes = document.querySelectorAll<HTMLInputElement>('#fields input[type=checkbox]');
  const fields: Record<string, boolean> = {};
  boxes.forEach((cb) => {
    if (cb.dataset.field) fields[cb.dataset.field] = cb.checked;
  });
  state.profiles[state.activeProfile].fields = fields;
  await persist();
  const tab = await activeTab();
  if (tab.id != null) await sendToTab(tab.id, { type: "SET_FIELDS", fields });
  setStatus(t("status.fieldMapSaved", lang));
  await refreshOnboard();
}

// --- admin ------------------------------------------------------------------
interface ProfileStats { posts: number; errors: number; warns: number; logN: number; }
async function profileStats(key: string): Promise<ProfileStats> {
  let posts = 0, errors = 0, warns = 0, logN = 0;
  try {
    posts = (await loadBuffer(key)).length;
    const log = await getLog(key);
    logN = log.length;
    for (const e of log) {
      if (e.level === "error") errors++;
      else if (e.level === "warn") warns++;
    }
  } catch {
    /* ignore */
  }
  return { posts, errors, warns, logN };
}

function mkBtn(label: string, fn: () => void, cls?: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.textContent = label;
  if (cls) b.className = cls;
  b.onclick = fn;
  return b;
}

/** Render selector suggestions with a non-destructive Apply (fills the form). */
function renderSuggestion(s: SelectorSuggestion | null): void {
  const box = $("suggestResult");
  if (!box) return;
  box.replaceChildren();
  if (!s || !s.ok || !s.post) {
    const p = document.createElement("p");
    p.className = "small";
    p.textContent = t("suggest.none", lang);
    box.appendChild(p);
    setStatus(t("suggest.none", lang));
    return;
  }
  const pairs: Array<[string, string, number | null]> = [
    ["postSelector", s.post.selector, null],
    ["authorSelector", s.fields.authorSelector?.selector ?? "", s.fields.authorSelector?.fill ?? null],
    ["textSelector", s.fields.textSelector?.selector ?? "", s.fields.textSelector?.fill ?? null],
    ["permalinkSelector", s.fields.permalinkSelector?.selector ?? "", s.fields.permalinkSelector?.fill ?? null],
    ["timeSelector", s.fields.timeSelector?.selector ?? "", s.fields.timeSelector?.fill ?? null],
  ];

  const head = document.createElement("p");
  head.className = "small";
  head.textContent = t("suggest.header", lang, {
    note: s.note,
    confidence: String(Math.round(s.confidence * 100)),
  });
  box.appendChild(head);

  const list = document.createElement("ul");
  list.className = "small";
  for (const [name, sel, fill] of pairs) {
    const li = document.createElement("li");
    li.textContent = sel
      ? `${name}: ${sel}${fill != null ? `  (${fill}%)` : ""}`
      : t("suggest.fieldNone", lang, { name });
    list.appendChild(li);
  }
  box.appendChild(list);

  // Live preview: what the chosen selectors actually extract from the first post.
  if (s.sample && (s.sample.author || s.sample.text || s.sample.time || s.sample.permalink)) {
    const pv = document.createElement("div");
    pv.className = "small";
    pv.style.cssText = "margin-top:4px; padding:6px; background:#f5f7ff; border-radius:4px;";
    const head2 = document.createElement("div");
    head2.style.fontWeight = "600";
    head2.textContent = t("suggest.sample.header", lang);
    pv.appendChild(head2);
    const rows: Array<[string, string]> = [
      [t("suggest.sample.author", lang), s.sample.author],
      [t("suggest.sample.text", lang), s.sample.text],
      [t("suggest.sample.time", lang), s.sample.time],
      [t("suggest.sample.link", lang), s.sample.permalink],
    ];
    for (const [label, val] of rows) {
      const r = document.createElement("div");
      r.textContent = `${label}: ${val || t("suggest.sample.empty", lang)}`;
      pv.appendChild(r);
    }
    box.appendChild(pv);
  }

  box.appendChild(
    mkBtn(t("suggest.apply", lang), () => {
      for (const [name, sel] of pairs) if (sel) setVal(name, sel);
      switchTab("settings");
      setStatus(t("suggest.applied", lang));
    }, "primary"),
  );
}

let searchTimer: ReturnType<typeof setTimeout> | null = null;
async function runBufferSearch(): Promise<void> {
  const input = $<HTMLInputElement>("bufferSearch");
  const out = $("bufferSearchResult");
  if (!input || !out) return;
  out.replaceChildren();
  if (!input.value.trim()) return;
  const posts = await loadBuffer(state.activeProfile);
  const res = searchPosts(posts, input.value);
  const head = document.createElement("div");
  head.className = "small";
  head.textContent = t("admin.searchCount", lang, { count: String(res.count) });
  out.appendChild(head);
  for (const m of res.matches) {
    const row = document.createElement("div");
    row.style.cssText = "padding:3px 0; border-bottom:1px solid #f0f0f0;";
    const who = document.createElement("strong");
    who.textContent = `${m.author}: `;
    row.appendChild(who);
    row.appendChild(document.createTextNode(m.snippet)); // textContent — never innerHTML
    if (m.permalink) {
      const a = document.createElement("a");
      a.href = m.permalink;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = " ↗";
      row.appendChild(a);
    }
    out.appendChild(row);
  }
}

async function renderAdmin(): Promise<void> {
  const list = $("adminList");
  const summary = $("adminSummary");
  if (!list || !summary) return;
  list.textContent = "";
  const keys = Object.keys(state.profiles);
  let totalPosts = 0;
  const statsByKey: Record<string, ProfileStats> = {};
  for (const k of keys) {
    const s = await profileStats(k);
    statsByKey[k] = s;
    totalPosts += s.posts;
  }
  summary.textContent = t("admin.summary", lang, { count: keys.length, posts: totalPosts });

  for (const key of keys) {
    const p = state.profiles[key];
    const s = statsByKey[key];
    const card = document.createElement("div");
    card.className = "pcard";

    const head = document.createElement("div");
    head.className = "head";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.title = t("admin.cbTitle", lang);
    const nm = document.createElement("span");
    nm.className = "nm";
    nm.textContent = (p.label || key) + " ";
    const small = document.createElement("small");
    small.textContent = p.urlMatch || "";
    nm.appendChild(small);
    nm.title = t("admin.nmTitle", lang);
    const openBtn = document.createElement("button");
    openBtn.className = "open primary";
    openBtn.textContent = t("admin.openBtn", lang);
    head.append(cb, nm, openBtn);
    card.appendChild(head);

    const stats = document.createElement("div");
    stats.className = "stats";
    const fieldsList = p.fields && Object.keys(p.fields).length
      ? Object.keys(p.fields).filter((f) => (p.fields as Record<string, boolean>)[f]).join(", ")
      : t("admin.fieldsDefault", lang);
    // safe DOM: build each line as text
    const addLine = (label: string, value: string) => {
      const div = document.createElement("div");
      const b = document.createElement("b");
      b.textContent = value;
      div.append(document.createTextNode(label + " "), b);
      stats.appendChild(div);
    };
    addLine(t("admin.line.posts", lang), String(s.posts));
    addLine(t("admin.line.test", lang), p.lastTestOk ? t("admin.testPassed", lang, { date: p.lastTestOk }) : t("admin.testFailed", lang));
    addLine(t("admin.line.log", lang), t("admin.logStats", lang, { n: s.logN, errors: s.errors, warns: s.warns }));
    addLine(t("admin.line.preset", lang), t("admin.presetLine", lang, { preset: p.humanity || t("admin.dash", lang), limit: p.sessionLimitMin || t("admin.dash", lang) }));
    addLine(t("admin.line.fields", lang), fieldsList);
    addLine(t("admin.line.homeUrl", lang), p.homeUrl || t("admin.homeUrlUnset", lang));
    card.appendChild(stats);

    const acts = document.createElement("div");
    acts.className = "acts";
    acts.appendChild(mkBtn(t("admin.makeActive", lang), async () => {
      state.activeProfile = key;
      await persist();
      fillProfileSelect();
      formFromProfile(p);
      updateRiskWarning();
      switchTab("profile");
      await refreshOnboard();
    }));
    acts.appendChild(mkBtn(t("admin.export", lang), async () => {
      // Offline export: read the persisted buffer straight from storage and
      // download from the popup — no open site tab / content script needed.
      const posts = await loadBuffer(key);
      if (!posts.length) {
        setStatus(t("admin.exportEmpty", lang));
        return;
      }
      downloadJson(buildExtract(key, posts, ""), `extract_${sanitize(key)}_${Date.now()}.json`);
      setStatus(t("status.exported", lang, { count: String(posts.length) }));
    }));
    acts.appendChild(mkBtn(t("admin.exportCsv", lang), async () => {
      // Same offline path, flat CSV for spreadsheet analysis.
      const posts = await loadBuffer(key);
      if (!posts.length) {
        setStatus(t("admin.exportEmpty", lang));
        return;
      }
      downloadText(buildCsv(posts), `extract_${sanitize(key)}_${Date.now()}.csv`, "text/csv");
      setStatus(t("status.exported", lang, { count: String(posts.length) }));
    }));
    acts.appendChild(mkBtn(t("admin.stats", lang), async () => {
      const posts = await loadBuffer(key);
      if (!posts.length) {
        setStatus(t("admin.exportEmpty", lang));
        return;
      }
      const st = bufferStats(posts);
      const fmtDate = (ms: number | null) => (ms == null ? "?" : new Date(ms).toISOString().slice(0, 10));
      const pct = (n: number) => (st.total ? Math.round((n / st.total) * 100) : 0);
      const top = st.topAuthors.map((x) => `${x.author} (${x.count})`).join(", ") || "—";
      setStatus(t("admin.statsSummary", lang, {
        label: p.label || key,
        total: String(st.total),
        authors: String(st.uniqueAuthors),
        comments: String(st.totalComments),
        from: fmtDate(st.earliest),
        to: fmtDate(st.latest),
        text: String(pct(st.withText)),
        perma: String(pct(st.withPermalink)),
        top,
      }));
    }));
    acts.appendChild(mkBtn(t("admin.clearBuffer", lang), async () => {
      if (!confirm(t("admin.confirmClearBuffer", lang, { label: p.label || key, count: s.posts }))) return;
      await clearBuffer(key);
      await renderAdmin();
    }, "danger"));
    acts.appendChild(mkBtn(t("admin.deleteProfile", lang), async () => {
      if (!confirm(t("admin.confirmDeleteProfile", lang, { label: p.label || key }))) return;
      await clearBuffer(key);
      await clearLog(key);
      delete state.profiles[key];
      if (state.activeProfile === key) state.activeProfile = Object.keys(state.profiles)[0] || "facebook";
      await persist();
      fillProfileSelect();
      await renderAdmin();
    }, "danger"));
    card.appendChild(acts);

    nm.onclick = () => card.classList.toggle("expanded");
    openBtn.onclick = () => void openAndMaybeStart(key, cb.checked);
    list.appendChild(card);
  }
}

// --- system panel -----------------------------------------------------------
function sysRow(parent: HTMLElement, k: string, v: string, cls?: "warn" | "ok"): void {
  const row = document.createElement("div");
  row.className = "sysrow";
  const ke = document.createElement("span");
  ke.className = "k";
  ke.textContent = k;
  const ve = document.createElement("span");
  ve.className = "v" + (cls ? " " + cls : "");
  ve.textContent = v;
  row.append(ke, ve);
  parent.appendChild(row);
}
function sysGroup(parent: HTMLElement, title: string): HTMLElement {
  const g = document.createElement("div");
  g.className = "sysgroup";
  const h = document.createElement("h5");
  h.textContent = title;
  g.appendChild(h);
  parent.appendChild(g);
  return g;
}

function renderSystemMetrics(panel: HTMLElement, m: SystemMetrics): void {
  panel.textContent = "";

  const build = sysGroup(panel, t("sys.group.build", lang));
  sysRow(build, t("sys.name", lang), m.name);
  sysRow(build, t("sys.version", lang), "v" + m.version);
  sysRow(
    build,
    t("sys.schema", lang),
    `v${m.schemaVersionStored} / v${m.schemaVersionCurrent}`,
    m.schemaOk ? "ok" : "warn",
  );

  const storage = sysGroup(panel, t("sys.group.storage", lang));
  sysRow(storage, t("sys.used", lang), fmtBytes(m.bytesUsed));
  sysRow(storage, t("sys.quota", lang), fmtBytes(m.quotaBytes));
  if (m.storagePct >= 0) {
    sysRow(storage, t("sys.usedPct", lang), m.storagePct.toFixed(1) + "%", m.storagePct > 80 ? "warn" : undefined);
    const bar = document.createElement("div");
    bar.className = "sysbar";
    const fill = document.createElement("span");
    fill.style.width = m.storagePct.toFixed(1) + "%";
    if (m.storagePct > 80) fill.style.background = "#c0392b";
    bar.appendChild(fill);
    storage.appendChild(bar);
  }
  sysRow(storage, t("sys.keyCount", lang), String(m.keyCount));

  const data = sysGroup(panel, t("sys.group.data", lang));
  sysRow(data, t("sys.profiles", lang), String(m.profileCount));
  sysRow(data, t("sys.tested", lang), `${m.testedCount} / ${m.profileCount}`);
  sysRow(data, t("sys.postsInBuffers", lang), String(m.totalPosts));
  if (m.biggestProfile) {
    sysRow(data, t("sys.biggestProfile", lang), t("sys.biggestProfileVal", lang, { label: m.biggestProfile.label, posts: m.biggestProfile.posts }));
  }
  sysRow(data, t("sys.logEntries", lang), String(m.totalLogEntries));
  sysRow(data, t("sys.errorsWarns", lang), `${m.totalErrors} / ${m.totalWarns}`, m.totalErrors > 0 ? "warn" : undefined);

  const sched = sysGroup(panel, t("sys.group.scheduler", lang));
  if (m.scheduler) {
    const s = m.scheduler;
    sysRow(sched, t("sys.schedStatus", lang), s.active ? t("sys.schedActive", lang) : t("sys.schedStopped", lang), s.active ? "ok" : undefined);
    sysRow(sched, t("sys.schedProfile", lang), s.cfg?.label || s.cfg?.key || t("admin.dash", lang));
    sysRow(sched, t("sys.sessionsToday", lang), `${s.sessionsToday} / ${s.maxSessionsPerDay}`);
    sysRow(sched, t("sys.pauseBetween", lang), t("sys.pauseMins", lang, { min: s.pauseMinMin, max: s.pauseMaxMin }));
    sysRow(sched, t("sys.cutoffDate", lang), s.cutoff || t("sys.cutoffUnset", lang));
    if (s.lastReason) sysRow(sched, t("sys.lastStopReason", lang), s.lastReason);
    if (s.startedAt) sysRow(sched, t("sys.startedAt", lang), new Date(s.startedAt).toLocaleString());
  } else {
    sysRow(sched, t("sys.schedStatus", lang), t("sys.schedNotRun", lang));
  }

  const env = sysGroup(panel, t("sys.group.environment", lang));
  sysRow(env, t("sys.browser", lang), m.browser);
  sysRow(env, t("sys.platform", lang), m.platform);
  sysRow(env, t("sys.language", lang), m.language);
  sysRow(env, t("sys.network", lang), m.online ? t("sys.online", lang) : t("sys.offline", lang), m.online ? "ok" : "warn");

  const ctrl = document.createElement("div");
  ctrl.className = "fldhdr";
  const refresh = document.createElement("button");
  refresh.textContent = t("btn.refreshMetrics", lang);
  refresh.onclick = () => void renderSystem();
  ctrl.appendChild(refresh);
  panel.appendChild(ctrl);

  const ts = document.createElement("div");
  ts.className = "small";
  ts.style.marginTop = "6px";
  ts.textContent = t("sys.snapshotAt", lang, { time: new Date(m.generatedAt).toLocaleTimeString() });
  panel.appendChild(ts);
}

async function renderSystem(): Promise<void> {
  const panel = $("systemPanel");
  if (!panel) return;
  panel.textContent = t("sys.collecting", lang);
  try {
    const m = await collectSystemMetrics();
    renderSystemMetrics(panel, m);
  } catch {
    panel.textContent = t("sys.collectFailed", lang);
  }
}

function switchAdminSub(name: string): void {
  document.querySelectorAll<HTMLElement>(".subtab").forEach((t) =>
    t.classList.toggle("active", t.dataset.subtab === name),
  );
  document.querySelectorAll<HTMLElement>(".subsection").forEach((s) =>
    s.classList.toggle("active", s.dataset.subsection === name),
  );
  if (name === "profiles") void renderAdmin();
  else if (name === "system") void renderSystem();
}

async function waitForContentScript(maxMs = 15000): Promise<boolean> {
  const t0 = Date.now();
  const tab = await activeTab();
  if (tab.id == null) return false;
  while (Date.now() - t0 < maxMs) {
    const r = await sendToTab(tab.id, { type: "PING" });
    if (r && (r as { ready?: boolean }).ready) return true;
    await new Promise((res) => setTimeout(res, 800));
  }
  return false;
}

async function openAndMaybeStart(key: string, startAfter: boolean): Promise<void> {
  const p = state.profiles[key];
  if (!p.homeUrl) {
    setStatus(t("open.noHomeUrl", lang));
    return;
  }
  state.activeProfile = key;
  await persist();
  fillProfileSelect();
  formFromProfile(p);

  const tab = await activeTab();
  if (!startAfter) {
    if (tab.id != null) await chrome.tabs.update(tab.id, { url: p.homeUrl });
    setStatus(t("open.activated", lang));
    return;
  }
  // Risk gate stays in the popup (it needs the confirm dialog) — a pre-flight on
  // the cfg, evaluated while the popup is still open.
  if ((p.humanity === "fast" || (p.minStep && p.minStep < 5000)) &&
      !confirm(t("open.confirmRisky", lang))) {
    switchTab("settings");
    setStatus(t("open.fixSettings", lang));
    return;
  }
  if (tab.id == null) {
    setStatus(t("open.noPageResponse", lang));
    return;
  }
  // Hand the navigate→test→start off to the background so it survives the popup
  // closing (the fragile part is the seconds of page-load + test before START).
  // The outcome surfaces via a notification; lastTestOk is persisted by the SW.
  void send({
    type: "OPEN_AND_START",
    key,
    tabId: tab.id,
    homeUrl: p.homeUrl,
    cfg: runtimeCfg({ ...p, key }),
    cutoff: null,
  });
  setStatus(t("open.handoff", lang));
}

// --- debug ------------------------------------------------------------------
function renderDebug(d: Record<string, unknown> | undefined): string {
  return renderDebugLines(d, lang).join("\n");
}
async function pollDebug(): Promise<void> {
  const body = $("debugBody");
  if (!body) return;
  const { tab, ready } = await ensureForActiveTab();
  if (!ready) {
    body.textContent = t("status.notInjected", lang);
    return;
  }
  const d = tab.id != null ? await sendToTab(tab.id, { type: "DEBUG_STATE" }) : undefined;
  body.textContent = renderDebug(d as Record<string, unknown> | undefined);
}
function startDebugPolling(): void {
  if (debugTimer) return;
  void pollDebug();
  debugTimer = setInterval(() => void pollDebug(), 1000);
}
function stopDebugPolling(): void {
  if (debugTimer) clearInterval(debugTimer);
  debugTimer = null;
}

// --- tabs -------------------------------------------------------------------
function switchTab(name: string): void {
  document.querySelectorAll<HTMLElement>(".tab").forEach((t) =>
    t.classList.toggle("active", t.dataset.tab === name),
  );
  document.querySelectorAll<HTMLElement>(".tab-section").forEach((sec) =>
    sec.classList.toggle("active", sec.dataset.section === name),
  );
  setStatus(t("status.ready", lang));
  if (name === "debug") startDebugPolling();
  else stopDebugPolling();
  if (name === "admin") switchAdminSub("profiles");
  if (name === "test") void refreshSiteAccess();
  if (name === "log" && refreshRepairFromStore) void refreshRepairFromStore();
}

// --- wire up events ---------------------------------------------------------
function bind(): void {
  $("profile")?.addEventListener("change", async (e) => {
    state.activeProfile = (e.target as HTMLSelectElement).value;
    formFromProfile(activeProfile());
    await persist();
    updateRiskWarning();
    await refreshOnboard();
  });
  $("pin")?.addEventListener("click", async () => {
    const wins = await chrome.windows.getAll({ populate: true, windowTypes: ["popup"] });
    const existing = wins.find((w) => w.tabs?.some((t) => (t.url || "").includes("popup.html?pinned=1")));
    if (existing?.id != null) { await chrome.windows.update(existing.id, { focused: true }); return; }
    await chrome.windows.create({
      url: chrome.runtime.getURL("popup.html?pinned=1"),
      type: "popup",
      width: 380,
      height: 720,
    });
  });
  if (new URLSearchParams(location.search).has("pinned")) {
    const pinBtn = $("pin");
    if (pinBtn) pinBtn.style.display = "none";
  }
  $("humanity")?.addEventListener("change", (e) =>
    applyPresetToForm((e.target as HTMLSelectElement).value),
  );
  $("reapplyPreset")?.addEventListener("click", async () => {
    const preset = presetForHost(activeProfile().urlMatch);
    if (!preset) { setStatus(t("status.noPresetForSite", lang)); return; }
    Object.assign(state.profiles[state.activeProfile], preset.config);
    await persist();
    formFromProfile(activeProfile());
    updateRiskWarning();
    setStatus(t("status.presetReapplied", lang));
  });
  ["minStep", "maxStep", "sessionLimitMin", "pauseMinMin", "pauseMaxMin", "maxSessionsPerDay"].forEach(
    (id) => $(id)?.addEventListener("input", updateRiskWarning),
  );

  $("bufferSearch")?.addEventListener("input", () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void runBufferSearch(), 250);
  });

  $("newProfile")?.addEventListener("click", async () => {
    const suggested = (currentHost || "site").replace(/[^\w.-]/g, "_") + "_" + Date.now().toString(36).slice(-3);
    const name = prompt(t("status.newProfilePrompt", lang), suggested);
    if (!name) return;
    const base = makeProfile(currentHost || name, currentUrl || "");
    base.key = name;
    state.profiles[name] = base;
    state.activeProfile = name;
    await persist();
    fillProfileSelect();
    formFromProfile(base);
    switchTab("profile");
    await refreshOnboard({ matched: 1, ambiguous: false });
    setStatus(t("status.profileCreated", lang));
  });

  const saveHandler = async () => {
    state.profiles[state.activeProfile] = profileFromForm();
    await persist();
    setStatus(t("status.profileSaved", lang, { key: state.activeProfile }));
  };
  $("save")?.addEventListener("click", saveHandler);
  $("saveSettings")?.addEventListener("click", saveHandler);

  // --- schedule controls ---
  $("schedEnabled")?.addEventListener("change", syncScheduleUi);
  $("schedMode")?.addEventListener("change", syncScheduleUi);
  $("schedSave")?.addEventListener("click", async () => {
    const sched = scheduleFromForm();
    const prof = { ...activeProfile(), schedule: sched };
    state.profiles[state.activeProfile] = prof;
    await persist();
    // Ask the background to (re)arm or clear alarms to match, then reflect the
    // computed next-run time back into the UI.
    try {
      await send({ type: "RECONCILE_SCHEDULES" });
      // Re-read profile to pick up nextRunAt the background wrote.
      const fresh = await getProfiles();
      if (fresh[state.activeProfile]?.schedule) {
        state.profiles[state.activeProfile] = fresh[state.activeProfile];
        renderScheduleStatus(fresh[state.activeProfile].schedule!);
      } else {
        renderScheduleStatus(sched);
      }
    } catch {
      renderScheduleStatus(sched);
    }
    setStatus(sched.enabled
      ? t("schedule.saved.active", lang)
      : t("schedule.saved.disabled", lang));
  });

  $("enableSite")?.addEventListener("click", async () => {
    const tab = await activeTab();
    const pattern = originPatternFor(tab);
    if (!pattern || tab.id == null) return;
    const okGrant = await chrome.permissions.request({ origins: [pattern] });
    if (!okGrant) {
      setStatus(t("site.denied", lang));
      return;
    }
    await send({ type: "ENABLE_SITE", origin: pattern, tabId: tab.id });
    setStatus(t("site.enabled", lang));
    await refreshSiteAccess();
    void waitForContentScript();
  });

  $("test")?.addEventListener("click", async () => {
    state.profiles[state.activeProfile] = profileFromForm();
    setStatus(t("status.testing", lang));
    const { tab, ready } = await ensureForActiveTab();
    if (!ready) {
      notReadyStatus();
      await refreshSiteAccess();
      return;
    }
    const r = tab.id != null
      ? await sendToTab(tab.id, { type: "TEST", cfg: runtimeCfg(activeProfile()), lang })
      : undefined;
    setStatus(renderReport(r));
    if (r?.ok) state.profiles[state.activeProfile].lastTestOk = new Date().toISOString().slice(0, 10);
    else delete state.profiles[state.activeProfile].lastTestOk;
    await persist();
    await refreshOnboard();
  });
  $("openMonitor")?.addEventListener("click", async () => {
    // chrome.sidePanel.open requires a user gesture — this click is one. Open it
    // for the current window so the monitor persists after the popup closes.
    try {
      const win = await chrome.windows.getCurrent();
      const api = (chrome as unknown as { sidePanel?: { open: (o: { windowId?: number }) => Promise<void> } }).sidePanel;
      if (api && win.id != null) await api.open({ windowId: win.id });
      else setStatus(t("monitor.noScript", lang));
    } catch {
      setStatus(t("monitor.noScript", lang));
    }
  });
  $("fieldMap")?.addEventListener("click", () => void runFieldMap());
  $("suggest")?.addEventListener("click", async () => {
    setStatus(t("status.suggesting", lang));
    const { tab, ready } = await ensureForActiveTab();
    if (!ready) {
      notReadyStatus();
      await refreshSiteAccess();
      return;
    }
    const s = tab.id != null ? await sendToTab(tab.id, { type: "SUGGEST" }) : undefined;
    renderSuggestion(s ?? null);
  });

  $("start")?.addEventListener("click", async () => {
    if (!activeProfile().lastTestOk &&
        !confirm(t("status.confirmUntested", lang))) {
      switchTab("test");
      return;
    }
    if (!confirmIfRisky()) {
      setStatus(t("status.confirmRiskyCancel", lang));
      return;
    }
    state.profiles[state.activeProfile] = profileFromForm();
    await persist();
    const cfg = runtimeCfg(activeProfile());
    const cutoff = getVal("cutoff") || null;
    const { tab, ready } = await ensureForActiveTab();
    if (!ready) {
      notReadyStatus();
      await refreshSiteAccess();
      return;
    }
    const r = tab.id != null ? await sendToTab(tab.id, { type: "START", cutoff, cfg, auto: false }) : undefined;
    setStatus(r?.ok
      ? t("status.collectingRunning", lang, { label: cfg.label, buffered: String((r as { buffered?: number }).buffered ?? "") })
      : t("status.startFailed", lang));
  });

  $("stop")?.addEventListener("click", async () => {
    const tab = await activeTab();
    const r = tab.id != null ? await sendToTab(tab.id, { type: "STOP" }) : undefined;
    setStatus(r?.ok ? t("status.stopped", lang, { count: String((r as { count?: number }).count ?? "") }) : t("status.noResponse", lang));
  });
  $("refresh")?.addEventListener("click", async () => {
    const tab = await activeTab();
    const r = tab.id != null ? await sendToTab(tab.id, { type: "STATUS" }) : undefined;
    setStatus(r?.ok
      ? t("status.statusLine", lang, {
          state: r.running ? t("status.stateRunning", lang) : t("status.stateStopped", lang),
          count: String(r.count),
          status: t(String(r.status || ""), lang),
        })
      : t("status.noResponse", lang));
  });
  $("export")?.addEventListener("click", async () => {
    const tab = await activeTab();
    const r = tab.id != null ? await sendToTab(tab.id, { type: "EXPORT" }) : undefined;
    setStatus(r?.ok ? t("status.exported", lang, { count: String((r as { count?: number }).count ?? "") }) : t("status.noResponse", lang));
  });
  $("clear")?.addEventListener("click", async () => {
    const tab = await activeTab();
    const r = tab.id != null ? await sendToTab(tab.id, { type: "CLEAR" }) : undefined;
    setStatus(r?.ok ? t("status.bufferCleared", lang) : t("status.error", lang));
  });

  $("getLog")?.addEventListener("click", async () => {
    const log = await getLog(state.activeProfile);
    const counts = log.reduce<Record<string, number>>((a, e) => { a[e.level] = (a[e.level] || 0) + 1; return a; }, {});
    // download via content script export path is selector-specific; here we
    // just summarize. (Full file export happens from the content surface.)
    setStatus(t("status.logSummary", lang, { total: log.length, errors: counts.error || 0, warns: counts.warn || 0, info: counts.info || 0 }));
  });
  $("clearLog")?.addEventListener("click", async () => {
    await clearLog(state.activeProfile);
    setStatus(t("status.logCleared", lang));
  });

  // --- Repair loop client: talk to the local repair-agent over localhost ----
  const AGENT = "http://localhost:7345";
  let attachedFiles: { name: string; b64: string }[] = [];

  const repairStatus = (txt: string, kind: "idle" | "work" | "ok" | "err" = "idle") => {
    const el = $("repairStatus");
    if (!el) return;
    el.textContent = txt;
    el.style.background =
      kind === "ok" ? "#e6f4ea" : kind === "err" ? "#fce8e6" : kind === "work" ? "#fff4e5" : "#f4f4f4";
  };

  $("repairAttach")?.addEventListener("click", () => $("repairFiles")?.click());
  $("repairFiles")?.addEventListener("change", async (ev) => {
    const input = ev.target as HTMLInputElement;
    attachedFiles = [];
    for (const f of Array.from(input.files || [])) {
      const b64 = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(",")[1] || "");
        r.readAsDataURL(f);
      });
      attachedFiles.push({ name: f.name, b64 });
    }
    const note = $("repairAttached");
    if (note) note.textContent = attachedFiles.length
      ? t("repair.attached", lang, { files: attachedFiles.map((f) => f.name).join(", ") })
      : "";
  });

  let repairPolling = false;

  async function fetchRepairStatusOnce(jobId: string): Promise<boolean> {
    const r = await fetch(`${AGENT}/status?job=${encodeURIComponent(jobId)}`);
    const s = await r.json();
    if (s.state === "done") {
      await setActiveRepairJob(null);
      repairStatus("✅ " + (s.verdict || t("repair.doneDefault", lang)), "ok");
      return true;
    }
    if (s.state === "error") {
      await setActiveRepairJob(null);
      repairStatus("⚠️ " + (s.verdict || t("repair.errDefault", lang)), "err");
      return true;
    }
    repairStatus(t("repair.working", lang, { step: s.step || "" }).trim(), "work");
    return false;
  }

  async function pollStatus(jobId: string): Promise<void> {
    if (repairPolling) return;
    repairPolling = true;
    try {
      for (let i = 0; i < 600; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, 2000));
        try {
          if (await fetchRepairStatusOnce(jobId)) return;
        } catch {
          repairStatus(t("repair.agentNoResponse", lang), "err");
          return;
        }
      }
      repairStatus(t("repair.tooLong", lang), "err");
    } finally {
      repairPolling = false;
    }
  }
  resumeRepairPoll = pollStatus;

  refreshRepairFromStore = async () => {
    const jobId = await getActiveRepairJob();
    if (!jobId) return;
    try {
      const terminal = await fetchRepairStatusOnce(jobId);
      if (!terminal && !repairPolling) void pollStatus(jobId);
    } catch {
      repairStatus(t("repair.agentNoResponse", lang), "err");
    }
  };

  $("repairSend")?.addEventListener("click", async () => {
    const msgEl = $("repairMsg") as HTMLTextAreaElement | null;
    const message = (msgEl?.value || "").trim();
    if (!message && !attachedFiles.length) {
      repairStatus(t("repair.noInput", lang), "err");
      return;
    }
    repairStatus(t("repair.collecting", lang), "work");

    // Build the same repair pack as before (log + privacy-safe DOM structure),
    // then send it to the local agent together with the user's message + files.
    const key = state.activeProfile;
    const prof = activeProfile();
    const log = await getLog(key);
    const cfg = runtimeCfg(prof);
    const { tab, ready } = await ensureForActiveTab();
    let snapshot: unknown = null;
    if (tab.id != null && ready) {
      try { snapshot = await sendToTab(tab.id, { type: "DOM_SNAPSHOT", cfg }); } catch { /* best effort */ }
    }
    const job = {
      _schema: "repair-job/v1",
      message,
      files: attachedFiles,
      profile: {
        key: prof.key, label: prof.label, urlMatch: prof.urlMatch,
        selectors: {
          postSelector: prof.postSelector, authorSelector: prof.authorSelector,
          textSelector: prof.textSelector, permalinkSelector: prof.permalinkSelector,
          timeSelector: prof.timeSelector,
        },
        buttonTexts: {
          expandTexts: prof.expandTexts, moreCommentsTexts: prof.moreCommentsTexts,
          moreRepliesTexts: prof.moreRepliesTexts, blockedTexts: prof.blockedTexts,
        },
      },
      log,
      domSnapshot: snapshot,
    };

    try {
      repairStatus(t("repair.sending", lang), "work");
      const r = await fetch(`${AGENT}/repair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(job),
      });
      const { jobId } = await r.json();
      await setActiveRepairJob(jobId);
      repairStatus(t("repair.accepted", lang), "work");
      attachedFiles = [];
      const note = $("repairAttached"); if (note) note.textContent = "";
      await pollStatus(jobId);
    } catch {
      repairStatus(t("repair.agentDown", lang), "err");
    }
  });

  $("repairPack")?.addEventListener("click", async () => {
    setStatus(t("repair.packCollecting", lang));
    const key = state.activeProfile;
    const prof = activeProfile();
    const log = await getLog(key);
    const cfg = runtimeCfg(prof);
    const { tab, ready } = await ensureForActiveTab();
    let snapshot: unknown = null;
    let snapErr: string | null = null;
    if (tab.id == null) {
      snapErr = t("repair.noTab", lang);
    } else if (!ready) {
      snapErr = t("status.notInjected", lang);
    } else {
      try { snapshot = await sendToTab(tab.id, { type: "DOM_SNAPSHOT", cfg }); }
      catch (e) { snapErr = (e as Error).message; }
    }
    const counts = log.reduce<Record<string, number>>((a, e) => {
      a[e.level] = (a[e.level] || 0) + 1; return a;
    }, {});
    const pack = {
      _schema: "repair-pack/v1",
      generatedAt: new Date().toISOString(),
      profile: {
        key: prof.key, label: prof.label, urlMatch: prof.urlMatch,
        selectors: {
          postSelector: prof.postSelector, authorSelector: prof.authorSelector,
          textSelector: prof.textSelector, permalinkSelector: prof.permalinkSelector,
          timeSelector: prof.timeSelector,
        },
        buttonTexts: {
          expandTexts: prof.expandTexts, moreCommentsTexts: prof.moreCommentsTexts,
          moreRepliesTexts: prof.moreRepliesTexts, blockedTexts: prof.blockedTexts,
        },
      },
      logSummary: { entries: log.length, ...counts },
      log, domSnapshot: snapshot, domSnapshotError: snapErr,
    };
    downloadJson(pack, `repair_pack_${prof.key}_${Date.now()}.json`);
    setStatus(snapshot
      ? t("repair.packSavedWithSnapshot", lang, { log: log.length })
      : t("repair.packSaved", lang, { log: log.length, err: snapErr || "" }));
  });

  $("autoStart")?.addEventListener("click", async () => {
    if (!activeProfile().lastTestOk &&
        !confirm(t("status.confirmAutoUntested", lang))) {
      switchTab("test");
      return;
    }
    if (!confirmIfRisky()) {
      setStatus(t("status.autoStartCancel", lang));
      return;
    }
    state.profiles[state.activeProfile] = profileFromForm();
    await persist();
    const cfg = runtimeCfg(activeProfile());
    const tab = await activeTab();
    if (tab.id == null) return;
    const r = await send({
      type: "AUTO_START",
      tabId: tab.id,
      cfg,
      cutoff: getVal("cutoff") || null,
      pauseMinMin: parseInt(getVal("pauseMinMin"), 10) || 60,
      pauseMaxMin: parseInt(getVal("pauseMaxMin"), 10) || 120,
      maxSessionsPerDay: parseInt(getVal("maxSessionsPerDay"), 10) || 8,
    });
    setStatus(r?.ok
      ? t("status.autoStarted", lang, { cutoff: getVal("cutoff") || t("status.cutoffUnset", lang) })
      : t("status.autoStartFailed", lang));
  });
  $("autoStop")?.addEventListener("click", async () => {
    const r = await send({ type: "AUTO_STOP" });
    setStatus(r?.ok ? t("status.autoStopped", lang) : t("status.error", lang));
  });

  document.querySelectorAll<HTMLElement>(".tab").forEach((t) =>
    t.addEventListener("click", () => switchTab(t.dataset.tab || "profile")),
  );
  document.querySelectorAll<HTMLElement>(".subtab").forEach((t) =>
    t.addEventListener("click", () => switchAdminSub(t.dataset.subtab || "profiles")),
  );
}

// --- init -------------------------------------------------------------------
async function init(): Promise<void> {
  lang = await getLanguagePreference();
  applyStaticI18n();
  await loadState();
  await detectHost();
  const info = await autoMatchProfile();
  bind();
  fillProfileSelect();
  formFromProfile(activeProfile());
  updateRiskWarning();
  installTooltips();
  await refreshOnboard(info);
  await refreshSiteAccess();
  const pendingJob = await getActiveRepairJob();
  if (pendingJob) switchTab("log");
}

void init();
