#!/usr/bin/env bash
# Cloudflare Pages build for PMC.
# The live production branch and one explicitly designated test branch use
# production Firebase. All other allow-listed review branches use staging.
# This script builds static assets only; it never deploys Firebase services.
set -euo pipefail

BRANCH="${CF_PAGES_BRANCH:-}"
PRODUCTION_BRANCH="cloudflare-preview"
PRODUCTION_TEST_BRANCH="production-firebase-test"

if [[ "$BRANCH" == "$PRODUCTION_BRANCH" ]] || [[ "$BRANCH" == "$PRODUCTION_TEST_BRANCH" ]]; then
  if [[ "$BRANCH" == "$PRODUCTION_TEST_BRANCH" ]]; then
    echo "Building dedicated production-Firebase test preview."
  else
    echo "Building Cloudflare production branch with production Firebase."
  fi
  if [[ "$BRANCH" == "$PRODUCTION_TEST_BRANCH" ]]; then
    python3 tools/build.py --target production --build-identity production-preview --confirm-production-build
    EXPECTED_BUILD_IDENTITY="production-preview"
  else
    python3 tools/build.py --target production --confirm-production-build
    EXPECTED_BUILD_IDENTITY="production"
  fi
  export EXPECTED_BUILD_IDENTITY
  python3 - <<'PY'
import json, os
from pathlib import Path
manifest = json.loads(Path("dist/production/build-manifest.json").read_text())
if manifest.get("target") != "production" or manifest.get("buildIdentity") != os.environ["EXPECTED_BUILD_IDENTITY"] or manifest.get("firebaseProjectId") != "pandey-mathematics-classes":
    raise SystemExit("BUILD ERROR: production build identity or Firebase manifest verification failed")
print("Verified build identity:", manifest["buildIdentity"])
print("Verified Firebase production project:", manifest["firebaseProjectId"])
PY
else
  ALLOWED_STAGING_BRANCHES=(
    "cloudflare-preproduction"
    "review/test-series-premium-redesign-staging-v1"
    "feature/commercial-student-accounts-v1"
    "feature/razorpay-payment-integration-v1"
    "feature/commercial-test-series-entitlements-v1"
    "feature/commercial-launch-readiness-v1"
    "feature/commercial-exam-authorization-v1"
    "fix/secure-pmc-exam-attempt-history-v1"
    "fix/pr18-cloudflare-preview-allowlist"
    "fix/pr18-cumulative-preview-v2"
    "fix/cumulative-available-exam-discovery-v1"
    "fix/historical-review-mathjax-rendering-v1"
    "feature/test-series-legal-policies-v1"
    "review/pr28-unified-exam-lifecycle"
    "release/pmc-cloudflare-production-v1"
  )

  if [[ ! " ${ALLOWED_STAGING_BRANCHES[*]} " =~ " ${BRANCH} " ]]; then
    echo "BUILD ERROR: refusing to build branch '${BRANCH:-unknown}' with this Cloudflare Pages build script."
    exit 1
  fi

  echo "Building feature preview with staging Firebase only."
  python3 tools/build.py --target staging
  rm -rf dist/production/public
  mkdir -p dist/production
  cp -a dist/staging/public dist/production/public
  python3 - <<'PY'
import json
from pathlib import Path
manifest = json.loads(Path("dist/staging/build-manifest.json").read_text())
if manifest.get("target") != "staging" or manifest.get("firebaseProjectId") != "pmc-staging-2014":
    raise SystemExit("BUILD ERROR: staging manifest verification failed")
print("Verified Firebase staging project:", manifest["firebaseProjectId"])
PY
fi

echo "Cloudflare Pages output: dist/production/public"
