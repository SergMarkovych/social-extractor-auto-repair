# install-agent.ps1 — поставить repair-agent на автозапуск при входе в Windows.
# Запусти ОДИН раз из папки project:   powershell -ExecutionPolicy Bypass -File install-agent.ps1
# После этого агент стартует сам при каждом входе в систему. Больше ничего
# запускать руками не нужно — расширение само с ним свяжется.

$ErrorActionPreference = "Stop"
$projectDir = $PSScriptRoot
$agent = Join-Path $projectDir "scripts\repair-agent.mjs"

if (-not (Test-Path $agent)) { Write-Error "Не найден $agent"; exit 1 }

# Проверим, что node и claude доступны
$node = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $node) { Write-Error "Node.js не найден в PATH. Установи Node.js."; exit 1 }
$claude = (Get-Command claude -ErrorAction SilentlyContinue)
if (-not $claude) { Write-Warning "Claude Code (claude) не найден в PATH — агент запустится, но чинить не сможет, пока claude не доступен." }

# Создаём VBS-обёртку, чтобы окно агента не висело на экране (фоновый запуск).
$startupDir = [Environment]::GetFolderPath("Startup")
$vbs = Join-Path $startupDir "repair-agent.vbs"
$cmd = "node ""$agent"""
@"
' Автозапуск repair-agent в фоне (без видимого окна).
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$projectDir"
sh.Run "cmd /c $cmd", 0, False
"@ | Set-Content -Path $vbs -Encoding ASCII

Write-Host "✓ Автозапуск установлен: $vbs" -ForegroundColor Green
Write-Host "✓ Агент будет стартовать при входе в Windows и слушать localhost:7345." -ForegroundColor Green
Write-Host ""
Write-Host "Запустить агент прямо сейчас (не дожидаясь перезагрузки)? [Y/n]" -ForegroundColor Cyan
$ans = Read-Host
if ($ans -ne "n" -and $ans -ne "N") {
  Start-Process wscript.exe -ArgumentList "`"$vbs`""
  Start-Sleep -Seconds 2
  try {
    $r = Invoke-RestMethod -Uri "http://localhost:7345/ping" -TimeoutSec 3
    Write-Host "✓ Агент отвечает: $($r.agent)" -ForegroundColor Green
  } catch {
    Write-Warning "Агент пока не отвечает — проверь, что node работает: node `"$agent`""
  }
}
Write-Host ""
Write-Host "Готово. Теперь в расширении: вкладка «Починка» → опиши задачу → «Отправить»." -ForegroundColor Green
