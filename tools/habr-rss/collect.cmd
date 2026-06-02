@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required but was not found on this PC.
  echo Install it from https://nodejs.org then double-click this file again.
  echo.
  pause
  exit /b 1
)

echo Collecting habr articles ^(with full text^)...
echo.
node "collect.mjs" --full --out "habr-articles.json"
if errorlevel 1 (
  echo.
  echo Collection failed - see the messages above.
  pause
  exit /b 1
)

echo.
echo Saved to: "%~dp0habr-articles.json"
echo Run this again any time - it adds new articles and skips duplicates.
echo.
start "" "habr-articles.json"
pause
