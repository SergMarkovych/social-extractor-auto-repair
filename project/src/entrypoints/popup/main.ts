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
} from "../../lib/types";
import { send, sendToTab } from "../../lib/messaging";
import {
  getProfiles,
  setProfiles,
  getActiveProfileKey,
  setActiveProfileKey,
  loadBuffer,
  getLog,
  clearBuffer,
  clearLog,
  sanitize,
} from "../../lib/storage";
import { DEFAULT_CONFIG, HUMANITY_PRESETS, makeProfile, defaultSchedule } from "../../lib/config";
import { HELP, RISK_NOTE, platformForHost } from "../../lib/popup-data";
import { collectSystemMetrics, fmtBytes, type SystemMetrics } from "../../lib/system";

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T | null;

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

function setStatus(text: string): void {
  const el = $("status");
  if (el) el.textContent = text;
}

// --- the default Facebook profile (created on first run) -------------------
function defaultFacebookProfile(): Profile {
  const p = makeProfile("Facebook группа", "https://www.facebook.com/groups");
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
  if (!s.enabled) { el.textContent = "Расписание выключено."; return; }
  const when = s.mode === "interval"
    ? `каждые ${s.everyHours} ч`
    : `ежедневно в ${String(s.dailyHour).padStart(2, "0")}:${String(s.dailyMinute).padStart(2, "0")}`;
  const days = (s.days && s.days.length)
    ? " по дням: " + s.days.map((d) => ["Вс","Пн","Вт","Ср","Чт","Пт","Сб"][d]).join(",")
    : " (каждый день)";
  const next = s.nextRunAt ? ` Следующий: ${new Date(s.nextRunAt).toLocaleString()}.` : "";
  el.textContent = `Включено: ${when}${days}.${next}`;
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
  if (getVal("humanity") === "fast") reasons.push("выбран пресет «Быстрый»");
  if (minStep && minStep < 5000) reasons.push(`задержка ${minStep}мс ниже безопасной (5000)`);
  if (sess && sess > 30) reasons.push(`лимит сессии ${sess} мин велик`);
  if (pauseMin && pauseMin < 30) reasons.push(`пауза между сессиями ${pauseMin} мин мала`);
  if (maxPerDay && maxPerDay > 12) reasons.push(`${maxPerDay} сессий/сутки — много`);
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
  const p = platformForHost(currentHost);
  const lines = [
    `⚠️ ВЫ ОСЛАБЛЯЕТЕ БЕЗОПАСНЫЙ РЕЖИМ (${reasons.join("; ")}).`,
    `Последствия для ${p.label}:`,
    ...p.items.map((i) => "  • " + i),
    "",
    RISK_NOTE,
  ];
  box.textContent = lines.join("\n");
  box.style.display = "block";
}
function confirmIfRisky(): boolean {
  const reasons = isRisky();
  if (!reasons.length) return true;
  const p = platformForHost(currentHost);
  const msg =
    `ВНИМАНИЕ: ослаблен безопасный режим (${reasons.join("; ")}).\n\n` +
    `Возможные последствия для ${p.label}:\n` +
    p.items.map((i) => "• " + i).join("\n") +
    `\n\n${RISK_NOTE}\n\nПродолжить на свой риск?`;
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
    box.textContent = "🆕 Новый сайт. Шаг 1: нажмите «+ новый» вверху — хост подставится сам. Затем вкладка «Тест» → «Старт».";
    box.style.background = "#fff7e6";
    box.style.borderColor = "#ffd591";
    return;
  }

  const parts: string[] = [];
  parts.push(
    info.ambiguous
      ? `🔎 Совпало профилей: ${info.matched}. Активен «${prof.label || state.activeProfile}» (самый точный).`
      : `✅ Профиль «${prof.label || state.activeProfile}» подтянут для этого сайта.`,
  );
  if (!tested) parts.push("▶ Шаг: «Тест» — проверьте селекторы и выберите поля, потом «Старт».");
  else if (!fieldsChosen) parts.push(`▶ Тест пройден ${prof.lastTestOk}. Шаг: отметьте поля (карта полей), затем «Сбор».`);
  else if (bufferCountForActive > 0) parts.push(`▶ Готово. ⚠ В буфере уже ${bufferCountForActive} постов — «Старт» продолжит, «Очистить буфер» начнёт заново.`);
  else parts.push("▶ Готово к сбору. Вкладка «Сбор» → «Старт» или «Старт АВТО».");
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
  for (const [id, text] of Object.entries(HELP)) {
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
  if (!r || (!r.ok && !r.errors)) return "Нет ответа от страницы. Открыта ли она и совпадает ли с профилем?";
  const lines: string[] = [`ВЕРДИКТ: ${r.verdict}`, ""];
  if (r.errors.length) {
    lines.push("❌ ОШИБКИ:");
    r.errors.forEach((e) => lines.push("  • " + e));
    lines.push("");
  }
  if (r.warnings.length) {
    lines.push("⚠️ ПРЕДУПРЕЖДЕНИЯ:");
    r.warnings.forEach((w) => lines.push("  • " + w));
    lines.push("");
  }
  if (r.samples?.length) {
    lines.push("🔍 ПРИМЕРЫ (первые посты):");
    r.samples.forEach((s) => {
      lines.push(`  Пост ${s.index}: автор=${s.author}`);
      lines.push(`    текст: ${s.textPreview}`);
      lines.push(`    дата: ${s.timeLabel} → ${s.tsParsed} | комментариев: ${s.commentsFound}`);
    });
    lines.push("");
  }
  lines.push("ℹ️ ДЕТАЛИ:");
  r.info.forEach((i) => lines.push("  • " + i));
  return lines.join("\n");
}

