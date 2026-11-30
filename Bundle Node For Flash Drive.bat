@echo off
setlocal
cd /d "%~dp0"

echo Preparing portable runtime for USB flash drive delivery...
for /f "delims=" %%i in ('where node 2^>nul') do set "SYS_NODE=%%i" & goto :found_node
echo [ERROR] Could not find node.exe on this computer.
pause
exit /b 1

:found_node
if not exist "%~dp0runtime" mkdir "%~dp0runtime"
set "RUNTIME_NODE=%~dp0runtime\node.exe"
if exist "%RUNTIME_NODE%" (
  echo A portable Node.js runtime is already bundled. Checking it without overwriting...
  "%RUNTIME_NODE%" -e "if (Number(process.versions.node.split('.')[0]) < 22) process.exit(1); require('node:sqlite')" >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] The existing runtime cannot be used or is older than Node.js 22.
    echo Close Cookies Reward Center before replacing runtime\node.exe.
    pause
    exit /b 1
  )
  echo [DONE] Existing portable Node.js runtime is valid; leaving it in place.
  goto :complete
)

copy "%SYS_NODE%" "%RUNTIME_NODE%" >nul
if errorlevel 1 (
  echo [ERROR] Failed to copy node.exe.
  pause
  exit /b 1
)

"%RUNTIME_NODE%" -e "if (Number(process.versions.node.split('.')[0]) < 22) process.exit(1); require('node:sqlite')" >nul 2>nul
if errorlevel 1 (
  echo [ERROR] The copied runtime must be Node.js 22 or newer and include node:sqlite.
  pause
  exit /b 1
)

:complete
echo.
echo [DONE] Portable Node runtime is ready at:
echo        %RUNTIME_NODE%
echo.
echo You can now copy this entire folder onto a USB flash drive.
echo On the shopkeeper's laptop, double-click "Install on Shop Laptop.bat"!
pause
exit /b 0
