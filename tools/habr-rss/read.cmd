@echo off
REM Open your collected habr archive instantly (offline, no re-collecting).
cd /d "%~dp0"
if not exist "habr-articles.json" (
  echo No archive yet. Double-click collect.cmd first.
  echo.
  pause
  exit /b 1
)
node "view.mjs"
start "" "habr-articles.html"
