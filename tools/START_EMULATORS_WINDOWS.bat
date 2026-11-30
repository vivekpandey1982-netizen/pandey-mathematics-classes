@echo off
setlocal
title Pandey Mathematics Classes - Local Test Environment v13.2-hotfix4
echo ============================================================
echo PANDEY MATHEMATICS CLASSES - LOCAL TEST ENVIRONMENT (V13.2 HOTFIX 4 MOBILE LAN TEST)
echo ============================================================
echo Uses only the demo Firebase project and V13.2-specific local ports.
echo Existing V13.1.1 emulator ports and source folders are not changed.
echo No Firebase deployment is performed.
echo.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0START_EMULATORS_WINDOWS.ps1"
set "LAUNCH_RC=%ERRORLEVEL%"
echo.
if "%LAUNCH_RC%"=="0" (echo V13.2 Hotfix 5 Responsive Mobile LAN Test environment is ready.) else (echo Startup failed. Please share logs\launcher.log.)
echo.
pause
exit /b %LAUNCH_RC%
