#!/usr/bin/env bash
# Cloudflare Pages build entry point.
# PR #8 preview uses isolated staging Firebase; all other branches retain production build.
set -euo pipefail

BRANCH="${CF_PAGES_BRANCH:-}"

if [[ "$BRANCH" == "feature/mathematical-performance-profile-v1" ]]; then
  echo "Building PR #8 preview against PMC staging Firebase."
  python3 tools/build.py --target staging
  rm -rf dist/production/public
  mkdir -p dist/production
  cp -a dist/staging/public dist/production/public
else
  echo "Building production Firebase target for branch: ${BRANCH:-unknown}"
  python3 tools/build.py --target production --confirm-production-build
fi

echo "Cloudflare Pages output: dist/production/public"
