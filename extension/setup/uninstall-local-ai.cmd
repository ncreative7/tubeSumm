@echo off
chcp 65001 >nul
title tubeSumm local AI remove
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-local-ai.ps1" -Uninstall %*
echo.
pause
