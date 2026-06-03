@echo off
setlocal
set "TASK=HabrRssCollector"
set "RUNTIME=%~1"
if "%RUNTIME%"=="" set "RUNTIME=09:00"

schtasks /create /tn "%TASK%" /tr "\"%~dp0run-quiet.cmd\"" /sc daily /st %RUNTIME% /f
if errorlevel 1 (
  echo.
  echo Could not create the scheduled task.
  pause
  exit /b 1
)

echo.
echo Done. "%TASK%" runs daily at %RUNTIME% (while you are logged in) and updates
echo habr-articles.json / habr-articles.html in the background.
echo.
echo - Different time? run from a terminal:  schedule.cmd 18:30
echo - Stop it: double-click unschedule.cmd
echo.
pause
