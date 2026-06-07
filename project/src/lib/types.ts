// ============================================================================
// Shared domain types. Single source of truth for every surface.
// Data shapes (PostRecord export, LogEntry) intentionally preserved 1:1 with
// the v0.4 schemas so the existing analyzer.py keeps working unchanged.
// ============================================================================

/** Names of optional, user-selectable extraction fields (the "field map"). */
export type OptionalFieldName =
  | "ts"
  | "permalink"
  | "authorProfile"
  | "badges"
  | "reactions"
  | "commentCountShown"
  | "edited"
  | "outboundLinks"
  | "hasImage"
  | "shares";

/** Safety/humanity preset names. */
export type HumanityPreset = "paranoid" | "careful" | "fast";

/**
 * A site profile. Everything the collector needs to work on one site lives
 * here — nothing is hardcoded, so a redesign is a settings edit, not a rebuild.
 */
export interface Profile {
  key: string;
  label: string;
  urlMatch: string;
  homeUrl: string;

  // timing / safety
  humanity: HumanityPreset;
  minStep: number;
  maxStep: number;
  readPauseEvery: number;
  readPauseMin: number;
  readPauseMax: number;
  scrollBackChance: number;
  saveEvery: number;
  sessionLimitMin: number;
  staleLimit: number;
  maxEmptyStreak: number;
  maxErrorStreak: number;

  // selectors / button texts
  postSelector: string;
  authorSelector: string;
  textSelector: string;
  permalinkSelector: string;
  timeSelector: string;
  expandTexts: string[];
  moreCommentsTexts: string[];
  moreRepliesTexts: string[];
  blockedTexts: string[];

  // user choices
  fields: Partial<Record<OptionalFieldName, boolean>>;
  lastTestOk?: string; // YYYY-MM-DD

  /** Recurring auto-run schedule for this profile. Disabled by default. */
  schedule?: ScheduleConfig;
}

/**
 * Per-profile recurring schedule. When enabled, the background re-runs this
 * profile's collection on a cadence (every N hours, or daily at a set time).
 * Default for every profile is disabled — nothing runs unless the user opts in.
 */
export interface ScheduleConfig {
  enabled: boolean;
  /** "interval" = every N hours; "daily" = once a day at a given local time. */
  mode: "interval" | "daily";
  /** For mode="interval": hours between runs (e.g. 4 = every 4 hours). */
  everyHours: number;
  /** For mode="daily": local hour 0–23 and minute 0–59 to run at. */
  dailyHour: number;
  dailyMinute: number;
  /** Optional: only run on these weekdays (0=Sun…6=Sat). Empty = every day. */
  days: number[];
  /** Bookkeeping (set by the scheduler, not the user). */
  lastRunAt?: number;
  nextRunAt?: number;
}

/** Runtime config = a Profile plus internal namespacing hints. */
export interface RuntimeConfig extends Profile {
  _key?: string;
  _label?: string;
}

export interface CommentRecord {
  author: string | null;
  text: string;
  depth: number;
  replyTo: string | null;
  authorProfile?: string | null;
  badges?: string[];
  reactions?: number | null;
}

/** A collected post. Exported under schema "generic-extract/v1". */
export interface PostRecord {
  id: string;
  permalink: string | null;
  author: string | null;
  text: string;
  timeLabel: string;
  ts: number | null;
  commentCount: number;
  comments: CommentRecord[];
  scrapedAt: string;
  status: string;
  // optional, only present when enabled in profile.fields
  authorProfile?: string | null;
  badges?: string[] | null;
  reactions?: number | null;
  commentCountShown?: number | null;
  edited?: boolean | null;
  outboundLinks?: string[] | null;
  hasImage?: boolean | null;
  shares?: number | null;
}

export type LogLevel = "error" | "warn" | "info";

export interface LogEntry {
  t: string;
  level: LogLevel;
  where: string;
  msg: string;
  code?: string;
  params?: Record<string, string | number>;
  profile?: string | null;
  url?: string;
  session?: string;
  [extra: string]: unknown;
}

/** Reasons a collection session ends. Terminal ones halt the whole auto-run. */
export type EndReason =
  | "cutoff"
  | "blocked"
  | "session_end"
  | "empty_streak"
  | "error_streak";

export const TERMINAL_REASONS: ReadonlyArray<EndReason> = [
  "cutoff",
  "blocked",
  "empty_streak",
  "error_streak",
];

/** Background scheduler state — persisted, re-hydrated on every SW wake. */
export interface SchedulerState {
  active: boolean;
  tabId: number;
  cfg: RuntimeConfig;
  cutoff: string | null;
  sessionsToday: number;
  sessionsDate: string;
  maxSessionsPerDay: number;
  pauseMinMin: number;
  pauseMaxMin: number;
  startedAt: number;
  lastReason: EndReason | null;
}

/** One field's status in the field-map snapshot. */
export interface FieldMapEntry {
  field: string;
  desc: string;
  core: boolean;
  available: boolean;
  fillRate: number;
  example: string;
  collect: boolean;
}

export interface FieldMapResult {
  ok: boolean;
  postsSampled: number;
  postsOnPage: number;
  fields: FieldMapEntry[];
}

/** One field's suggested selector + its fill rate (% of sample posts matched). */
export interface FieldSuggestion {
  selector: string;
  fill: number;
}

/** A live preview of what the suggested selectors actually extract from one post. */
export interface SelectorSample {
  author: string;
  text: string;
  time: string;
  permalink: string;
}

/** Heuristic selector suggestion for a new/broken site (read-only, non-destructive). */
export interface SelectorSuggestion {
  ok: boolean;
  url: string;
  post: { selector: string; count: number } | null;
  fields: {
    authorSelector: FieldSuggestion | null;
    textSelector: FieldSuggestion | null;
    timeSelector: FieldSuggestion | null;
    permalinkSelector: FieldSuggestion | null;
  };
  sample: SelectorSample | null;
  confidence: number;
  note: string;
}

/**
 * Privacy-safe structural snapshot of the page for remote selector repair.
 * Carries DOM STRUCTURE (tags/classes/role/aria/data-* + href shapes) but
 * NEVER post text, names, or raw URLs — same privacy bar as the log.
 */
export interface DomSnapshot {
  _schema: "dom-snapshot/v1";
  capturedAt: string;
  url: string;
  currentSelectors: {
    postSelector: string;
    authorSelector: string;
    textSelector: string;
    permalinkSelector: string;
    timeSelector: string;
  };
  selectorCounts: Record<string, number>;
  postsOnPage: number;
  skeletons: string[];
}

export interface TestSample {
  index: number;
  author: string;
  textPreview: string;
  timeLabel: string;
  tsParsed: string;
  permalink: string;
  commentsFound: number;
}

export interface TestReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  info: string[];
  samples: TestSample[];
  verdict?: string;
}
