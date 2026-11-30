@echo off
setlocal
cd /d "%~dp0"

echo Starting Cookies Reward Center...

if not exist "%~dp0runtime\node.exe" (
  where node >nul 2>nul
  if errorlevel 1 (
    echo.
    echo [ERROR] Node.js 22+ was not found on this computer.
    echo Run "Bundle Node For Flash Drive.bat" before installing, or install Node.js 22+.
    pause
    exit /b 1
  )
)

if not exist "%~dp0Launch Cookies.vbs" (
  echo.
  echo [ERROR] Launch Cookies.vbs is missing from this application folder.
  pause
  exit /b 1
)

wscript.exe "%~dp0Launch Cookies.vbs"
if errorlevel 1 (
  echo.
  echo [ERROR] Could not launch Cookies Reward Center.
  pause
  exit /b 1
)
exit /b 0
