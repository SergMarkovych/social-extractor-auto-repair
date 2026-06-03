@echo off
REM Non-interactive collector run for Task Scheduler: no pause, no window pop-up.
REM Reads config.json like normal; appends a line to collector.log.
cd /d "%~dp0"
echo [%date% %time%] run started >> "collector.log"
node "collect.mjs" >> "collector.log" 2>&1
node "reddit.mjs" >> "collector.log" 2>&1
echo [%date% %time%] run finished >> "collector.log"
