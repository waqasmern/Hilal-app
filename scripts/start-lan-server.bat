@echo off
setlocal enabledelayedexpansion
title Hilal Wholesaler Shop - LAN Server Launcher

echo ==============================================================
echo      HILAL WHOLESALER SHOP - MULTI-DEVICE LAN SERVER
echo ==============================================================
echo.

cd /d "%~dp0\.."

:: 1. Ensure Windows Firewall allows Port 5000 & 3000 on Private LAN (requires Admin if not yet added)
netsh advfirewall firewall show rule name="Hilal Wholesaler LAN Port 5000" >nul 2>&1
if %errorlevel% neq 0 (
    echo [Info] Adding Windows Firewall rule for Port 5000...
    netsh advfirewall firewall add rule name="Hilal Wholesaler LAN Port 5000" dir=in action=allow protocol=TCP localport=5000 >nul 2>&1
)

:: 2. Check Port 5000 (Express Backend + Static Frontend)
echo [1/2] Checking Express LAN Server (Port 5000)...
netstat -ano | findstr ":5000 " | findstr "LISTENING" >nul
if %errorlevel% equ 0 (
    echo   -^> Server is already running on port 5000.
) else (
    echo   -^> Starting Express LAN Server on port 5000...
    start "Hilal Wholesaler Backend (Port 5000)" cmd /k "node backend/server.js"
    timeout /t 3 /nobreak >nul
)

:: 3. Detect Main PC LAN IPv4 Address
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /R /C:"IPv4 Address.*192\.168\." /C:"IPv4 Address.*10\."') do (
    if not defined SERVER_IP (
        set "RAW_IP=%%a"
        set "SERVER_IP=!RAW_IP: =!"
    )
)
if not defined SERVER_IP set SERVER_IP=192.168.1.100

echo.
echo ==============================================================
echo            LAN SERVER READY FOR MULTI-DEVICE ACCESS
echo ==============================================================
echo   Main Server IP : %SERVER_IP%
echo   Open on Phones / Tablets / Laptops:
echo       http://%SERVER_IP%:5000
echo   API Endpoint   : http://%SERVER_IP%:5000/api
echo.
echo   Note: Keep the Main Desktop App open to enable the
echo         Global Server Printer for LAN devices.
echo ==============================================================
echo.
pause
