@echo off
setlocal
cd /d "%~dp0"

echo Starting Cookies Reward Center...

set "NODE_BIN="
if exist "%~dp0runtime\node.exe" (
  set "NODE_BIN=%~dp0runtime\node.exe"
) else (
  for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_BIN set "NODE_BIN=%%i"
)

if not defined NODE_BIN (
  echo.
  echo [ERROR] Node.js was not found on this computer.
  echo Please install Node.js 22+ from https://nodejs.org/ or bundle runtime\node.exe.
  pause
  exit /b 1
)

powershell -NoProfile -Command "try { $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', 3456); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
  echo Cookies Reward Center is already running. Opening browser...
  start "" "http://127.0.0.1:3456"
  exit /b 0
)

start "Cookies Reward Center Server" cmd /k "cd /d "%~dp0" && "%NODE_BIN%" server.js"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:3456"
exit /b 0
