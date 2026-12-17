#!/usr/bin/env bash
# Cloudflare Pages build for PMC.
# Ordinary feature/PR previews are pinned to staging Firebase.
# The live Cloudflare production branch uses production Firebase.
# A single, explicitly named isolated review branch is also allowed to build
# against production Firebase for read-only compatibility validation.
# This script builds static assets only; it never deploys Firebase services.
set -euo pipefail

BRANCH="${CF_PAGES_BRANCH:-}"
PRODUCTION_BRANCH="cloudflare-preview"
PRODUCTION_REVIEW_BRANCH="review/pr26-production-firebase-validation"

if [[ "$BRANCH" == "$PRODUCTION_BRANCH" || "$BRANCH" == "$PRODUCTION_REVIEW_BRANCH" ]]; then
  if [[ "$BRANCH" == "$PRODUCTION_REVIEW_BRANCH" ]]; then
    echo "WARNING: isolated PR26 review build uses PRODUCTION Firebase client configuration."
    echo "Use this preview for controlled, read-only compatibility checks only."
    echo "No Firebase Functions, Rules, indexes, hosting, or database deployment is performed."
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
else
  ALLOWED_STAGING_BRANCHES=(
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
