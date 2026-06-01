# fix.ps1 — однокомандный запуск цикла починки в PowerShell.
# Использование:   .\fix.ps1            (берёт свежий пакет из incoming/)
#                  .\fix.ps1 "добавь фичу X"   (запрос фичи словами)
param([string]$Task)
if (-not $Task) {
  $pack = Get-ChildItem -Path "incoming\repair_pack_*.json" -ErrorAction SilentlyContinue |
          Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($pack) { $Task = "почини по пакету incoming\$($pack.Name)" }
  else { $Task = "почини по пакету в incoming/" }
}
Write-Host "→ $Task" -ForegroundColor Cyan
claude $Task
