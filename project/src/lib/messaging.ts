// ============================================================================
// The typed message bus. ALL cross-context communication goes through here.
// Adding a feature = adding one variant to the union; the compiler then forces
// every handler to deal with it. No scattered raw chrome.runtime.sendMessage.
// ============================================================================

import type {
  RuntimeConfig,
  EndReason,
  FieldMapResult,
  TestReport,
  SchedulerState,
  DomSnapshot,
  SelectorSuggestion,
} from "./types";
import type { Language } from "./i18n";

// ---- popup -> content -----------------------------------------------------
export type ContentMessage =
  | { type: "START"; cfg: RuntimeConfig; cutoff: string | null; auto: boolean }
  | { type: "STOP" }
  | { type: "EXPORT" }
  | { type: "STATUS" }
  | { type: "PING" }
  | { type: "TEST"; cfg: RuntimeConfig; lang?: Language }
  | { type: "FIELD_MAP"; cfg: RuntimeConfig; lang?: Language }
  | { type: "SUGGEST" }
  | { type: "DOM_SNAPSHOT"; cfg: RuntimeConfig }
  | { type: "SET_FIELDS"; fields: Record<string, boolean> }
  | { type: "GET_LOG" }
  | { type: "CLEAR_LOG" }
  | { type: "CLEAR" }
  | { type: "DEBUG_STATE" };

// ---- popup/content -> background ------------------------------------------
export type BackgroundMessage =
  | {
      type: "AUTO_START";
      tabId: number;
      cfg: RuntimeConfig;
      cutoff: string | null;
      maxSessionsPerDay?: number;
      pauseMinMin?: number;
      pauseMaxMin?: number;
    }
  | { type: "AUTO_STOP" }
  | {
      type: "OPEN_AND_START";
      key: string;
      tabId: number;
      homeUrl: string;
      cfg: RuntimeConfig;
      cutoff: string | null;
    }
  | { type: "AUTO_STATUS" }
  | { type: "SESSION_DONE"; reason: EndReason; count: number }
  | { type: "PROGRESS"; count: number; running: boolean }
  | { type: "RECONCILE_SCHEDULES" }
  | { type: "ENABLE_SITE"; origin: string; tabId: number };

export type Message = ContentMessage | BackgroundMessage;
export type MessageType = Message["type"];

// ---- response shapes (kept loose where the v0 code was loose) -------------
export interface OkResponse {
  ok: boolean;
  [k: string]: unknown;
}
export interface StatusResponse extends OkResponse {
  count: number;
  running: boolean;
  status: string;
  endReason: EndReason | null;
}
export interface AutoStatusResponse extends OkResponse {
  state: SchedulerState | null;
}

export type ResponseFor<M extends Message> = M extends { type: "TEST" }
  ? TestReport
  : M extends { type: "FIELD_MAP" }
    ? FieldMapResult
    : M extends { type: "SUGGEST" }
      ? SelectorSuggestion
    : M extends { type: "DOM_SNAPSHOT" }
      ? DomSnapshot
      : M extends { type: "STATUS" }
      ? StatusResponse
      : M extends { type: "AUTO_STATUS" }
        ? AutoStatusResponse
        : OkResponse;

/** Send to the extension runtime (background). Typed both ways. */
export function send<M extends Message>(msg: M): Promise<ResponseFor<M>> {
  return chrome.runtime.sendMessage(msg) as Promise<ResponseFor<M>>;
}

/** Send to a specific tab's content script. Typed both ways. */
export function sendToTab<M extends ContentMessage>(
  tabId: number,
  msg: M,
): Promise<ResponseFor<M> | undefined> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, msg, (r) => {
      // swallow "no receiver" errors — caller decides what missing means
      void chrome.runtime.lastError;
      resolve(r as ResponseFor<M> | undefined);
    });
  });
}

const ALL_TYPES = new Set<MessageType>([
  "START", "STOP", "EXPORT", "STATUS", "PING", "TEST", "FIELD_MAP", "SUGGEST", "DOM_SNAPSHOT",
  "SET_FIELDS", "GET_LOG", "CLEAR_LOG", "CLEAR", "DEBUG_STATE",
  "AUTO_START", "AUTO_STOP", "OPEN_AND_START", "AUTO_STATUS", "SESSION_DONE", "PROGRESS",
  "RECONCILE_SCHEDULES", "ENABLE_SITE",
]);

/**
 * Validate an incoming message + sender before acting on it.
 * Rejects messages from web pages and anything not in our union — closes the
 * "unvalidated message from content script" gap flagged in the audit.
 */
export function isTrustedMessage(
  msg: unknown,
  sender: chrome.runtime.MessageSender,
): msg is Message {
  if (sender.id !== chrome.runtime.id) return false; // only our own extension
  if (!msg || typeof msg !== "object") return false;
  const t = (msg as { type?: unknown }).type;
  return typeof t === "string" && ALL_TYPES.has(t as MessageType);
}
