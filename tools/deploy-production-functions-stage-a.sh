#!/usr/bin/env bash
# PMC Stage A production Functions rollout.
# Safe by default. Builds an isolated non-payment source before deployment.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PROJECT="pandey-mathematics-classes"
MANIFEST="release/production-backend-rollout-v1/function-allowlist.json"
STAGE_DIR=".release-stage-a"
STAGE_SOURCE="$STAGE_DIR/functions"
STAGE_CONFIG="$STAGE_DIR/firebase.production.stage-a.json"

if [[ "${1:-}" != "--confirm-production-deploy" ]]; then
  echo "PREVIEW ONLY — no deployment will occur."
fi

command -v node >/dev/null || { echo "ERROR: Node.js is required."; exit 1; }
command -v npm >/dev/null || { echo "ERROR: npm is required."; exit 1; }
command -v firebase >/dev/null || { echo "ERROR: Firebase CLI is required."; exit 1; }
[[ -f "$MANIFEST" && -f functions/package-lock.json && -f firebase.production.template.json ]] || {
  echo "ERROR: Required allowlist, lockfile, or production config is missing."; exit 1;
}

echo "[1/4] Validating production target and source exports..."
node <<'NODE'
const fs = require('node:fs');
const manifest = JSON.parse(fs.readFileSync('release/production-backend-rollout-v1/function-allowlist.json','utf8'));
const config = JSON.parse(fs.readFileSync('firebase.production.template.json','utf8'));
const pkg = JSON.parse(fs.readFileSync('functions/package.json','utf8'));
const index = fs.readFileSync('functions/index.js','utf8');
const names = manifest.includedFunctions;
const excluded = manifest.excludedFunctions;
const exportsFound = [...index.matchAll(/exports\\.([A-Za-z0-9_]+)\\s*=/g)].map(m=>m[1]);
const duplicates = names.filter((n,i)=>names.indexOf(n)!==i);
const missing = names.filter(n=>!exportsFound.includes(n));
const unexpected = exportsFound.filter(n=>!names.includes(n) && !excluded.includes(n));
if (manifest.targetFirebaseProject !== 'pandey-mathematics-classes') throw Error('Wrong manifest project');
if (config.functions?.source !== 'functions' || config.functions?.runtime !== 'nodejs22') throw Error('Unexpected production Functions source/runtime');
if (pkg.engines?.node !== '22') throw Error('Functions package runtime is not Node 22');
if (names.length !== 30 || duplicates.length || missing.length || unexpected.length || exportsFound.length !== 33 || excluded.length !== 3) {
  throw Error(JSON.stringify({exports:exportsFound.length,include:names.length,excluded:excluded.length,duplicates,missing,unexpected},null,2));
}
console.log('PASS: 33 source exports = 30 Stage A functions + 3 excluded Razorpay functions.');
NODE

echo "[2/4] Installing locked dependencies and running the complete source test suite..."
npm --prefix functions ci
npm --prefix functions test

echo "[3/4] Building an isolated Stage A source with no Razorpay exports or secret declarations..."
node <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const manifest = JSON.parse(fs.readFileSync('release/production-backend-rollout-v1/function-allowlist.json','utf8'));
const sourceRoot = path.resolve('functions');
const stageRoot = path.resolve('.release-stage-a/functions');
fs.rmSync(path.resolve('.release-stage-a'), {recursive:true, force:true});
fs.mkdirSync(stageRoot, {recursive:true});
fs.cpSync(sourceRoot, stageRoot, {
  recursive:true,
  filter:(src)=>!src.split(path.sep).includes('node_modules') && !src.split(path.sep).includes('.git')
});
const indexPath = path.join(stageRoot,'index.js');
let source = fs.readFileSync(indexPath,'utf8');
const paymentStart = source.indexOf('function razorpayCredentials');
const paymentExports = source.indexOf('exports.createRazorpayOrder =');
if (paymentStart < 0 || paymentExports < 0 || paymentStart >= paymentExports) {
  throw new Error('Could not locate the audited Razorpay-only source section; refusing to build.');
}
source = source.slice(0,paymentStart) + source.slice(paymentExports).replace(/[\\s\\S]*/, '');
source = source
  .replace(/^const crypto = require\('node:crypto'\);\\n/m,'')
  .replace(/^const \\{ defineSecret \\} = require\('firebase-functions\\/params'\\);\\n/m,'')
  .replace(/^const \\{ verifyCheckoutSignature, verifyWebhookSignature, razorpayRequest \\} = require\('\.\\/razorpay'\\);\\n/m,'')
  .replace(/^const RAZORPAY_KEY_ID = defineSecret\('RAZORPAY_KEY_ID'\);\\n/m,'')
  .replace(/^const RAZORPAY_KEY_SECRET = defineSecret\('RAZORPAY_KEY_SECRET'\);\\n/m,'')
  .replace(/^const RAZORPAY_WEBHOOK_SECRET = defineSecret\('RAZORPAY_WEBHOOK_SECRET'\);\\n/m,'')
  .replace(/^const MAX_SERIES_PRICE_PAISE = 10000000;.*\\n/m,'');
fs.writeFileSync(indexPath,source);
const exportsFound = [...source.matchAll(/exports\\.([A-Za-z0-9_]+)\\s*=/g)].map(m=>m[1]);
const missing = manifest.includedFunctions.filter(n=>!exportsFound.includes(n));
const extra = exportsFound.filter(n=>!manifest.includedFunctions.includes(n));
if (missing.length || extra.length || exportsFound.length !== 30) {
  throw new Error(JSON.stringify({count:exportsFound.length,missing,extra},null,2));
}
if (/RAZORPAY_KEY_ID|RAZORPAY_KEY_SECRET|RAZORPAY_WEBHOOK_SECRET|defineSecret/.test(source)) {
  throw new Error('Payment secret declaration remains in Stage A source.');
}
const stageConfig = {functions:{source:'functions',runtime:'nodejs22'}};
fs.writeFileSync(path.resolve('.release-stage-a/firebase.production.stage-a.json'),JSON.stringify(stageConfig,null,2)+'\\n');
console.log('PASS: isolated source contains exactly 30 approved exports and zero Razorpay secret declarations.');
NODE

npm --prefix "$STAGE_SOURCE" ci

ONLY="$(node -e "const m=require('./$MANIFEST'); process.stdout.write(m.includedFunctions.map(n=>'functions:'+n).join(','))")"
echo "[4/4] Exact isolated deployment target:"
echo "firebase deploy --only \"$ONLY\" --project $PROJECT --config $STAGE_CONFIG"
echo "Deployment config contains Functions only; no Hosting, Firestore rules, or indexes."
echo "Stage A source excludes Razorpay exports and all Razorpay secret declarations."

if [[ "${1:-}" == "--confirm-production-deploy" ]]; then
  echo "Explicit production-deployment flag detected."
  firebase deploy --only "$ONLY" --project "$PROJECT" --config "$STAGE_CONFIG"
else
  echo "Stopped safely before deployment. Rerun with --confirm-production-deploy only after approval."
fi
