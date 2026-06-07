# fix.ps1 — single-command run of the repair loop in PowerShell.
# Usage:   .\fix.ps1            (takes the newest pack from incoming/)
#          .\fix.ps1 "add feature X"   (feature request in words)
param([string]$Task)
if (-not $Task) {
  $pack = Get-ChildItem -Path "incoming\repair_pack_*.json" -ErrorAction SilentlyContinue |
          Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($pack) { $Task = "repair using pack incoming\$($pack.Name)" }
  else { $Task = "repair using the pack in incoming/" }
}
Write-Host "→ $Task" -ForegroundColor Cyan
claude $Task
