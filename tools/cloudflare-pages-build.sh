#!/usr/bin/env bash
# Cloudflare Pages build for PMC.
# The live Cloudflare production branch uses production Firebase.
# A separate production-test Pages project may use production Firebase only
# when its dedicated branch AND project-specific opt-in variable both match.
# Ordinary feature/PR previews remain pinned to staging Firebase.
# This script builds static assets only; it never deploys Firebase services.
set -euo pipefail

BRANCH="${CF_PAGES_BRANCH:-}"
PRODUCTION_BRANCH="cloudflare-preview"
PRODUCTION_TEST_BRANCH="production-firebase-test"
PRODUCTION_TEST_OPT_IN="${PMC_PRODUCTION_TEST_BUILD:-}"

if [[ "$BRANCH" == "$PRODUCTION_BRANCH" ]] || {
  [[ "$BRANCH" == "$PRODUCTION_TEST_BRANCH" ]] &&
  [[ "$PRODUCTION_TEST_OPT_IN" == "1" ]]
}; then
  if [[ "$BRANCH" == "$PRODUCTION_TEST_BRANCH" ]]; then
    echo "Building isolated production-test Pages project with production Firebase."
  else
    echo "Building Cloudflare production branch with production Firebase."
  fi
  python3 tools/build.py --target production --confirm-production-build
  python3 - <<'PY'
import json
from pathlib import Path
manifest = json.loads(Path("dist/production/build-manifest.json").read_text())
if manifest.get("target") != "production" or manifest.get("firebaseProjectId") != "pandey-mathematics-classes":
    raise SystemExit("BUILD ERROR: production manifest verification failed")
print("Verified Firebase production project:", manifest["firebaseProjectId"])
PY
elif [[ "$BRANCH" == "$PRODUCTION_TEST_BRANCH" ]]; then
  echo "BUILD ERROR: production-test branch requires PMC_PRODUCTION_TEST_BUILD=1 in its dedicated Cloudflare Pages project."
  exit 1
else
  ALLOWED_STAGING_BRANCHES=(
    "cloudflare-preproduction"
    "feature/commercial-student-accounts-v1"
    "feature/razorpay-payment-integration-v1"
    "feature/commercial-test-series-entitlements-v1"
    "feature/commercial-exam-authorization-v1"
    "feature/commercial-launch-readiness-v1"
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
