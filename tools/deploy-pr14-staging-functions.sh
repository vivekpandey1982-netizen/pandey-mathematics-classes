#!/usr/bin/env bash
# PR14 staging-only Cloud Functions deployment.
# This script does NOT deploy Hosting, Firestore rules, indexes, or production.
set -euo pipefail

PROJECT_ID="pmc-staging-2014"
CONFIG_FILE="firebase.staging.deploy.json"
FUNCTIONS_DIR="functions"

required_commands=(node npm firebase gcloud)
for cmd in "${required_commands[@]}"; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "ERROR: $cmd is required."; exit 1; }
done

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "$NODE_MAJOR" != "22" ]]; then
  echo "ERROR: Node.js 22 is required; found $(node --version)."
  exit 1
fi

if [[ ! -f "$CONFIG_FILE" || ! -d "$FUNCTIONS_DIR" ]]; then
  echo "ERROR: Run this script from the repository root."
  exit 1
fi

echo "Checking required Razorpay Test Mode secret names in $PROJECT_ID..."
for secret in RAZORPAY_KEY_ID RAZORPAY_KEY_SECRET RAZORPAY_WEBHOOK_SECRET; do
  if ! gcloud secrets describe "$secret" --project="$PROJECT_ID" >/dev/null 2>&1; then
    echo "ERROR: Secret '$secret' is missing or cannot be viewed in $PROJECT_ID."
    echo "No deployment has been started. Check secret configuration first."
    exit 1
  fi
done

echo "Installing locked Cloud Functions dependencies..."
npm --prefix "$FUNCTIONS_DIR" ci

echo "Running Cloud Functions tests..."
npm --prefix "$FUNCTIONS_DIR" test

FUNCTIONS=(
  adminListExamStudents
  adminSaveExam
  adminGetExam
  adminSetExamAvailability
  adminSetStudentLifecycle
  getActiveExamSession
  getAvailableSecureExams
  startExam
  saveExamProgress
  submitExam
  getMyExamAttemptResult
  getMyCommercialExamHistory
  adminRegradeExamAttempt
  adminPreviewExamAnswerKeyCorrection
  adminApplyExamAnswerKeyCorrection
  adminReleaseExamAnswers
  adminGetExamAttemptAudit
  adminListTestSeriesExams
  adminListTestSeries
  adminSaveTestSeries
  getPublicTestSeries
  getMyTestSeries
  completeCommercialStudentRegistration
  getCommercialStudentProfile
  getMyCommercialTestSeries
  adminListCommercialEntitlements
  adminGrantCommercialEntitlement
  adminRevokeCommercialEntitlement
  adminRestoreCommercialEntitlement
  createRazorpayOrder
  verifyRazorpayPayment
  razorpayWebhook
)

TARGETS="$(printf 'functions:%s,' "${FUNCTIONS[@]}")"
TARGETS="${TARGETS%,}"

echo
echo "Deployment target: $PROJECT_ID"
echo "Region: asia-south2 (as defined in the function source)"
echo "Functions selected: ${#FUNCTIONS[@]}"
echo "Excluded: Hosting, Firestore rules, Firestore indexes, Authentication and Firestore data."
echo "No production project is referenced by this script."
echo
read -r -p "Type DEPLOY STAGING to deploy these 32 functions to $PROJECT_ID: " CONFIRM
if [[ "$CONFIRM" != "DEPLOY STAGING" ]]; then
  echo "Cancelled. Nothing was deployed."
  exit 0
fi

firebase deploy --only "$TARGETS" --project "$PROJECT_ID" --config "$CONFIG_FILE"

echo
echo "Staging Functions deployment command completed. Verify all 32 functions in Firebase Console."
