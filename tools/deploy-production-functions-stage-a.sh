#!/usr/bin/env bash
# PMC Stage A production Functions rollout.
# Safe by default: validates and prints the exact command; deploys only with explicit flag.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PROJECT="pandey-mathematics-classes"
CONFIG="firebase.production.template.json"
MANIFEST="release/production-backend-rollout-v1/function-allowlist.json"

if [[ "${1:-}" != "--confirm-production-deploy" ]]; then
  echo "PREVIEW ONLY — no deployment will occur."
fi

command -v node >/dev/null || { echo "ERROR: Node.js is required."; exit 1; }
command -v npm >/dev/null || { echo "ERROR: npm is required."; exit 1; }
command -v firebase >/dev/null || { echo "ERROR: Firebase CLI is required."; exit 1; }
[[ -f "$CONFIG" && -f "$MANIFEST" && -f functions/package-lock.json ]] || {
  echo "ERROR: Required config, allowlist, or lockfile is missing."; exit 1;
}

node <<'NODE'
const fs = require('node:fs');
const manifest = JSON.parse(fs.readFileSync('release/production-backend-rollout-v1/function-allowlist.json','utf8'));
const config = JSON.parse(fs.readFileSync('firebase.production.template.json','utf8'));
const pkg = JSON.parse(fs.readFileSync('functions/package.json','utf8'));
const index = fs.readFileSync('functions/index.js','utf8');
const names = manifest.includedFunctions;
const excluded = manifest.excludedFunctions;
const exportsFound = [...index.matchAll(/exports\.([A-Za-z0-9_]+)\s*=/g)].map(m=>m[1]);
const duplicates = names.filter((n,i)=>names.indexOf(n)!==i);
const missing = names.filter(n=>!exportsFound.includes(n));
const unexpected = exportsFound.filter(n=>!names.includes(n) && !excluded.includes(n));
if (manifest.targetFirebaseProject !== 'pandey-mathematics-classes') throw Error('Wrong manifest project');
if (config.functions?.source !== 'functions' || config.functions?.runtime !== 'nodejs22') throw Error('Unexpected Functions source/runtime in production config');
if (pkg.engines?.node !== '22') throw Error('Functions package runtime is not Node 22');
if (names.length !== 30 || duplicates.length || missing.length || unexpected.length || exportsFound.length !== 33 || excluded.length !== 3) {
  throw Error(JSON.stringify({exports:exportsFound.length,include:names.length,excluded:excluded.length,duplicates,missing,unexpected},null,2));
}
console.log('Preflight passed: 33 source exports = 30 allowlisted + 3 excluded payment functions.');
console.log('Firebase CLI config: '+config.functions.source+' (Node '+config.functions.runtime+').');
NODE

echo "[1/3] Installing exact locked dependencies..."
npm --prefix functions ci
echo "[2/3] Running complete Functions test suite..."
npm --prefix functions test

ONLY="$(node -e "const m=require('./$MANIFEST'); process.stdout.write(m.includedFunctions.map(n=>'functions:'+n).join(','))")"
echo "[3/3] Exact deployment target:"
echo "firebase deploy --only \"$ONLY\" --project $PROJECT --config $CONFIG"
echo "No Hosting, Firestore rules, or indexes are included."

if [[ "${1:-}" == "--confirm-production-deploy" ]]; then
  echo "Explicit production-deployment flag detected."
  firebase deploy --only "$ONLY" --project "$PROJECT" --config "$CONFIG"
else
  echo "Stopped safely before deployment. To deploy, rerun with --confirm-production-deploy after approval."
fi
