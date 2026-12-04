# Social Extractor (with auto-repair)

[![ci](https://github.com/SergMarkovych/social-extractor-auto-repair/actions/workflows/ci.yml/badge.svg)](https://github.com/SergMarkovych/social-extractor-auto-repair/actions/workflows/ci.yml)

A local Chrome extension (Manifest V3, TypeScript + WXT) plus a Python analyzer for
**personal** collection and offline analysis of posts and comments from social
feeds (Facebook groups by default; other sites can be added per profile). It is
built to be slow and human-like so the account doesn't get blocked, and it has a
built-in "auto-repair" loop: when a site changes its layout, you describe the
problem in the popup and a local agent asks Claude Code to fix the selectors or
code, rebuild, and report back.

> ⚠️ Automated collection violates the Terms of Service of most platforms. This
> project is for personal analysis only, with safe settings, under supervision.
> You are responsible for how you use it.

## What's in this repository

| Path | What it is |
|---|---|
| [`project/`](project/README.md) | The Chrome extension, the Python analyzer, and the auto-repair agent. Start here. |
| [`project/docs/SPEC.md`](project/docs/SPEC.md) | Full product specification and design notes. |
| [`tools/habr-rss/`](tools/habr-rss/README.md) | Stand-alone Node.js scripts that collect habr articles (via RSS) and Reddit posts into a searchable offline reader. |

## Quick start

```bash
cd project
npm install
npm run build        # → .output/chrome-mv3/
```

Then open `chrome://extensions`, turn on "Developer mode", click "Load unpacked",
and select `project/.output/chrome-mv3/`. See [`project/README.md`](project/README.md)
for usage, the analyzer, tests, and the optional auto-repair agent (read its
security note before you install it).

## Requirements

- Node.js 20+ and npm
- Python 3 (for `analyzer/analyzer.py`)
- Optional, for auto-repair: [Claude Code](https://claude.com/claude-code) (`claude` in PATH). The install scripts target Windows.

## License

[MIT](LICENSE)
