// ============================================================================
// Collector engine. Encapsulates one content-script's collection state and the
// scroll/expand/parse loop. State is instance fields (explicit) rather than
// module globals. Safety priority #1: slow, randomized, auto-stop on captcha.
// ============================================================================

import type {
  RuntimeConfig,
  PostRecord,
  EndReason,
  OptionalFieldName,
} from "../../lib/types";
import { sleep, rand, Logger } from "../../lib/util";
import { t } from "../../lib/i18n";
import { DEFAULT_CONFIG } from "../../lib/config";
import { loadBuffer, saveBuffer, clearBuffer, sanitize } from "../../lib/storage";
import {
  topLevelPosts,
  getAuthor,
  getText,
  parseTime,
  getComments,
  idFor,
  OPTIONAL_EXTRACTORS,
} from "./parser";
import { looksBlocked } from "./test-runner";

export interface DebugSnapshot {
  sessionGained: number;
  expandClicks: number;
  lastPostAuthor: string | null;
  lastPostPreview: string | null;
  nextActionAt: number | null;
  pageHeight: number;
  postsOnPage: number;
}

export class Collector {
  cfg: RuntimeConfig = { ...DEFAULT_CONFIG };
  running = false;
  autoMode = false;
  endReason: EndReason | null = null;
  lastStatus = "engine.status.ready";

  private cutoffTs: number | null = null;
  private sessionStart = 0;
  private stepCount = 0;
  private collected = new Map<string, PostRecord>();
  private emptyStreak = 0;
  private errorStreak = 0;
  private abortReason: EndReason | null = null;
  private activeKey: string | null = null;

  readonly dbg: DebugSnapshot = {
    sessionGained: 0, expandClicks: 0, lastPostAuthor: null,
    lastPostPreview: null, nextActionAt: null, pageHeight: 0, postsOnPage: 0,
  };

  readonly log: Logger;

  constructor() {
    this.log = new Logger(
      () => this.profileKey(),
      () => this.cfg._label ?? null,
      () => location.href.split("?")[0],
    );
  }

  profileKey(): string {
    return sanitize(this.cfg._key || this.cfg._label || "default");
  }
  get size(): number {
    return this.collected.size;
  }

  applyCfg(cfg: Partial<RuntimeConfig> | undefined): void {
    if (!cfg) return;
    const key = (cfg as RuntimeConfig).key || cfg._key || cfg.label || null;
    this.cfg = { ...this.cfg, ...cfg, _key: key ?? undefined, _label: cfg.label ?? undefined };
    const nk = this.profileKey();
    if (this.activeKey !== null && this.activeKey !== nk) this.collected.clear();
    this.activeKey = nk;
  }

  private bufferBytes = 0;
  async loadBuffer(): Promise<void> {
    try {
      for (const p of await loadBuffer(this.profileKey())) this.collected.set(p.id, p);
      this.bufferBytes = JSON.stringify([...this.collected.values()]).length;
    } catch (e) {
      void this.log.err("loadBuffer", e);
    }
  }
  private async persist(): Promise<void> {
    try {
      const arr = [...this.collected.values()];
      await saveBuffer(this.profileKey(), arr);
      this.bufferBytes = JSON.stringify(arr).length;
    } catch (e) {
      void this.log.err("saveBuffer", e);
    }
  }

  private reportProgress(running: boolean): void {
    chrome.runtime
      .sendMessage({ type: "PROGRESS", count: this.dbg.sessionGained, running })
      .catch(() => {});
  }
  async clear(): Promise<void> {
    this.collected.clear();
    await clearBuffer(this.profileKey());
  }

  // --- gentle expansion ----------------------------------------------------
  private findButtons(root: ParentNode, needles: string[]): Element[] {
    const out: Element[] = [];
    for (const n of root.querySelectorAll('[role="button"], span, div[tabindex], button, a')) {
      const t = ((n as HTMLElement).innerText || "").trim().toLowerCase();
      if (!t || t.length > 60) continue;
      if ((needles || []).some((nd) => nd && t.includes(nd.toLowerCase()))) out.push(n);
    }
    return out;
  }
  private async expandGently(root: Element, needles: string[], maxClicks: number): Promise<void> {
    for (let i = 0; i < maxClicks; i++) {
      if (!this.running) return;
      const b = this.findButtons(root, needles);
      if (!b.length) break;
      try {
        (b[0] as HTMLElement).click();
        this.dbg.expandClicks++;
      } catch {
        /* ignore */
      }
      await sleep(rand(1500, 3500));
      if (looksBlocked(this.cfg)) {
        this.running = false;
        return;
      }
    }
  }