function renderFieldMap(map: FieldMapResult | undefined): void {
  const box = $("fields");
  if (!box) return;
  box.textContent = "";
  if (!map || !map.fields) {
    box.textContent = "Нет данных. Открыта ли нужная страница?";
    return;
  }
  const hdr = document.createElement("div");
  hdr.className = "fldhdr";
  const span = document.createElement("span");
  span.className = "small";
  span.textContent = `Постов на странице: ${map.postsOnPage}, оценка по ${map.postsSampled}. * = обязательное.`;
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
    meta.textContent = `${f.desc} — пример: ${f.example}`;
    row.appendChild(meta);
    const rate = document.createElement("span");
    rate.className = "rate";
    rate.textContent = f.available ? f.fillRate + "%" : "нет";
    row.appendChild(rate);
    box.appendChild(row);
  });

  const ctrl = document.createElement("div");
  ctrl.className = "fldhdr";
  const refresh = document.createElement("button");
  refresh.textContent = "🔄 Обновить";
  refresh.onclick = runFieldMap;
  const saveSel = document.createElement("button");
  saveSel.textContent = "💾 Сохранить выбор";
  saveSel.onclick = saveFieldSelection;
  ctrl.append(refresh, saveSel);
  box.appendChild(ctrl);
}

async function sendTest(cfg: RuntimeConfig): Promise<TestReport | undefined> {
  const tab = await activeTab();
  return tab.id != null ? sendToTab(tab.id, { type: "TEST", cfg }) : undefined;
}

