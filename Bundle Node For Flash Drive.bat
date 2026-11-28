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
copy /Y "%SYS_NODE%" "%~dp0runtime\node.exe" >nul
if errorlevel 1 (
  echo [ERROR] Failed to copy node.exe.
  pause
  exit /b 1
)

echo.
echo [DONE] Portable Node runtime copied to:
echo        %~dp0runtime\node.exe
echo.
echo You can now copy this entire folder onto a USB flash drive.
echo On the shopkeeper's laptop, double-click "Install on Shop Laptop.bat"!
pause
exit /b 0
