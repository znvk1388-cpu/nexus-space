@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where pythonw.exe >nul 2>&1
if not errorlevel 1 (
    start "" pythonw.exe quick-launcher.pyw
    goto :eof
)
start "" /min python quick-launcher.pyw