async function runFieldMap(): Promise<void> {
  state.profiles[state.activeProfile] = profileFromForm();
  const cfg = runtimeCfg(activeProfile());
  setStatus("Сканирую видимые посты…");
  const tab = await activeTab();
  const map = tab.id != null ? await sendToTab(tab.id, { type: "FIELD_MAP", cfg }) : undefined;
  renderFieldMap(map);
  setStatus(map?.fields ? "Карта полей обновлена. Отметьте нужные и сохраните." : "Нет ответа.");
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
  setStatus("Выбор полей сохранён в профиль и применён.");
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
  summary.textContent = `Профилей: ${keys.length} | суммарно постов в буферах: ${totalPosts}`;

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
    cb.title = "Открыть сайт → авто-тест → если ОК, начать сбор";
    const nm = document.createElement("span");
    nm.className = "nm";
    nm.textContent = (p.label || key) + " ";
    const small = document.createElement("small");
    small.textContent = p.urlMatch || "";
    nm.appendChild(small);
    nm.title = "Нажмите, чтобы раскрыть статистику";
    const openBtn = document.createElement("button");
    openBtn.className = "open primary";
    openBtn.textContent = "Открыть ▶";
    head.append(cb, nm, openBtn);
    card.appendChild(head);

    const stats = document.createElement("div");
    stats.className = "stats";
    const fieldsList = p.fields && Object.keys(p.fields).length
      ? Object.keys(p.fields).filter((f) => (p.fields as Record<string, boolean>)[f]).join(", ")
      : "(по умолчанию)";
    // safe DOM: build each line as text
    const addLine = (label: string, value: string) => {
      const div = document.createElement("div");
      const b = document.createElement("b");
      b.textContent = value;
      div.append(document.createTextNode(label + " "), b);
      stats.appendChild(div);
    };
    addLine("Постов в буфере:", String(s.posts));
    addLine("Тест:", p.lastTestOk ? "✅ " + p.lastTestOk : "❌ не пройден");
    addLine("Лог:", `${s.logN} записей (❌ ${s.errors}, ⚠️ ${s.warns})`);
    addLine("Пресет:", `${p.humanity || "—"} | лимит сессии: ${p.sessionLimitMin || "—"} мин`);
    addLine("Поля:", fieldsList);
    addLine("homeUrl:", p.homeUrl || "(не задан)");
    card.appendChild(stats);

    const acts = document.createElement("div");
    acts.className = "acts";
    acts.appendChild(mkBtn("Сделать активным", async () => {
      state.activeProfile = key;
      await persist();
      fillProfileSelect();
      formFromProfile(p);
      updateRiskWarning();
      switchTab("profile");
      await refreshOnboard();
    }));
    acts.appendChild(mkBtn("Экспорт", async () => {
      const tab = await activeTab();
      if (tab.id != null) await sendToTab(tab.id, { type: "EXPORT" });
      setStatus("Экспорт запрошен (нужна открытая вкладка сайта).");
    }));
    acts.appendChild(mkBtn("Очистить буфер", async () => {
      if (!confirm(`Очистить буфер профиля «${p.label || key}» (${s.posts} постов)?`)) return;
      await clearBuffer(key);
      await renderAdmin();
    }, "danger"));
    acts.appendChild(mkBtn("Удалить профиль", async () => {
      if (!confirm(`Удалить профиль «${p.label || key}» вместе с буфером и логом? Необратимо.`)) return;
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

  const build = sysGroup(panel, "Сборка");
  sysRow(build, "Название", m.name);
  sysRow(build, "Версия", "v" + m.version);
  sysRow(
    build,
    "Схема данных",
    `v${m.schemaVersionStored} / v${m.schemaVersionCurrent}`,
    m.schemaOk ? "ok" : "warn",
  );

  const storage = sysGroup(panel, "Хранилище");
  sysRow(storage, "Занято", fmtBytes(m.bytesUsed));
  sysRow(storage, "Квота (≈)", fmtBytes(m.quotaBytes));
  if (m.storagePct >= 0) {
    sysRow(storage, "Использовано", m.storagePct.toFixed(1) + "%", m.storagePct > 80 ? "warn" : undefined);
    const bar = document.createElement("div");
    bar.className = "sysbar";
    const fill = document.createElement("span");
    fill.style.width = m.storagePct.toFixed(1) + "%";
    if (m.storagePct > 80) fill.style.background = "#c0392b";
    bar.appendChild(fill);
    storage.appendChild(bar);
  }
  sysRow(storage, "Ключей в storage", String(m.keyCount));

  const data = sysGroup(panel, "Данные");
  sysRow(data, "Профилей", String(m.profileCount));
  sysRow(data, "Протестировано", `${m.testedCount} / ${m.profileCount}`);
  sysRow(data, "Постов в буферах", String(m.totalPosts));
  if (m.biggestProfile) {
    sysRow(data, "Крупнейший профиль", `${m.biggestProfile.label} (${m.biggestProfile.posts})`);
  }
  sysRow(data, "Записей в логах", String(m.totalLogEntries));
  sysRow(data, "Ошибок / предупр.", `${m.totalErrors} / ${m.totalWarns}`, m.totalErrors > 0 ? "warn" : undefined);

  const sched = sysGroup(panel, "Планировщик (авто-режим)");
  if (m.scheduler) {
    const s = m.scheduler;
    sysRow(sched, "Статус", s.active ? "▶ активен" : "■ остановлен", s.active ? "ok" : undefined);
    sysRow(sched, "Профиль", s.cfg?.label || s.cfg?.key || "—");
    sysRow(sched, "Сессий сегодня", `${s.sessionsToday} / ${s.maxSessionsPerDay}`);
    sysRow(sched, "Пауза между сессиями", `${s.pauseMinMin}–${s.pauseMaxMin} мин`);
    sysRow(sched, "Дата отсечки", s.cutoff || "(не задана)");
    if (s.lastReason) sysRow(sched, "Причина последней остановки", s.lastReason);
    if (s.startedAt) sysRow(sched, "Запущен", new Date(s.startedAt).toLocaleString());
  } else {
    sysRow(sched, "Статус", "не запускался");
  }

  const env = sysGroup(panel, "Окружение");
  sysRow(env, "Браузер", m.browser);
  sysRow(env, "Платформа", m.platform);
  sysRow(env, "Язык", m.language);
  sysRow(env, "Сеть", m.online ? "online" : "offline", m.online ? "ok" : "warn");

  const ctrl = document.createElement("div");
  ctrl.className = "fldhdr";
  const refresh = document.createElement("button");
  refresh.textContent = "🔄 Обновить метрики";
  refresh.onclick = () => void renderSystem();
  ctrl.appendChild(refresh);
  panel.appendChild(ctrl);

  const ts = document.createElement("div");
  ts.className = "small";
  ts.style.marginTop = "6px";
  ts.textContent = "Снято: " + new Date(m.generatedAt).toLocaleTimeString();
  panel.appendChild(ts);
}

async function renderSystem(): Promise<void> {
  const panel = $("systemPanel");
  if (!panel) return;
  panel.textContent = "Собираю метрики…";
  try {
    const m = await collectSystemMetrics();
    renderSystemMetrics(panel, m);
  } catch {
    panel.textContent = "Не удалось собрать метрики.";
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
    setStatus("У профиля не задан homeUrl. Откройте сайт вручную и пересохраните профиль.");
    return;
  }
  const tab = await activeTab();
  if (tab.id != null) await chrome.tabs.update(tab.id, { url: p.homeUrl });
  state.activeProfile = key;
  await persist();
  fillProfileSelect();
  formFromProfile(p);

  if (!startAfter) {
    setStatus("Сайт открыт. Профиль активирован — запустите сбор вручную.");
    return;
  }
  setStatus("Открываю сайт, жду загрузку страницы…");
  if (!(await waitForContentScript())) {
    setStatus("Страница не ответила вовремя. Дождитесь загрузки и запустите вручную.");
    return;
  }
  setStatus("Страница готова. Проверяю селекторы (тест)…");
  const test = await sendTest(runtimeCfg({ ...p, key }));
  if (test?.ok) state.profiles[key].lastTestOk = new Date().toISOString().slice(0, 10);
  else delete state.profiles[key].lastTestOk;
  await persist();

  if (!test?.ok) {
    switchTab("test");
    setStatus("❌ Тест не пройден — сбор не запущен.\n\n" + renderReport(test));
    return;
  }
  if ((p.humanity === "fast" || (p.minStep && p.minStep < 5000)) &&
      !confirm("Тест пройден ✅, но настройки рискованны (быстрый режим/малые задержки). Запустить сбор?")) {
    switchTab("settings");
    setStatus("Тест пройден. Поправьте настройки и запустите вручную на вкладке «Сбор».");
    return;
  }
  setStatus("Тест пройден ✅. Запускаю сбор…");
  const t = await activeTab();
  if (t.id != null) await sendToTab(t.id, { type: "START", cutoff: p.homeUrl ? null : null, cfg: runtimeCfg({ ...p, key }), auto: false });
  setStatus("Сбор идёт. Не закрывайте вкладку.");
}

// --- debug ------------------------------------------------------------------
function fmtMs(ms: number | null): string {
  if (ms == null) return "—";
  const s = Math.round(ms / 1000);
  return s < 60 ? s + "с" : Math.floor(s / 60) + "м " + (s % 60) + "с";
}
function renderDebug(d: Record<string, unknown> | undefined): string {
  if (!d || !d.ok) return "Нет ответа от страницы. Открыта ли нужная вкладка браузера?";
  const g = (k: string) => d[k] as never;
  const L: string[] = [];
  L.push(`СОСТОЯНИЕ: ${d.running ? "▶ идёт сбор" : "■ остановлено"}${d.autoMode ? " (авто)" : ""}`);
  L.push(`статус: ${d.status || "—"}`);
  if (d.endReason) L.push(`причина последней остановки: ${d.endReason}`);
  L.push("", `профиль: ${d.profile}`);
  L.push(`всего в буфере: ${d.total} | за эту сессию: +${d.sessionGained}`);
  L.push(`дата отсечки: ${d.cutoff || "(не задана)"}`, "");
  L.push(`постов на странице сейчас: ${d.postsOnPage}`);
  L.push(`пустых подряд: ${d.emptyStreak ?? 0}/${d.maxEmptyStreak ?? "—"} | ошибок подряд: ${d.errorStreak ?? 0}/${d.maxErrorStreak ?? "—"}`);
  L.push(`кликов «развернуть/ещё»: ${d.expandClicks}`);
  L.push(`высота страницы: ${d.pageHeight}px`);
  L.push(`до следующего шага: ${fmtMs(g("nextActionInMs"))}`);
  if (d.sessionElapsedMs != null) L.push(`сессия идёт: ${fmtMs(g("sessionElapsedMs"))} / лимит ${fmtMs(g("sessionLimitMs"))}`);
  L.push("", `последний пост: ${d.lastPostAuthor || "—"}`);
  if (d.lastPostPreview) L.push(`  «${d.lastPostPreview}…»`);
  L.push("", "── ЛОГ (последние) ──");
  const tail = (d.logTail as { level: string; t: string; where: string; msg: string }[]) || [];
  tail.forEach((e) => {
    const icon = e.level === "error" ? "❌" : e.level === "warn" ? "⚠️" : "·";
    L.push(`${icon} ${(e.t || "").slice(11, 19)} ${e.where}: ${e.msg}`);
  });
  if (!tail.length) L.push("(лог пуст)");
  return L.join("\n");
}
async function pollDebug(): Promise<void> {
  const body = $("debugBody");
  if (!body) return;
  const tab = await activeTab();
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
  if (name === "debug") startDebugPolling();
  else stopDebugPolling();
  if (name === "admin") switchAdminSub("profiles");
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
  $("humanity")?.addEventListener("change", (e) =>
    applyPresetToForm((e.target as HTMLSelectElement).value),
  );
  ["minStep", "maxStep", "sessionLimitMin", "pauseMinMin", "pauseMaxMin", "maxSessionsPerDay"].forEach(
    (id) => $(id)?.addEventListener("input", updateRiskWarning),
  );

  $("newProfile")?.addEventListener("click", async () => {
    const suggested = (currentHost || "site").replace(/[^\w.-]/g, "_") + "_" + Date.now().toString(36).slice(-3);
    const name = prompt("Ключ нового профиля (латиницей, без пробелов):", suggested);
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
    setStatus("Профиль создан. Проверьте имя/URL, сохраните, затем вкладка «Тест».");
  });

  const saveHandler = async () => {
    state.profiles[state.activeProfile] = profileFromForm();
    await persist();
    setStatus("Профиль сохранён: " + state.activeProfile);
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
      ? "Расписание сохранено и активно."
      : "Расписание сохранено (выключено).");
  });

  $("test")?.addEventListener("click", async () => {
    state.profiles[state.activeProfile] = profileFromForm();
    setStatus("Проверяю…");
    const r = await sendTest(runtimeCfg(activeProfile()));
    setStatus(renderReport(r));
    if (r?.ok) state.profiles[state.activeProfile].lastTestOk = new Date().toISOString().slice(0, 10);
    else delete state.profiles[state.activeProfile].lastTestOk;
    await persist();
    await refreshOnboard();
  });
  $("fieldMap")?.addEventListener("click", () => void runFieldMap());

  $("start")?.addEventListener("click", async () => {
    if (!activeProfile().lastTestOk &&
        !confirm("Профиль не тестировался — сбор может быть пустым. Запустить?")) {
      switchTab("test");
      return;
    }
    if (!confirmIfRisky()) {
      setStatus("Запуск отменён. Снизьте настройки для безопасности.");
      return;
    }
    state.profiles[state.activeProfile] = profileFromForm();
    await persist();
    const cfg = runtimeCfg(activeProfile());
    const cutoff = getVal("cutoff") || null;
    const tab = await activeTab();
    const r = tab.id != null ? await sendToTab(tab.id, { type: "START", cutoff, cfg, auto: false }) : undefined;
    setStatus(r?.ok
      ? `Сбор идёт. Профиль: ${cfg.label}. В буфере: ${(r as { buffered?: number }).buffered}. Не закрывайте вкладку.`
      : "Не удалось запустить — открыта ли нужная страница?");
  });

  $("stop")?.addEventListener("click", async () => {
    const tab = await activeTab();
    const r = tab.id != null ? await sendToTab(tab.id, { type: "STOP" }) : undefined;
    setStatus(r?.ok ? `Стоп. Постов: ${(r as { count?: number }).count}.` : "Нет ответа.");
  });
  $("refresh")?.addEventListener("click", async () => {
    const tab = await activeTab();
    const r = tab.id != null ? await sendToTab(tab.id, { type: "STATUS" }) : undefined;
    setStatus(r?.ok ? `${r.running ? "Идёт" : "Стоп"}. Буфер: ${r.count}. ${r.status || ""}` : "Нет ответа.");
  });
  $("export")?.addEventListener("click", async () => {
    const tab = await activeTab();
    const r = tab.id != null ? await sendToTab(tab.id, { type: "EXPORT" }) : undefined;
    setStatus(r?.ok ? `Экспорт сделан. Постов: ${(r as { count?: number }).count}.` : "Нет ответа.");
  });
  $("clear")?.addEventListener("click", async () => {
    const tab = await activeTab();
    const r = tab.id != null ? await sendToTab(tab.id, { type: "CLEAR" }) : undefined;
    setStatus(r?.ok ? "Буфер очищен." : "Ошибка.");
  });

  $("getLog")?.addEventListener("click", async () => {
    const log = await getLog(state.activeProfile);
    const counts = log.reduce<Record<string, number>>((a, e) => { a[e.level] = (a[e.level] || 0) + 1; return a; }, {});
    // download via content script export path is selector-specific; here we
    // just summarize. (Full file export happens from the content surface.)
    setStatus(`Лог: ${log.length} записей (❌ ${counts.error || 0}, ⚠️ ${counts.warn || 0}, · ${counts.info || 0}). Скачивание лога — со вкладки сайта.`);
  });
  $("clearLog")?.addEventListener("click", async () => {
    await clearLog(state.activeProfile);
    setStatus("Лог очищен.");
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
      ? "Приложено: " + attachedFiles.map((f) => f.name).join(", ")
      : "";
  });

  async function pollStatus(jobId: string): Promise<void> {
    for (let i = 0; i < 600; i++) { // up to ~20 min, every 2s
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const r = await fetch(`${AGENT}/status?job=${encodeURIComponent(jobId)}`);
        const s = await r.json();
        if (s.state === "working") {
          repairStatus(`Чиню… ${s.step || ""}`.trim(), "work");
        } else if (s.state === "done") {
          repairStatus("✅ " + (s.verdict || "Готово. Перезагрузи расширение и обнови вкладку сайта."), "ok");
          return;
        } else if (s.state === "error") {
          repairStatus("⚠️ " + (s.verdict || "Не получилось. Подробности в окне агента."), "err");
          return;
        }
      } catch {
        repairStatus("Агент не отвечает. Запущен ли repair-agent на ПК?", "err");
        return;
      }
    }
    repairStatus("Слишком долго — проверь окно агента.", "err");
  }

  $("repairSend")?.addEventListener("click", async () => {
    const msgEl = $("repairMsg") as HTMLTextAreaElement | null;
    const message = (msgEl?.value || "").trim();
    if (!message && !attachedFiles.length) {
      repairStatus("Напишите, что добавить/что не работает, или приложите файл.", "err");
      return;
    }
    repairStatus("Собираю задачу…", "work");

    // Build the same repair pack as before (log + privacy-safe DOM structure),
    // then send it to the local agent together with the user's message + files.
    const key = state.activeProfile;
    const prof = activeProfile();
    const log = await getLog(key);
    const cfg = runtimeCfg(prof);
    const tab = await activeTab();
    let snapshot: unknown = null;
    if (tab.id != null) {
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
      repairStatus("Отправляю агенту…", "work");
      const r = await fetch(`${AGENT}/repair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(job),
      });
      const { jobId } = await r.json();
      repairStatus("Принято. Claude начал работу…", "work");
      attachedFiles = [];
      const note = $("repairAttached"); if (note) note.textContent = "";
      await pollStatus(jobId);
    } catch {
      repairStatus("Не удалось связаться с агентом на localhost:7345. Запущен ли он? (см. repair-agent)", "err");
    }
  });

  $("repairPack")?.addEventListener("click", async () => {
    setStatus("Собираю пакет для починки…");
    const key = state.activeProfile;
    const prof = activeProfile();
    const log = await getLog(key);
    const cfg = runtimeCfg(prof);
    const tab = await activeTab();
    let snapshot: unknown = null;
    let snapErr: string | null = null;
    if (tab.id != null) {
      try { snapshot = await sendToTab(tab.id, { type: "DOM_SNAPSHOT", cfg }); }
      catch (e) { snapErr = (e as Error).message; }
    } else {
      snapErr = "Нет активной вкладки сайта — структура страницы не приложена.";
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
    const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `repair_pack_${prof.key}_${Date.now()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(snapshot
      ? `Пакет сохранён (лог: ${log.length}, структура приложена).`
      : `Пакет сохранён (лог: ${log.length}). ${snapErr || ""}`);
  });

  $("autoStart")?.addEventListener("click", async () => {
    if (!activeProfile().lastTestOk &&
        !confirm("Профиль не тестировался — авто-режим может часами собирать впустую. Запустить АВТО?")) {
      switchTab("test");
      return;
    }
    if (!confirmIfRisky()) {
      setStatus("Авто-запуск отменён. Снизьте настройки.");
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
      ? `АВТО запущен. Держите вкладку открытой. Соберёт до даты ${getVal("cutoff") || "(не задана!)"}.`
      : "Не удалось запустить авто-режим.");
  });
  $("autoStop")?.addEventListener("click", async () => {
    const r = await send({ type: "AUTO_STOP" });
    setStatus(r?.ok ? "Авто-режим остановлен." : "Ошибка.");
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
  await loadState();
  await detectHost();
  const info = await autoMatchProfile();
  bind();
  fillProfileSelect();
  formFromProfile(activeProfile());
  updateRiskWarning();
  installTooltips();
  await refreshOnboard(info);
}

void init();
