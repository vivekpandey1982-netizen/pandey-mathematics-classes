@echo off
setlocal
cd /d "%~dp0"
title PMC V13.3.2 - Functions Only Deployment (Fixed)
echo ======================================================
echo PMC V13.3.2 - TEN CLOUD FUNCTIONS ONLY
echo Project: pandey-mathematics-classes
echo Region: asia-south2
echo ======================================================
echo This script deploys ONLY the ten named core CBT functions listed below.
echo The four Admin re-evaluation functions are deployed separately.
echo It does NOT deploy Hosting, Firestore rules, or indexes.
echo.
where node >nul 2>nul
if errorlevel 1 goto :no_node
where npm.cmd >nul 2>nul
if errorlevel 1 goto :no_npm
where firebase.cmd >nul 2>nul
if errorlevel 1 goto :no_firebase

pushd functions
echo [1/3] Installing Cloud Functions dependencies...
call npm.cmd install
if errorlevel 1 goto :install_failed

echo.
echo [2/3] Running backend tests...
call npm.cmd test
if errorlevel 1 goto :tests_failed
popd

echo.
echo [3/3] Deploying ONLY Cloud Functions to the approved project...
echo If Firebase proposes deleting any existing function, answer NO and stop.
echo.
call firebase.cmd deploy --only "functions:adminSaveExam,functions:adminListExamStudents,functions:getAvailableSecureExams,functions:adminGetExam,functions:adminSetExamAvailability,functions:adminSetStudentLifecycle,functions:getActiveExamSession,functions:startExam,functions:saveExamProgress,functions:submitExam" --project pandey-mathematics-classes --config firebase.production.template.json
if errorlevel 1 goto :deploy_failed

echo.
echo Deployment command completed. Verify all ten functions in Firebase Console.
echo.
pause
exit /b 0

:no_node
echo ERROR: Node.js is not available on PATH.
goto :failed
:no_npm
echo ERROR: npm.cmd is not available on PATH.
goto :failed
:no_firebase
echo ERROR: Firebase CLI (firebase.cmd) is not available on PATH.
goto :failed
:install_failed
popd
echo ERROR: Dependency installation failed. Nothing was deployed.
goto :failed
:tests_failed
popd
echo ERROR: Tests failed. Nothing was deployed.
goto :failed
:deploy_failed
echo ERROR: Deployment failed or was incomplete. Save this screen for diagnosis.
goto :failed
:failed
echo.
pause
exit /b 1
