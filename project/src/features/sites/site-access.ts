// ============================================================================
// Runtime per-site content-script injection. The static Facebook content
// script ships in the manifest; every other site is opt-in: the user grants
// the optional host permission via a popup gesture, then the background both
// registers a dynamic content script (so future loads of that origin get it)
// and injects it into the current tab immediately (so Test works without a
// manual reload). The content.ts __GEN_EXTRACTOR__ guard makes the two paths
// idempotent if they ever overlap.
// ============================================================================

const CONTENT_JS = "content-scripts/content.js";

const STATIC_HOSTS = ["www.facebook.com", "facebook.com"];

export function idFor(origin: string): string {
  const host = hostOf(origin);
  return `site:${host}`;
}

function hostOf(origin: string): string {
  const m = origin.match(/^https?:\/\/([^/*]+)/i);
  return (m ? m[1] : origin).toLowerCase();
}

function isStaticOrLocal(origin: string): boolean {
  const host = hostOf(origin);
  if (STATIC_HOSTS.includes(host)) return true;
  if (host === "localhost" || host.startsWith("localhost:")) return true;
  if (host === "127.0.0.1" || host.startsWith("127.0.0.1:")) return true;
  return false;
}

export async function registerForOrigin(origin: string): Promise<void> {
  const id = idFor(origin);
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    if (existing.length) {
      await chrome.scripting.updateContentScripts([
        { id, matches: [origin], js: [CONTENT_JS], runAt: "document_idle" },
      ]);
      return;
    }
    await chrome.scripting.registerContentScripts([
      { id, matches: [origin], js: [CONTENT_JS], runAt: "document_idle" },
    ]);
  } catch {
    // Duplicate-id races (parallel reconcile + enable) and unsupported-origin
    // errors are non-fatal — the static script and executeScript still cover
    // the live tab.
  }
}

export async function injectNow(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [CONTENT_JS] });
  } catch {
    // Some tabs (chrome://, the web store, PDFs) refuse injection — caller's
    // readiness check surfaces the failure to the user.
  }
}

export async function reconcileRegistrations(): Promise<void> {
  let perms: chrome.permissions.Permissions;
  try {
    perms = await chrome.permissions.getAll();
  } catch {
    return;
  }
  const origins = perms.origins || [];
  for (const origin of origins) {
    if (!/^https:\/\//i.test(origin)) continue;
    if (isStaticOrLocal(origin)) continue;
    await registerForOrigin(origin);
  }
}
