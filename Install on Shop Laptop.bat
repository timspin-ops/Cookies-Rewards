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
powershell -NoProfile -Command "Start-Sleep -Seconds 1"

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
  echo Copying portable Node runtime ^(no Node install needed^)...
  if not exist "%DEST%\runtime" mkdir "%DEST%\runtime"
  copy /Y "%SRC%\runtime\node.exe" "%DEST%\runtime\node.exe" >nul
)

if not exist "%DEST%\data\cookies_rewards.sqlite" (
  if exist "%SRC%\data\cookies_rewards.sqlite" (
    echo Copying initial shopkeeper customer database...
    if not exist "%DEST%\data" mkdir "%DEST%\data"
    if exist "%DEST%\data\cookies_rewards.sqlite-wal" del /F /Q "%DEST%\data\cookies_rewards.sqlite-wal" >nul 2>nul
    if exist "%DEST%\data\cookies_rewards.sqlite-shm" del /F /Q "%DEST%\data\cookies_rewards.sqlite-shm" >nul 2>nul
    copy /Y "%SRC%\data\cookies_rewards.sqlite" "%DEST%\data\cookies_rewards.sqlite" >nul
  )
) else (
  echo.
  echo Existing shop database found in %DEST%\data.
  echo   [K] Keep existing live customer data ^(recommended for app updates^)
  echo   [R] Replace with flash drive database ^(backs up existing file first^)
  set "DB_CHOICE="
  set /p DB_CHOICE=Choose [K] Keep or [R] Replace ^(default K^): 
  if /I "%DB_CHOICE%"=="R" (
    if exist "%SRC%\data\cookies_rewards.sqlite" (
      for /f %%t in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "BKP_TS=%%t"
      copy /Y "%DEST%\data\cookies_rewards.sqlite" "%DEST%\data\backup-before-reinstall-%BKP_TS%.sqlite" >nul
      if exist "%DEST%\data\cookies_rewards.sqlite-wal" del /F /Q "%DEST%\data\cookies_rewards.sqlite-wal" >nul 2>nul
      if exist "%DEST%\data\cookies_rewards.sqlite-shm" del /F /Q "%DEST%\data\cookies_rewards.sqlite-shm" >nul 2>nul
      copy /Y "%SRC%\data\cookies_rewards.sqlite" "%DEST%\data\cookies_rewards.sqlite" >nul
      echo Replaced database ^(previous copy saved in %DEST%\data^).
    )
  ) else (
    echo Keeping your existing live customer database!
  )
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
