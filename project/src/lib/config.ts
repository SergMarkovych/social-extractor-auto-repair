// ============================================================================
// Configuration as DATA, not hardcoded logic. Default selectors target the
// current Facebook layout; every value is overridable per profile at runtime.
// ============================================================================

import type { Profile, HumanityPreset, RuntimeConfig, ScheduleConfig } from "./types";

/** Safety presets. "careful" is the default — priority #1 is not getting banned. */
export const HUMANITY_PRESETS: Record<
  HumanityPreset,
  Pick<
    Profile,
    | "minStep"
    | "maxStep"
    | "readPauseEvery"
    | "readPauseMin"
    | "readPauseMax"
    | "scrollBackChance"
    | "sessionLimitMin"
  >
> = {
  paranoid: {
    minStep: 15000, maxStep: 30000,
    readPauseEvery: 4, readPauseMin: 60000, readPauseMax: 180000,
    scrollBackChance: 0.3, sessionLimitMin: 15,
  },
  careful: {
    minStep: 8000, maxStep: 15000,
    readPauseEvery: 6, readPauseMin: 30000, readPauseMax: 90000,
    scrollBackChance: 0.2, sessionLimitMin: 20,
  },
  fast: {
    minStep: 3000, maxStep: 7000,
    readPauseEvery: 10, readPauseMin: 10000, readPauseMax: 30000,
    scrollBackChance: 0.1, sessionLimitMin: 30,
  },
};

/** Baseline collector config, merged under any profile/runtime overrides. */
export const DEFAULT_CONFIG: RuntimeConfig = {
  key: "default",
  label: "default",
  urlMatch: "",
  homeUrl: "",
  humanity: "careful",
  ...HUMANITY_PRESETS.careful,
  saveEvery: 15,
  staleLimit: 4,
  maxEmptyStreak: 15,
  maxErrorStreak: 8,
  postSelector: '[role="article"]',
  authorSelector: "h3 a, h2 a, strong a",
  textSelector: 'div[dir="auto"]',
  permalinkSelector: 'a[href*="/posts/"], a[href*="/permalink/"]',
  timeSelector: 'a[aria-label], abbr[aria-label], [data-tooltip-content]',
  expandTexts: ["see more", "ещё"],
  moreCommentsTexts: ["посмотреть ещё", "view more comment"],
  moreRepliesTexts: ["ответ", "repl"],
  blockedTexts: ["captcha", "security check", "проверка безопасности"],
  fields: {},
  schedule: {
    enabled: false, // off by default for every profile
    mode: "interval",
    everyHours: 4,
    dailyHour: 9,
    dailyMinute: 0,
    days: [],
  },
};

/** A fresh, disabled schedule — used when a profile has none yet. */
export function defaultSchedule(): ScheduleConfig {
  return { enabled: false, mode: "interval", everyHours: 4, dailyHour: 9, dailyMinute: 0, days: [] };
}

/** Per-site selector/button overrides merged over DEFAULT_CONFIG for a new profile. */
type PresetConfig = Partial<
  Pick<
    RuntimeConfig,
    | "postSelector"
    | "authorSelector"
    | "textSelector"
    | "permalinkSelector"
    | "timeSelector"
    | "expandTexts"
    | "moreCommentsTexts"
    | "moreRepliesTexts"
    | "blockedTexts"
  >
>;

export interface SitePreset {
  id: string;
  hostPattern: RegExp;
  config: PresetConfig;
}

/** Known sites. DEFAULT_CONFIG (Facebook) is the baseline; unmatched hosts fall back to it. */
export const SITE_PRESETS: SitePreset[] = [
  {
    id: "habr",
    hostPattern: /(^|\.)habr\.com$/i,
    config: {
      postSelector: "article",
      authorSelector: "a.tm-user-info__username",
      textSelector: ".article-formatted-body",
      permalinkSelector: "a.tm-title__link",
      timeSelector: "time",
      expandTexts: ["читать далее", "read more"],
      moreCommentsTexts: ["комментари", "comment"],
      moreRepliesTexts: ["ответ", "repl"],
      blockedTexts: [],
    },
  },
];

/** Return the preset whose host pattern matches, or null to use DEFAULT_CONFIG. */
export function presetForHost(host: string): SitePreset | null {
  const h = (host || "").replace(/^www\./, "");
  return SITE_PRESETS.find((p) => p.hostPattern.test(h)) ?? null;
}

/** Build a fresh profile for a new site, autofilling host + matching site preset. */
export function makeProfile(label: string, url: string): Profile {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    host = "";
  }
  const key = (label || host || "site").replace(/[^\w.-]/g, "_").toLowerCase();
  const { fields: _ignore, ...rest } = DEFAULT_CONFIG;
  const preset = presetForHost(host);
  return {
    ...rest,
    ...(preset?.config ?? {}),
    key,
    label: label || host || "site",
    urlMatch: host,
    homeUrl: url,
    fields: {},
    schedule: defaultSchedule(),
  };
}

/** Apply a humanity preset to a profile, returning the updated copy. */
export function applyPreset(profile: Profile, preset: HumanityPreset): Profile {
  return { ...profile, humanity: preset, ...HUMANITY_PRESETS[preset] };
}

const FB_DEFAULT_SELECTORS = {
  postSelector: DEFAULT_CONFIG.postSelector,
  authorSelector: DEFAULT_CONFIG.authorSelector,
  textSelector: DEFAULT_CONFIG.textSelector,
  permalinkSelector: DEFAULT_CONFIG.permalinkSelector,
  timeSelector: DEFAULT_CONFIG.timeSelector,
} as const;

function sameTexts(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function healProfileSelectors(profile: Profile): Profile {
  const preset = presetForHost(profile.urlMatch);
  if (!preset) return profile;

  let healed = profile;

  // Full heal: the profile was never customized for this site (all five
  // selectors still the FB defaults) -> adopt the whole preset.
  const selectorsUntouched =
    profile.postSelector === FB_DEFAULT_SELECTORS.postSelector &&
    profile.authorSelector === FB_DEFAULT_SELECTORS.authorSelector &&
    profile.textSelector === FB_DEFAULT_SELECTORS.textSelector &&
    profile.permalinkSelector === FB_DEFAULT_SELECTORS.permalinkSelector &&
    profile.timeSelector === FB_DEFAULT_SELECTORS.timeSelector;
  if (selectorsUntouched) healed = { ...healed, ...preset.config };

  // Independent blockedTexts heal: looksBlocked() substring-matches blockedTexts
  // against the whole page text, so the generic default (["captcha", ...]) false-
  // blocks on sites whose normal content mentions those words (a tech site that
  // discusses captchas). When the preset defines its own blockedTexts and the
  // profile still carries the un-customized default, adopt the preset's value
  // even if the selectors were hand-tuned (so the selector gate above didn't fire).
  if (preset.config.blockedTexts !== undefined &&
      sameTexts(healed.blockedTexts, DEFAULT_CONFIG.blockedTexts)) {
    healed = { ...healed, blockedTexts: preset.config.blockedTexts };
  }

  return healed;
}
