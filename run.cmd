@echo off
setlocal
cd /d "%~dp0"
node --version >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 24 or newer.
  exit /b 1
)
for /f "tokens=1 delims=." %%v in ('node --version') do set "NODE_MAJOR=%%v"
set "NODE_MAJOR=%NODE_MAJOR:v=%"
if %NODE_MAJOR% LSS 24 (
  echo Node.js 24 or newer is required.
  exit /b 1
)
if not exist "node_modules\qrcode\package.json" (
  echo Installing locked dependencies...
  call npm.cmd ci --omit=dev
  if errorlevel 1 (
    echo Dependency installation failed.
    exit /b 1
  )
)
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul
if not errorlevel 1 (
  echo Port 3000 is already in use. Close the process or set PORT before starting.
  exit /b 1
)
node server.mjs
