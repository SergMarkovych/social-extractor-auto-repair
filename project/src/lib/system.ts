// ============================================================================
// System diagnostics for the admin "System" sub-tab. Gathers version, storage
// usage, data aggregates, scheduler state and environment into one structure.
// Pure data collection — rendering lives in the popup.
// ============================================================================

import type { Profile, SchedulerState } from "./types";
import { SCHEMA_VERSION } from "./storage";
import {
  getProfiles,
  loadBuffer,
  getLog,
  getSchedulerState,
  getBytesInUse,
  getSchemaVersion,
  getAllKeys,
} from "./storage";

export interface SystemMetrics {
  // build / version
  name: string;
  version: string;
  schemaVersionStored: number;
  schemaVersionCurrent: number;
  schemaOk: boolean;
  // storage
  bytesUsed: number;
  quotaBytes: number;
  storagePct: number;
  keyCount: number;
  // data aggregates
  profileCount: number;
  testedCount: number;
  totalPosts: number;
  totalLogEntries: number;
  totalErrors: number;
  totalWarns: number;
  biggestProfile: { label: string; posts: number } | null;
  // scheduler
  scheduler: SchedulerState | null;
  // environment
  browser: string;
  platform: string;
  language: string;
  online: boolean;
  // meta
  generatedAt: string;
}

// chrome.storage.local default quota is ~10 MB (unlimitedStorage not requested)
const LOCAL_QUOTA_BYTES = 10 * 1024 * 1024;

function detectBrowser(): string {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return "Edge";
  if (/OPR\//.test(ua)) return "Opera";
  if (/Brave/.test(ua)) return "Brave";
  if (/Chrome\/(\d+)/.test(ua)) {
    const m = ua.match(/Chrome\/(\d+)/);
    return "Chrome" + (m ? " " + m[1] : "");
  }
  if (/Firefox\/(\d+)/.test(ua)) return "Firefox";
  return "Unknown";
}

export async function collectSystemMetrics(): Promise<SystemMetrics> {
  const manifest = chrome.runtime.getManifest();
  const profiles = await getProfiles();
  const keys = Object.keys(profiles);

  let totalPosts = 0;
  let totalLogEntries = 0;
  let totalErrors = 0;
  let totalWarns = 0;
  let testedCount = 0;
  let biggest: { label: string; posts: number } | null = null;

  for (const k of keys) {
    const p: Profile = profiles[k];
    if (p.lastTestOk) testedCount++;
    let posts = 0;
    try {
      posts = (await loadBuffer(k)).length;
    } catch {
      /* ignore */
    }
    totalPosts += posts;
    if (!biggest || posts > biggest.posts) biggest = { label: p.label || k, posts };
    try {
      const log = await getLog(k);
      totalLogEntries += log.length;
      for (const e of log) {
        if (e.level === "error") totalErrors++;
        else if (e.level === "warn") totalWarns++;
      }
    } catch {
      /* ignore */
    }
  }

  const bytesUsed = await getBytesInUse();
  const storedSchema = await getSchemaVersion();
  const keyCount = (await getAllKeys()).length;

  return {
    name: manifest.name,
    version: manifest.version,
    schemaVersionStored: storedSchema,
    schemaVersionCurrent: SCHEMA_VERSION,
    schemaOk: storedSchema === SCHEMA_VERSION,
    bytesUsed,
    quotaBytes: LOCAL_QUOTA_BYTES,
    storagePct: bytesUsed >= 0 ? Math.min(100, (bytesUsed / LOCAL_QUOTA_BYTES) * 100) : -1,
    keyCount,
    profileCount: keys.length,
    testedCount,
    totalPosts,
    totalLogEntries,
    totalErrors,
    totalWarns,
    biggestProfile: biggest,
    scheduler: await getSchedulerState(),
    browser: detectBrowser(),
    platform: navigator.platform || "—",
    language: navigator.language || "—",
    online: navigator.onLine,
    generatedAt: new Date().toISOString(),
  };
}

export function fmtBytes(n: number): string {
  if (n < 0) return "n/a";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(2) + " MB";
}
