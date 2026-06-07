// ============================================================================
// Typed storage repository. Wraps chrome.storage.local so no surface touches
// raw keys directly. Owns the schema version and the migration path — present
// from day one even though there are no live users yet, because retrofitting
// migrations after the first release is the top cause of post-update breakage.
// ============================================================================

import type {
  Profile,
  PostRecord,
  LogEntry,
  SchedulerState,
} from "./types";
import { type Language } from "./i18n";

export const SCHEMA_VERSION = 2;

// --- key helpers (namespaced per profile) ----------------------------------
const K = {
  schemaVersion: "schemaVersion",
  profiles: "profiles",
  activeProfile: "activeProfile",
  scheduler: "scheduler_state",
  language: "language_pref",
  repairJob: "active_repair_job",
  buffer: (key: string) => `extract_buffer__${sanitize(key)}`,
  log: (key: string) => `extract_log__${sanitize(key)}`,
} as const;

/** Deterministic short hash (FNV-1a, base36) — disambiguates lossy sanitize. */
function shortHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 6);
}

/**
 * Filesystem/key-safe form of a profile key. JS \w is ASCII-only, so a naive
 * replace collapses any non-ASCII (e.g. Cyrillic "Хабр") or special-char key to
 * the same string, making distinct profiles silently share a buffer. When the
 * replacement is LOSSY we append a short hash of the original to keep namespaces
 * distinct; already-safe keys are returned unchanged (so existing ASCII buffers
 * keep their namespace — no migration needed for the common case).
 */
export function sanitize(key: string): string {
  const k = String(key || "default");
  const safe = k.replace(/[^\w.-]/g, "_");
  return safe === k ? safe : `${safe}-${shortHash(k)}`;
}

const LOG_RING = 500;

// --- migrations -------------------------------------------------------------
/**
 * Bring storage up to the current schema version. Each step upgrades from
 * exactly one version to the next, so future versions just append a case.
 * Idempotent and safe to run on every startup.
 */
export async function migrate(): Promise<void> {
  const got = await chrome.storage.local.get(K.schemaVersion);
  let v: number = typeof got[K.schemaVersion] === "number" ? got[K.schemaVersion] : 0;

  if (v === 0) {
    // v0 -> v1: stamp the version. v0 data (from the unversioned 0.4 prototype)
    // is already shape-compatible with v1, so nothing structural to change.
    await chrome.storage.local.set({ [K.schemaVersion]: 1 });
    v = 1;
  }

  if (v === 1) {
    // v1 -> v2: give every existing profile a default (disabled) schedule, so
    // the recurring scheduler and UI always have a concrete object to bind to.
    const g = await chrome.storage.local.get(K.profiles);
    const profiles = (g[K.profiles] as Record<string, Profile>) || {};
    let changed = false;
    for (const key of Object.keys(profiles)) {
      // Guard corrupt storage: a non-object entry must not crash the whole
      // migration (and the SW cold-start that runs it).
      if (!profiles[key] || typeof profiles[key] !== "object") continue;
      if (!profiles[key].schedule) {
        profiles[key].schedule = {
          enabled: false, mode: "interval", everyHours: 4,
          dailyHour: 9, dailyMinute: 0, days: [],
        };
        changed = true;
      }
    }
    if (changed) await chrome.storage.local.set({ [K.profiles]: profiles });
    await chrome.storage.local.set({ [K.schemaVersion]: 2 });
    v = 2;
  }

  // future: if (v === 2) { ...upgrade to 3...; v = 3; }

  if (v !== SCHEMA_VERSION) {
    await chrome.storage.local.set({ [K.schemaVersion]: SCHEMA_VERSION });
  }
}

// --- profiles ---------------------------------------------------------------
export async function getProfiles(): Promise<Record<string, Profile>> {
  const g = await chrome.storage.local.get(K.profiles);
  return (g[K.profiles] as Record<string, Profile>) || {};
}

export async function setProfiles(profiles: Record<string, Profile>): Promise<void> {
  await chrome.storage.local.set({ [K.profiles]: profiles });
}

export async function getActiveProfileKey(): Promise<string | null> {
  const g = await chrome.storage.local.get(K.activeProfile);
  return (g[K.activeProfile] as string) ?? null;
}

export async function setActiveProfileKey(key: string): Promise<void> {
  await chrome.storage.local.set({ [K.activeProfile]: key });
}

// --- post buffer (per profile) ---------------------------------------------
export async function loadBuffer(profileKey: string): Promise<PostRecord[]> {
  const g = await chrome.storage.local.get(K.buffer(profileKey));
  return (g[K.buffer(profileKey)] as PostRecord[]) || [];
}

