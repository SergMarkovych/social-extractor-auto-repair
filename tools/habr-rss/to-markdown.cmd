@echo off
REM Export your collected archive to Markdown files (one per article).
cd /d "%~dp0"
if not exist "habr-articles.json" (
  echo No archive yet. Double-click collect.cmd first.
  echo.
  pause
  exit /b 1
)
node "export-md.mjs"
start "" "markdown"
echo.
pause
