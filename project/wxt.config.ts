import { defineConfig } from "wxt";

// Single source of truth for the manifest. WXT generates MV3 output; never
// hand-edit the build. Permissions are least-privilege: only what the code
// actually calls. host_permissions are scoped to Facebook (the default site);
// new sites are added via optional_host_permissions at runtime, not install.
export default defineConfig({
  srcDir: "src",
  manifest: {
    name: "Generic Social Extractor",
    description:
      "Configurable profile-based collector with auto-resuming sessions. Personal analysis only.",
    version: "1.0.0",
    default_locale: "en",
    permissions: ["storage", "tabs", "alarms", "notifications"],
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
