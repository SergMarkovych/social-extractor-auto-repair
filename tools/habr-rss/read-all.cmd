@echo off
REM Open ONE combined reader across every collected source (offline).
cd /d "%~dp0"
node "view-all.mjs"
if errorlevel 1 (
  echo.
  pause
  exit /b 1
)
start "" "combined.html"
