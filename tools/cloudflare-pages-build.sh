#!/usr/bin/env bash
# Commercial PR previews must use the isolated PMC staging Firebase project.
set -euo pipefail

BRANCH="${CF_PAGES_BRANCH:-}"
ALLOWED_BRANCHES=(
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
)

if [[ ! " ${ALLOWED_BRANCHES[*]} " =~ " ${BRANCH} " ]]; then
  echo "BUILD ERROR: refusing to build branch '${BRANCH:-unknown}' with this commercial test-mode preview script."
  exit 1
fi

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

echo "Cloudflare Pages output: dist/production/public"
