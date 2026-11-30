@echo off
setlocal
cd /d "%~dp0"
title PMC V13.3.2 - Local Website with Production Firebase
if not exist "dist\production\public\index.html" (echo Production frontend build not found.& exit /b 1)
where python >nul 2>nul || (echo Python is required.& exit /b 1)
echo Serving local V13.3.2 frontend at http://localhost:8000
echo NOTE: This frontend uses production Firebase configuration.
echo Use only the designated test account and clearly-labelled test exams.
cd /d "%~dp0dist\production\public"
start "PMC V13.3.2 Local Browser" http://localhost:8000
python -m http.server 8000 --bind 127.0.0.1
