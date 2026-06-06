// ============================================================================
// Content script entrypoint. Thin adapter: validates messages, delegates to
// the Collector engine and the read-only test-runner. No business logic here.
// ============================================================================

import { defineContentScript } from "wxt/sandbox";
import { isTrustedMessage, type ContentMessage } from "../lib/messaging";
import { getLog, clearLog } from "../lib/storage";
import { Collector } from "../features/collector/engine";
import { runTest, fieldMap, domSnapshot } from "../features/collector/test-runner";
import { suggestSelectors } from "../features/collector/suggest";

export default defineContentScript({
  matches: ["https://www.facebook.com/*", "https://facebook.com/*"],
  runAt: "document_idle",
  main() {
    const w = window as unknown as { __GEN_EXTRACTOR__?: boolean };
    if (w.__GEN_EXTRACTOR__) return;
    w.__GEN_EXTRACTOR__ = true;

    const collector = new Collector();

    window.addEventListener("error", (ev) => {
      if (ev?.message) void collector.log.err("window.onerror", ev.error || ev.message);
    });
    window.addEventListener("unhandledrejection", (ev) => {
      void collector.log.err("unhandledrejection", ev.reason || "promise rejected");
    });

    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!isTrustedMessage(msg, sender)) return false;
      const m = msg as ContentMessage;
      (async () => {
        switch (m.type) {
          case "START":
            await collector.start(m.cfg, m.cutoff, m.auto);
            sendResponse({ ok: true, buffered: collector.size });
            break;
          case "STOP":
            collector.stop();
            await collector.export();
            sendResponse({ ok: true, count: collector.size, status: collector.lastStatus });
            break;
          case "EXPORT":
            await collector.export();
            sendResponse({ ok: true, count: collector.size });
            break;
          case "STATUS":
            sendResponse({
              ok: true,
              count: collector.size,
              running: collector.running,
              status: collector.lastStatus,
              endReason: collector.endReason,
            });
            break;
          case "DEBUG_STATE": {
            const tail = (await getLog(collector.profileKey())).slice(-12);
            sendResponse(collector.buildDebugState(tail));
            break;
          }
          case "PING":
            sendResponse({ ok: true, ready: true });
            break;
          case "TEST":
            collector.applyCfg(m.cfg);
            sendResponse(runTest(collector.cfg, m.lang ?? "en"));
            break;
          case "FIELD_MAP":
            collector.applyCfg(m.cfg);
            sendResponse(fieldMap(collector.cfg, m.lang ?? "en"));
            break;
          case "SUGGEST":
            sendResponse(suggestSelectors());
            break;
          case "DOM_SNAPSHOT":
            collector.applyCfg(m.cfg);
            sendResponse(domSnapshot(collector.cfg));
            break;
          case "SET_FIELDS":
            collector.cfg.fields = m.fields;
            sendResponse({ ok: true });
            break;
          case "GET_LOG": {
            const log = await getLog(collector.profileKey());
            sendResponse({ ok: true, entries: log.length });
            break;
          }
          case "CLEAR_LOG":
            await clearLog(collector.profileKey());
            sendResponse({ ok: true });
            break;
          case "CLEAR":
            await collector.clear();
            sendResponse({ ok: true });
            break;
        }
      })();
      return true; // async response channel
    });
  },
});
