import { defineConfig } from "wxt";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

// Single source of truth for the manifest. WXT generates MV3 output; never
// hand-edit the build. Permissions are least-privilege: only what the code
// actually calls. host_permissions are scoped to Facebook (the default site);
// new sites are granted at runtime via optional_host_permissions plus the
// "scripting" permission — the background registers + injects a content script
// per granted origin on user consent (see features/sites/site-access.ts).
//
// version: patch is the git commit count so it auto-bumps on every commit and
// is verifiable per reload; major.minor stay literal. Safe fallback to "1" when
// git is unavailable (no repo, no git binary) so the build never breaks.
const patch = (() => {
  try {
    return execSync("git rev-list --count HEAD", {
      cwd: dirname(fileURLToPath(import.meta.url)),
    })
      .toString()
      .trim();
  } catch {
    return "1";
  }
})();

export default defineConfig({
  srcDir: "src",
  manifest: {
    name: "Generic Social Extractor",
    description:
      "Configurable profile-based collector with auto-resuming sessions. Personal analysis only.",
    version: `1.1.${patch}`,
    default_locale: "en",
    permissions: ["storage", "tabs", "alarms", "notifications", "scripting"],
    host_permissions: [
      "https://www.facebook.com/*",
      "https://facebook.com/*",
      "http://localhost:7345/*",
    ],
    optional_host_permissions: ["https://*/*"],
    icons: {
      16: "icon/16.png",
      32: "icon/32.png",
      48: "icon/48.png",
      128: "icon/128.png",
    },
  },
});
