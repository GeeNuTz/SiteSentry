@echo off
REM Double-click on Windows. Starts the dashboard and opens the browser.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ is required: https://nodejs.org
  pause
  exit /b 1
)
node watcher\serve.mjs --open
pause
