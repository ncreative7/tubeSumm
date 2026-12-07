@echo off
chcp 65001 >nul
title tubeSumm local AI setup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-local-ai.ps1" %*
if errorlevel 1 (
  echo.
  echo [!] Setup stopped. Read the message above.
)
echo.
pause
