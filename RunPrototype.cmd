@echo off
title Screen Scopes Prototype
echo Starting Screen Scopes prototype...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0prototype\launch.ps1" %*
if errorlevel 1 (
  echo Startup failed. See .cache\prototype-launch-*.log for details.
  pause
)
