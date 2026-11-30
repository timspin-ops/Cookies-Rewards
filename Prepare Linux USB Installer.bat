@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Prepare Linux USB Installer.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] Could not prepare the Linux USB installer.
  pause
  exit /b 1
)
echo.
pause