export async function saveBuffer(profileKey: string, posts: PostRecord[]): Promise<void> {
  await chrome.storage.local.set({ [K.buffer(profileKey)]: posts });
}

export async function clearBuffer(profileKey: string): Promise<void> {
  await chrome.storage.local.remove(K.buffer(profileKey));
}

// --- export envelope (single source of truth for the file shape) -----------
export interface GenericExtract {
  _schema: "generic-extract/v1";
  _meta: { profile: string; url: string; collectedTo: string; totalPosts: number };
  posts: PostRecord[];
}

/**
 * Build the generic-extract/v1 envelope. Shared by the content-script engine
 * (live in-memory buffer) and the popup's offline export (persisted buffer) so
 * the file shape can never drift between the two paths.
 */
export function buildExtract(profileKey: string, posts: PostRecord[], url: string): GenericExtract {
  return {
    _schema: "generic-extract/v1",
    _meta: {
      profile: sanitize(profileKey),
      url,
      collectedTo: new Date().toISOString(),
      totalPosts: posts.length,
    },
    posts,
  };
}

/** Flat columns for the CSV export — scalar post fields, in a stable order. */
const CSV_COLS = [
  "id", "author", "text", "timeLabel", "ts", "permalink", "commentCount", "scrapedAt",
] as const;

/** RFC-4180 cell escaping: quote + double internal quotes when needed. */
function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Render the persisted buffer as a flat CSV table (header + one row per post). */
export function buildCsv(posts: PostRecord[]): string {
  const head = CSV_COLS.join(",");
  const rows = posts.map((p) =>
    CSV_COLS.map((c) => csvCell((p as unknown as Record<string, unknown>)[c])).join(","),
  );
  return [head, ...rows].join("\r\n");
}

// --- log (per profile, ring buffer) ----------------------------------------
export async function appendLog(profileKey: string, entry: LogEntry): Promise<void> {
  const key = K.log(profileKey);
  const g = await chrome.storage.local.get(key);
  const arr = (g[key] as LogEntry[]) || [];
  arr.push(entry);
  if (arr.length > LOG_RING) arr.splice(0, arr.length - LOG_RING);
  await chrome.storage.local.set({ [key]: arr });
}

export async function getLog(profileKey: string): Promise<LogEntry[]> {
  const g = await chrome.storage.local.get(K.log(profileKey));
  return (g[K.log(profileKey)] as LogEntry[]) || [];
}

export async function clearLog(profileKey: string): Promise<void> {
  await chrome.storage.local.remove(K.log(profileKey));
}

// --- scheduler state --------------------------------------------------------
export async function getSchedulerState(): Promise<SchedulerState | null> {
  const g = await chrome.storage.local.get(K.scheduler);
  return (g[K.scheduler] as SchedulerState) ?? null;
}

export async function setSchedulerState(state: SchedulerState): Promise<void> {
  await chrome.storage.local.set({ [K.scheduler]: state });
}

// --- language preference (global, not per-profile) -------------------------
// English-only: a single locale, so the preference is constant. Kept as
// functions so callers (and any future locale) need no change.
export async function getLanguagePreference(): Promise<Language> {
  return "en";
}

export async function setLanguagePreference(_lang: Language): Promise<void> {
  /* no-op: single locale */
}

// --- active repair job (global, survives popup close/reopen) ----------------
export async function getActiveRepairJob(): Promise<string | null> {
  const g = await chrome.storage.local.get(K.repairJob);
  const v = g[K.repairJob];
  return typeof v === "string" && v ? v : null;
}

export async function setActiveRepairJob(id: string | null): Promise<void> {
  if (id) await chrome.storage.local.set({ [K.repairJob]: id });
  else await chrome.storage.local.remove(K.repairJob);
}

export const storageKeys = K;

// --- diagnostics ------------------------------------------------------------
/** Total bytes used by the extension in chrome.storage.local. */
export async function getBytesInUse(): Promise<number> {
  try {
    return await chrome.storage.local.getBytesInUse(null);
  } catch {
    return -1; // not supported / unavailable
  }
}

/** Current stored schema version (0 if never migrated). */
export async function getSchemaVersion(): Promise<number> {
  const g = await chrome.storage.local.get(K.schemaVersion);
  return typeof g[K.schemaVersion] === "number" ? (g[K.schemaVersion] as number) : 0;
}

/** Count of all top-level keys currently in storage. */
export async function getAllKeys(): Promise<string[]> {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all);
}
