# install-agent.ps1 — set the repair-agent to auto-start on Windows login.
# Run it ONCE from the project folder:   powershell -ExecutionPolicy Bypass -File install-agent.ps1
# After that the agent starts on its own at every login. Nothing else needs to be
# launched by hand — the extension connects to it automatically.

$ErrorActionPreference = "Stop"
$projectDir = $PSScriptRoot
$agent = Join-Path $projectDir "scripts\repair-agent.mjs"

if (-not (Test-Path $agent)) { Write-Error "$agent not found"; exit 1 }

# Check that node and claude are available
$node = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $node) { Write-Error "Node.js not found in PATH. Install Node.js."; exit 1 }
$claude = (Get-Command claude -ErrorAction SilentlyContinue)
if (-not $claude) { Write-Warning "Claude Code (claude) not found in PATH — the agent will start but cannot repair until claude is available." }

# Create a VBS wrapper so the agent window does not stay on screen (background launch).
$startupDir = [Environment]::GetFolderPath("Startup")
$vbs = Join-Path $startupDir "repair-agent.vbs"
$cmd = "node ""$agent"""
@"
' Auto-start repair-agent in the background (no visible window).
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$projectDir"
sh.Run "cmd /c $cmd", 0, False
"@ | Set-Content -Path $vbs -Encoding ASCII

Write-Host "✓ Auto-start installed: $vbs" -ForegroundColor Green
Write-Host "✓ The agent will start on Windows login and listen on localhost:7345." -ForegroundColor Green
Write-Host ""
Write-Host "Start the agent right now (without waiting for a reboot)? [Y/n]" -ForegroundColor Cyan
$ans = Read-Host
if ($ans -ne "n" -and $ans -ne "N") {
  Start-Process wscript.exe -ArgumentList "`"$vbs`""
  Start-Sleep -Seconds 2
  try {
    $r = Invoke-RestMethod -Uri "http://localhost:7345/ping" -TimeoutSec 3
    Write-Host "✓ Agent responds: $($r.agent)" -ForegroundColor Green
  } catch {
    Write-Warning "Agent is not responding yet — check that node works: node `"$agent`""
  }
}
Write-Host ""
Write-Host "Done. Now in the extension: the «Repair» tab → describe the task → «Send»." -ForegroundColor Green
