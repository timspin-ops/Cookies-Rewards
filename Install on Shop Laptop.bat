@echo off
setlocal
set "SRC=%~dp0"
if "%SRC:~-1%"=="\" set "SRC=%SRC:~0,-1%"
set "DEST=C:\CookiesRewardCenter"

echo ========================================================
echo   Installing Cookies Reward Center to %DEST%
echo ========================================================
echo.

if not exist "%DEST%" mkdir "%DEST%"

echo Stopping any currently running Cookies server...
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3456 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }"

echo Copying application files...
copy /Y "%SRC%\server.js" "%DEST%\server.js" >nul
copy /Y "%SRC%\package.json" "%DEST%\package.json" >nul
copy /Y "%SRC%\Start Cookies Reward Center.bat" "%DEST%\Start Cookies Reward Center.bat" >nul
copy /Y "%SRC%\Restart Cookies Server.bat" "%DEST%\Restart Cookies Server.bat" >nul
copy /Y "%SRC%\Launch Cookies.vbs" "%DEST%\Launch Cookies.vbs" >nul
if exist "%SRC%\README.md" copy /Y "%SRC%\README.md" "%DEST%\README.md" >nul

robocopy "%SRC%\lib" "%DEST%\lib" /E /NFL /NDL /NJH /NJS >nul
robocopy "%SRC%\public" "%DEST%\public" /E /NFL /NDL /NJH /NJS >nul

if exist "%SRC%\runtime\node.exe" (
  echo Copying portable Node runtime (no Node install needed)...
  robocopy "%SRC%\runtime" "%DEST%\runtime" /E /NFL /NDL /NJH /NJS >nul
)

if not exist "%DEST%\data\cookies_rewards.sqlite" (
  if exist "%SRC%\data\cookies_rewards.sqlite" (
    echo Copying initial database...
    if not exist "%DEST%\data" mkdir "%DEST%\data"
    copy /Y "%SRC%\data\cookies_rewards.sqlite" "%DEST%\data\cookies_rewards.sqlite" >nul
  )
) else (
  echo Existing shop database found in %DEST%\data - keeping your live customer data!
)

echo Creating Desktop Icon ("Cookies Reward Center")...
powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $desktop = [Environment]::GetFolderPath('Desktop'); $s = $ws.CreateShortcut((Join-Path $desktop 'Cookies Reward Center.lnk')); $s.TargetPath = 'wscript.exe'; $s.Arguments = '\"C:\CookiesRewardCenter\Launch Cookies.vbs\"'; $s.WorkingDirectory = 'C:\CookiesRewardCenter'; $s.IconLocation = 'C:\CookiesRewardCenter\public\assets\cookies-icon.ico,0'; $s.Description = 'Open Cookies Reward Center'; $s.Save()"

echo.
echo ========================================================
echo   Installation Complete!
echo   Look for "Cookies Reward Center" on your Desktop.
echo ========================================================
echo.
echo Opening Cookies Reward Center now...
call "%DEST%\Start Cookies Reward Center.bat"
timeout /t 2 /nobreak >nul
exit /b 0
