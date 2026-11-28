@echo off
setlocal
cd /d "%~dp0"

echo Restarting Cookies Reward Center on port 3456...
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3456 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }"
timeout /t 1 /nobreak >nul

wscript.exe "%~dp0Launch Cookies.vbs"
exit /b 0
