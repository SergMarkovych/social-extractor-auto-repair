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

echo Collecting habr articles ^(settings from config.json^)...
echo.
node "collect.mjs"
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
if exist "habr-articles.html" ( start "" "habr-articles.html" ) else ( start "" "habr-articles.json" )
pause
