@echo off
REM run-server.bat - keep the Pairly API running on Windows.
REM
REM Double-click to start. The window must stay open; closing it stops the
REM server. For an always-up box use NSSM (see docs/DEPLOY.md).

cd /d "%~dp0.."

REM 0.0.0.0 so phones on the same network can reach it.
set "PAIRLY_HOST=0.0.0.0"
set "PAIRLY_PORT=8787"

echo ============================================
echo  Pairly API
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: node is not on PATH. Install Node 22 or newer.
  pause
  exit /b 1
)

echo Reachable at these addresses:
for /f "tokens=2 delims=:" %%A in ('ipconfig ^| findstr /c:"IPv4 Address"') do (
  echo    http://%%A:8787
)
echo.
echo Use the LAN address above in the iPhone app, NOT 127.0.0.1.
echo Press Ctrl+C to stop.
echo.

node server\index.js

pause
