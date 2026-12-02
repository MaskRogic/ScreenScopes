@echo off
setlocal EnableExtensions EnableDelayedExpansion
if "%~1"=="" (
  powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0prototype\portable-launch.ps1" --backend=dxgi
  exit /b !ERRORLEVEL!
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0prototype\portable-launch.ps1" --backend=dxgi %*
exit /b %ERRORLEVEL%
