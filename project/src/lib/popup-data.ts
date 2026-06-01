import { type Language, t } from "./i18n";

const HELP_IDS = [
  "profile", "label", "urlMatch", "humanity", "minStep", "maxStep",
  "readPauseEvery", "scrollBackChance", "readPauseMin", "readPauseMax",
  "saveEvery", "sessionLimitMin", "staleLimit", "maxEmptyStreak",
  "maxErrorStreak", "cutoff", "postSelector", "authorSelector", "textSelector",
  "permalinkSelector", "timeSelector", "expandTexts", "moreCommentsTexts",
  "moreRepliesTexts", "blockedTexts", "pauseMinMin", "pauseMaxMin",
  "maxSessionsPerDay",
] as const;

function helpFor(lang: Language): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of HELP_IDS) out[id] = t("help." + id, lang);
  return out;
}

export const HELP: Record<Language, Record<string, string>> = {
  en: helpFor("en"),
  ru: helpFor("ru"),
};

export interface RiskProfile {
  match: string[];
  label: string;
  items: string[];
}

const RISK_SHAPE: Record<string, { match: string[]; items: number }> = {
  facebook: { match: ["facebook.com"], items: 5 },
  instagram: { match: ["instagram.com"], items: 4 },
  linkedin: { match: ["linkedin.com"], items: 4 },
  twitter: { match: ["twitter.com", "x.com"], items: 3 },
  reddit: { match: ["reddit.com"], items: 3 },
  generic: { match: [], items: 4 },
};

function riskFor(lang: Language): Record<string, RiskProfile> {
  const out: Record<string, RiskProfile> = {};
  for (const [key, shape] of Object.entries(RISK_SHAPE)) {
    const items: string[] = [];
    for (let i = 0; i < shape.items; i++) items.push(t(`risk.${key}.${i}`, lang));
    out[key] = { match: shape.match, label: t("risk.label." + key, lang), items };
  }
  return out;
}

export const RISK: Record<Language, Record<string, RiskProfile>> = {
  en: riskFor("en"),
  ru: riskFor("ru"),
};

export const RISK_NOTE: Record<Language, string> = {
  en: t("risk.note", "en"),
  ru: t("risk.note", "ru"),
};

export function platformForHost(host: string, lang: Language): RiskProfile {
  const table = RISK[lang];
  for (const key of Object.keys(table)) {
    if (table[key].match.some((m) => host.includes(m))) return table[key];
  }
  return table.generic;
}
