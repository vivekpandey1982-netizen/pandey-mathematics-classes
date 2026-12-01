@echo off
setlocal EnableExtensions

set "WORKDIR=%~dp0"
set "BRANCH=feature/exam-availability-controls"
set "PROJECT=pandey-mathematics-classes"

cd /d "%WORKDIR%" || goto :no_folder

echo ============================================================
echo PMC - Deploy ONLY the Secure CBT availability callable
echo Project: %PROJECT%
echo Branch : %BRANCH%
echo ============================================================
echo This script deploys ONLY functions:adminSetExamAvailability.
echo It does NOT deploy Hosting, Firestore rules, indexes, or other functions.
echo.

where git.exe >nul 2>nul || goto :no_git
where node.exe >nul 2>nul || goto :no_node
where npm.cmd >nul 2>nul || goto :no_npm
where firebase.cmd >nul 2>nul || goto :no_firebase

for /f "delims=" %%B in ('git branch --show-current') do set "CURRENT_BRANCH=%%B"
if /I not "%CURRENT_BRANCH%"=="%BRANCH%" (
  echo ERROR: This folder is on branch "%CURRENT_BRANCH%".
  echo Switch to %BRANCH% before using this deployment helper.
  goto :failed
)

for /f "delims=" %%S in ('git status --porcelain') do set "DIRTY=%%S"
if defined DIRTY (
  echo ERROR: This working folder contains local changes.
  echo Commit or safely back up those changes first. Nothing was deployed.
  goto :failed
)

echo [1/4] Updating ONLY the feature branch from GitHub...
call git pull --ff-only origin %BRANCH%
if errorlevel 1 goto :pull_failed

echo.
echo [2/4] Installing the locked Cloud Functions dependencies...
pushd functions
call npm.cmd ci
if errorlevel 1 (
  popd
  goto :install_failed
)

echo.
echo [3/4] Running the full Cloud Functions test suite...
call npm.cmd test
if errorlevel 1 (
  popd
  goto :tests_failed
)
popd

findstr /C:"exports.adminSetExamAvailability = onCall" "functions\index.js" >nul
if errorlevel 1 goto :missing_function

echo.
echo [4/4] Explicit production deployment confirmation
echo Target: Firebase project %PROJECT%, region asia-south2
echo Function: adminSetExamAvailability
echo No Hosting, rules, indexes, or other Functions will be deployed.
echo.
set /p "APPROVAL=Type DEPLOY-AVAILABILITY-FUNCTION to proceed: "
if not "%APPROVAL%"=="DEPLOY-AVAILABILITY-FUNCTION" (
  echo Cancelled. No Firebase deployment was performed.
  goto :failed
)

call firebase.cmd deploy --only functions:adminSetExamAvailability --project %PROJECT% --config firebase.production.template.json
if errorlevel 1 goto :deploy_failed

echo.
echo Deployment command completed. Verifying the Functions list...
call firebase.cmd functions:list --project %PROJECT%
echo.
echo Confirm adminSetExamAvailability appears in region asia-south2.
pause
exit /b 0

:no_folder
echo ERROR: The project folder could not be opened.
goto :failed
:no_git
echo ERROR: Git is not available on PATH.
goto :failed
:no_node
echo ERROR: Node.js is not available on PATH.
goto :failed
:no_npm
echo ERROR: npm.cmd is not available on PATH.
goto :failed
:no_firebase
echo ERROR: Firebase CLI is not available on PATH.
goto :failed
:pull_failed
echo ERROR: Could not fast-forward the feature branch. Nothing was deployed.
goto :failed
:install_failed
echo ERROR: Dependency installation failed. Nothing was deployed.
goto :failed
:tests_failed
echo ERROR: Tests failed. Nothing was deployed.
goto :failed
:missing_function
echo ERROR: The new callable export was not found. Nothing was deployed.
goto :failed
:deploy_failed
echo ERROR: Firebase deployment failed or was incomplete. Save this output.
goto :failed
:failed
echo.
echo Operation stopped. No deployment was confirmed.
pause
exit /b 1
