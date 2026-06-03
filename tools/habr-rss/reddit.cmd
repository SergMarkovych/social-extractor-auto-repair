@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required from https://nodejs.org
  echo.
  pause
  exit /b 1
)
echo Collecting Reddit posts ^(settings from reddit.config.json^)...
echo.
node "reddit.mjs"
if errorlevel 1 (
  echo.
  echo Collection failed - see the messages above.
  pause
  exit /b 1
)
if exist "reddit-posts.html" ( start "" "reddit-posts.html" ) else ( start "" "reddit-posts.json" )
pause
