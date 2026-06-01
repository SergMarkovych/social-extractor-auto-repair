@echo off
title repair-agent (social-extractor) - localhost:7345
echo Starting repair-agent... keep this window open.
node "%~dp0scripts\repair-agent.mjs"
echo.
echo repair-agent stopped. Press any key to close.
pause >nul
