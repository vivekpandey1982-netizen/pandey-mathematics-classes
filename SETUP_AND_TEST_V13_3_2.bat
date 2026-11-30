@echo off
setlocal
title PMC V13.3.2 - Setup and Test

echo.
echo ============================================================
echo   PANDEY MATHEMATICS CLASSES - V13.3.2
echo   Dependency setup and automated tests
echo ============================================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js is not installed or not on PATH.
  echo Install Node.js 22, reopen this window, and run this file again.
  pause
  exit /b 1
)
where npm.cmd >nul 2>nul
if errorlevel 1 (
  echo ERROR: npm.cmd was not found.
  pause
  exit /b 1
)
node -v
npm.cmd -v
echo.
echo [1/3] Installing Cloud Functions dependencies...
pushd "%~dp0functions"
if errorlevel 1 goto :fail
call npm.cmd install
if errorlevel 1 goto :fail_pop
echo.
echo [2/3] Running backend tests...
call npm.cmd test
if errorlevel 1 goto :fail_pop
echo.
echo [3/3] Checking dependency vulnerabilities...
call npm.cmd audit
if errorlevel 1 goto :fail_pop
popd
echo.
echo ============================================================
echo   SUCCESS: setup, tests and npm audit completed.
echo   NO Firebase deployment was performed.
echo ============================================================
pause
exit /b 0

:fail_pop
popd
:fail
echo.
echo SETUP OR VALIDATION FAILED. Read the error above and share it.
echo No Firebase deployment was performed.
pause
exit /b 1