  private want(f: OptionalFieldName): boolean {
    const fields = this.cfg.fields;
    if (fields && Object.prototype.hasOwnProperty.call(fields, f)) return !!fields[f];
    return true;
  }

  /** Returns true if the post was newly added, false to signal stop. */
  private async processPost(a: HTMLElement): Promise<boolean> {
    if (!a.isConnected) return true;
    try {
      await this.expandGently(a, this.cfg.expandTexts, 2);
      await this.expandGently(a, this.cfg.moreCommentsTexts, 3);
      await this.expandGently(a, this.cfg.moreRepliesTexts, 4);
      await this.expandGently(a, this.cfg.expandTexts, 2);
      if (!this.running) return false;

      const parsed = parseTime(a, this.cfg);
      const id = idFor(a, parsed, this.cfg);
      const isNew = !this.collected.has(id);
      const comments = getComments(a, this.cfg);
      const text = getText(a, this.cfg);

      if (!text && !getAuthor(a, this.cfg)) {
        this.emptyStreak++;
        if (this.emptyStreak === 5) {
          void this.log.coded("warn", "processPost", { code: "log.empty_posts_warning" }, {
            postSelector: this.cfg.postSelector,
            textSelector: this.cfg.textSelector,
            authorSelector: this.cfg.authorSelector,
          });
        }
        if (this.cfg.maxEmptyStreak && this.emptyStreak >= this.cfg.maxEmptyStreak) {
          this.abortReason = "empty_streak";
          void this.log.coded("error", "processPost", { code: "log.empty_posts_broken", params: { count: this.emptyStreak } });
          this.running = false;
          return false;
        }
      } else {
        this.emptyStreak = 0;
        this.errorStreak = 0;
      }

      const rec: PostRecord = {
        id,
        permalink: parsed.permalink,
        author: getAuthor(a, this.cfg),
        text,
        timeLabel: parsed.label,
        ts: parsed.ts,
        commentCount: comments.length,
        comments,
        scrapedAt: new Date().toISOString(),
        status: "complete",
      };
      for (const f of Object.keys(OPTIONAL_EXTRACTORS) as OptionalFieldName[]) {
        // ts/permalink are core-ish and always written above as needed; the
        // optional set here mirrors the v0 "want()" gated fields.
        if (f === "ts" || f === "permalink") continue;
        if (this.want(f)) {
          (rec as unknown as Record<string, unknown>)[f] = OPTIONAL_EXTRACTORS[f](a, this.cfg);
        }
      }

      this.collected.set(id, rec);
      this.dbg.lastPostAuthor = rec.author || t("engine.anon_author", "en");
      this.dbg.lastPostPreview = (text || "").slice(0, 60);
      if (this.cutoffTs && parsed.ts && parsed.ts < this.cutoffTs) return false;
      return isNew;
    } catch (e) {
      this.errorStreak++;
      void this.log.err("processPost", e, { errorStreak: this.errorStreak });
      if (this.cfg.maxErrorStreak && this.errorStreak >= this.cfg.maxErrorStreak) {
        this.abortReason = "error_streak";
        void this.log.coded("error", "processPost", { code: "log.error_streak_stop", params: { count: this.errorStreak } });
        this.running = false;
        return false;
      }
      return true;
    }
  }

  async start(cfg: RuntimeConfig, cutoff: string | null, auto: boolean): Promise<void> {
    this.applyCfg(cfg);
    this.cutoffTs = cutoff ? Date.parse(cutoff + "T00:00:00") : null;
    this.autoMode = auto;
    await this.loadBuffer();
    if (!this.running) {
      this.running = true;
      void this.loop();
    }
  }

  stop(): void {
    this.running = false;
  }

