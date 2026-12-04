# incoming/ — auto-repair working folder

The local agent (`scripts/repair-agent.mjs`) keeps repair jobs and verdicts here.
Everything in this folder except this README is git-ignored: it can contain page
structure snapshots and logs.

## Main mode — through the extension (you don't need to put anything here)
1. Install the agent once: `powershell -ExecutionPolicy Bypass -File install-agent.ps1`
2. In the extension → the **Repair** tab → describe the task → "🚀 Send for repair".
3. The agent creates `<jobId>/job.json` here (plus attached files), runs
   Claude Code, writes `verdict_<jobId>.txt`, and returns the status to the popup.

## Fallback mode — manual (if you don't use the agent)
1. In the extension → Repair → "Advanced" → "🛠 Save a repair pack".
2. Put the downloaded `repair_pack_*.json` here.
3. In PowerShell, from the `project` folder:
   ```powershell
   claude "fix using the pack in incoming/"
   ```
Claude reads CLAUDE.md, makes a diagnosis (`analyzer.py --pack`), fixes the issue,
runs the smoke gate, and returns a verdict.
