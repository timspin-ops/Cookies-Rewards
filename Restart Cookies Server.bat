@echo off
setlocal
cd /d "%~dp0"

echo Restarting Cookies Reward Center on port 3456...
powershell -NoProfile -Command "$serverPids = @(); foreach ($line in (netstat.exe -ano -p tcp)) { if ($line -match '^\s*TCP\s+\S+:3456\s+\S+\s+LISTENING\s+(\d+)\s*$') { $serverPids += [int]$Matches[1] } }; foreach ($processId in ($serverPids | Sort-Object -Unique)) { try { Stop-Process -Id $processId -Force -ErrorAction Stop } catch { Write-Error $_; exit 1 } }"
if errorlevel 1 (
  echo.
  echo [ERROR] Could not stop the Cookies server on port 3456.
  echo Close the server window and try again.
  pause
  exit /b 1
)
powershell -NoProfile -Command "Start-Sleep -Seconds 1"

call "%~dp0Start Cookies Reward Center.bat"
exit /b 0
