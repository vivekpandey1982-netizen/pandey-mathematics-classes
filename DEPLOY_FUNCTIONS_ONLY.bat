@echo off
setlocal
cd /d "%~dp0"
title PMC V13.3.2 - Functions Only Deployment
echo ======================================================
echo PMC V13.3.2 - TEN CORE CLOUD FUNCTIONS ONLY
echo Project: pandey-mathematics-classes
echo Region: asia-south2
echo ======================================================
echo This script deploys ONLY the ten named core CBT and lifecycle functions listed below.
echo The four Admin re-evaluation functions are deployed separately.
echo It will NOT deploy Hosting, Firestore rules, or indexes.
echo.
where node >nul 2>nul || (echo Node.js 22 is required.& exit /b 1)
where npm.cmd >nul 2>nul || (echo npm.cmd not found.& exit /b 1)
where firebase.cmd >nul 2>nul || (echo Firebase CLI not found.& exit /b 1)
pushd functions
echo [1/3] Installing Cloud Functions dependencies...
call npm.cmd install
if errorlevel 1 (popd& echo Dependency installation failed. No deployment performed.& exit /b 1)
echo [2/3] Running backend tests...
call npm.cmd test
if errorlevel 1 (popd& echo Tests failed. No deployment performed.& exit /b 1)
popd
echo.
echo [3/3] Selecting the approved production project.
call firebase.cmd use pandey-mathematics-classes
if errorlevel 1 (echo Could not select target project. No deployment performed.& exit /b 1)
echo.
echo IMPORTANT: If Firebase proposes deleting any existing function, answer NO and stop.
echo No Hosting, Firestore rules, indexes, Auth users, or Firestore data are included.
echo.
pause
call firebase.cmd deploy --only "functions:adminSaveExam,functions:adminListExamStudents,functions:getAvailableSecureExams,functions:adminGetExam,functions:adminSetExamAvailability,functions:adminSetStudentLifecycle,functions:getActiveExamSession,functions:startExam,functions:saveExamProgress,functions:submitExam" --project pandey-mathematics-classes --config firebase.production.template.json
if errorlevel 1 (echo Deployment failed or was incomplete. Save the output for diagnosis.& exit /b 1)
echo.
echo Core ten-functions deployment command completed. Verify all ten named functions in Firebase Console.
pause
