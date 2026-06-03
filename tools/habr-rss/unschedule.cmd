@echo off
schtasks /delete /tn "HabrRssCollector" /f
echo.
echo Daily collection disabled.
echo.
pause
