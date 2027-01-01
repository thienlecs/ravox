@echo off
setlocal
cd /d "%~dp0"
title RAVOX - Game Server
where node >nul 2>&1 || (echo Can Node.js 22 tro len. & pause & exit /b 1)
if not exist "node_modules\ws\index.js" goto install
if exist "node_modules\@roamhq\wrtc\package.json" goto ready
:install
call npm.cmd install --ignore-scripts --no-audit --no-fund
if not exist "node_modules\ws\index.js" (pause & exit /b 1)
:ready
echo RAVOX  /  Chon mang de mo phong
echo    1. Cung Wi-Fi / LAN
echo    2. Radmin VPN - ban be o xa cung mang Radmin
echo    3. Thu rieng tren PC nay
choice /c 123 /n /m "Chon 1, 2 hoac 3: "
if errorlevel 4 exit /b 1
if errorlevel 3 goto local
if errorlevel 2 goto vpn
if errorlevel 1 goto lan
exit /b 1
:lan
set "mode=--lan"
goto run
:vpn
set "mode=--radmin"
goto run
:local
set "mode="
:run
set "HOST=127.0.0.1"
node server.js %mode%
if errorlevel 1 pause