  private async loop(): Promise<void> {
    this.sessionStart = Date.now();
    const sessionLimitMs = (this.cfg.sessionLimitMin || 20) * 60 * 1000;
    let stale = 0, lastHeight = 0, newSinceSave = 0;
    this.endReason = null;
    this.emptyStreak = 0; this.errorStreak = 0; this.abortReason = null;
    const startCount = this.collected.size;
    this.dbg.sessionGained = 0; this.dbg.expandClicks = 0;
    void this.log.coded("info", "loop", { code: "log.session_started" }, { auto: this.autoMode, buffered: startCount });
    this.reportProgress(true);

    while (this.running) {
      if (looksBlocked(this.cfg)) {
        this.lastStatus = "engine.status.blocked";
        this.endReason = "blocked";
        void this.log.coded("warn", "loop.blocked", { code: "log.captcha_checkpoint" });
        this.running = false;
        break;
      }
      if (Date.now() - this.sessionStart > sessionLimitMs) {
        this.lastStatus = "engine.status.session_end";
        this.endReason = "session_end";
        this.running = false;
        break;
      }

      let keep = true, sawNew = false;
      try {
        const tlp = topLevelPosts(this.cfg);
        this.dbg.postsOnPage = tlp.length;
        for (const a of tlp) {
          if (!this.running) break;
          const isNew = await this.processPost(a);
          if (isNew === false && this.cutoffTs && !this.abortReason) {
            keep = false;
            this.endReason = "cutoff";
            break;
          }
          if (isNew) {
            sawNew = true;
            newSinceSave++;
            this.dbg.sessionGained++;
            this.reportProgress(true);
          }
        }
      } catch (e) {
        void this.log.err("loop.scan", e);
      }

      if (this.abortReason) {
        this.endReason = this.abortReason;
        this.lastStatus =
          this.abortReason === "empty_streak"
            ? "engine.status.empty_streak"
            : "engine.status.error_streak";
        this.running = false;
        break;
      }
      if (!keep) this.running = false;
      if (newSinceSave >= this.cfg.saveEvery) {
        await this.persist();
        newSinceSave = 0;
      }

      this.stepCount++;
      if (Math.random() < this.cfg.scrollBackChance) {
        window.scrollBy(0, -rand(150, 400));
        await sleep(rand(2000, 4000));
      }
      window.scrollBy(0, window.innerHeight * (0.7 + Math.random() * 0.3));
      const waitMs =
        this.stepCount % this.cfg.readPauseEvery === 0
          ? rand(this.cfg.readPauseMin, this.cfg.readPauseMax)
          : rand(this.cfg.minStep, this.cfg.maxStep);
      this.dbg.nextActionAt = Date.now() + waitMs;
      this.dbg.pageHeight = document.body.scrollHeight;
      await sleep(waitMs);

      const h = document.body.scrollHeight;
      if (h === lastHeight && !sawNew) stale++;
      else {
        stale = 0;
        lastHeight = h;
      }
      if (stale >= this.cfg.staleLimit) {
        this.lastStatus = "engine.status.end_of_feed";
        this.endReason = this.endReason || "session_end";
        this.running = false;
        break;
      }
    }

    await this.persist();
    this.reportProgress(false);
    const gained = this.collected.size - startCount;
    void this.log.coded("info", "loop", { code: "log.session_finished" }, { reason: this.endReason || "session_end", gained, total: this.collected.size });
    if (this.endReason !== "cutoff" && gained === 0) {
      void this.log.coded("warn", "loop", { code: "log.no_new_posts" });
    }
    if (this.autoMode) {
      try {
        await chrome.runtime.sendMessage({
          type: "SESSION_DONE",
          reason: this.endReason || "session_end",
          count: this.collected.size,
        });
      } catch (e) {
        void this.log.err("loop.report", e);
      }
    }
  }

  // --- export --------------------------------------------------------------
  async export(): Promise<void> {
    await this.persist();
    const out = {
      _schema: "generic-extract/v1",
      _meta: {
        profile: this.profileKey(),
        url: location.href.split("?")[0],
        collectedTo: new Date().toISOString(),
        totalPosts: this.collected.size,
      },
      posts: [...this.collected.values()],
    };
    this.downloadJson(out, `extract_${this.profileKey()}_${Date.now()}.json`);
  }

  private downloadJson(obj: unknown, filename: string): void {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  buildDebugState(logTail: unknown[]): Record<string, unknown> {
    const now = Date.now();
    return {
      ok: true,
      running: this.running,
      autoMode: this.autoMode,
      endReason: this.endReason,
      status: this.lastStatus,
      profile: this.profileKey(),
      total: this.collected.size,
      bytes: this.bufferBytes,
      sessionGained: this.dbg.sessionGained,
      expandClicks: this.dbg.expandClicks,
      postsOnPage: this.dbg.postsOnPage,
      pageHeight: this.dbg.pageHeight,
      emptyStreak: this.emptyStreak,
      errorStreak: this.errorStreak,
      maxEmptyStreak: this.cfg.maxEmptyStreak,
      maxErrorStreak: this.cfg.maxErrorStreak,
      nextActionInMs: this.dbg.nextActionAt ? Math.max(0, this.dbg.nextActionAt - now) : null,
      sessionElapsedMs: this.running ? now - this.sessionStart : null,
      sessionLimitMs: (this.cfg.sessionLimitMin || 20) * 60 * 1000,
      lastPostAuthor: this.dbg.lastPostAuthor,
      lastPostPreview: this.dbg.lastPostPreview,
      cutoff: this.cutoffTs ? new Date(this.cutoffTs).toISOString().slice(0, 10) : null,
      logTail,
    };
  }
}
