@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PORT=3721"
set "URL=http://127.0.0.1:%PORT%"

netstat -ano | findstr ":%PORT%" | findstr "LISTENING" >nul 2>&1
if errorlevel 1 (
    start "星枢本地服务" /min node --no-warnings server.mjs
    timeout /t 1 /nobreak >nul
)

where msedge.exe >nul 2>&1
if not errorlevel 1 (
    start "" msedge.exe --app=%URL% --window-size=1440,900
    goto :eof
)

if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" (
    start "" "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --app=%URL% --window-size=1440,900
    goto :eof
)

if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" (
    start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --app=%URL% --window-size=1440,900
    goto :eof
)

start "" "%URL%"
