@echo off
REM start-pairly.bat - run the server and publish it, in one window.
REM
REM Double-click this. It starts the API, opens a public https tunnel, and prints
REM the URL to type into the iPhone app. Closing the window stops both.
REM
REM A tunnel is used because the phone is often not on the same network as this
REM computer (or a firewall here cannot be changed), in which case a LAN IP never
REM works and the app looks broken while the login is actually fine.
setlocal enabledelayedexpansion

cd /d "%~dp0.."

set "PAIRLY_HOST=0.0.0.0"
set "PAIRLY_PORT=8787"

echo ============================================================
echo   Pairly
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js is not installed or not on PATH.
  echo        Install Node 22+ from https://nodejs.org
  pause
  exit /b 1
)

echo [1/3] starting the API server...
start "Pairly API" /min cmd /c "node server\index.js"
timeout /t 4 /nobreak >nul

echo [2/3] checking it answers...
node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>r.json()).then(j=>{console.log('    server ok, users='+j.users)}).catch(e=>{console.log('    SERVER NOT RESPONDING: '+e.message)})"
timeout /t 3 /nobreak >nul

echo.
echo [3/3] opening a public tunnel...
echo.
echo   ------------------------------------------------------------
REM The binary is not committed (53 MB), so fetch it on first run.
if not exist "deploy\tunnel\cloudflared.exe" (
  echo   cloudflared not found, downloading it now ^(~53 MB, one time^)...
  node deploy\ensure-cloudflared.mjs
)

if exist "deploy\tunnel\cloudflared.exe" (
  node deploy\tunnel.mjs --write
) else (
  echo   no cloudflared, so no public URL can be created.
  echo.
  echo   Options:
  echo     1. run: node deploy\ensure-cloudflared.mjs
  echo     2. or use a LAN address below if the phone is on the same wifi
)
echo.
echo   ------------------------------------------------------------
echo.
echo Local addresses:
for /f "tokens=2 delims=:" %%A in ('ipconfig ^| findstr /c:"IPv4 Address"') do (
  echo    http://%%A:8787
)
echo.
echo Give the https URL above to the iPhone app's Server field.
echo Keep this window open. Ctrl+C or closing it stops everything.
echo.

pause
