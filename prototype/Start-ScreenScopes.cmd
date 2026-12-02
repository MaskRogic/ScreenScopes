@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0portable-launch.ps1" --backend=dxgi %*
exit /b %ERRORLEVEL%
