# PMC production backend rollout v1

## Purpose

This is the controlled Stage A backend release scope for the production Firebase project
`pandey-mathematics-classes`, sourced from the validated `cloudflare-preproduction`
application at the time this release branch was created.

**This package does not authorize or perform a deployment.** Production deployment still
requires a separate explicit approval.

## Frozen release baseline

- Application source: `cloudflare-preproduction` (PR #32 / commit `09b2035`).
- Validated Cloudflare preproduction preview: `cloudflare-preproduction` branch, using
  staging Firebase project `pmc-staging-2014`.
- Backend source currently exports 33 functions in `functions/index.js`.
- Stage A includes 30 non-payment functions.
- Stage A excludes all three Razorpay functions.
- The earlier production inventory contained 14 functions; the intended rollout updates
  those functions where names overlap and adds the 16 missing non-payment functions.
- Firebase Functions region in source: `asia-south2`.
- Runtime in `functions/package.json`: Node.js 22.
- Function allowlist: [function-allowlist.json](./function-allowlist.json).

## Deployment safety contract

1. Deploy only the 30 exact names in `function-allowlist.json`.
2. Use explicit project ID `pandey-mathematics-classes`; never rely on the active
   `gcloud` or Firebase CLI project selection.
3. Do not use `--only functions` without individual function names.
4. Do not delete or rename existing production functions.
5. Do not deploy Hosting, Firestore rules, or Firestore indexes as part of Stage A.
6. Do not deploy the three excluded Razorpay functions. The current source explicitly
   enforces test-mode Razorpay credentials, so live payment enablement is a separate
   engineering change and approval.
7. Do not copy staging Firestore data into production.
8. Take and verify the agreed production backup before any deployment window.
9. After deployment, verify all 30 function states and run the production smoke tests
   against a controlled admin/student test workflow.

## Deployment configuration and guarded script

The repository contains `firebase.production.template.json`. It maps Functions to the
committed `functions/` source and declares Node.js 22. The file also declares Firestore
and Hosting configuration, but the Stage A script explicitly selects only the 30
allowlisted Functions, so those other services are not deployed.

The guarded executable is
`tools/deploy-production-functions-stage-a.sh`. From the repository root, run it
without arguments to perform source/config/allowlist checks, install exact locked
dependencies with `npm ci`, run the Functions test suite, and print the exact deploy
command without deploying. It requires the Firebase CLI to be installed, but it does
not select or change the user's active Firebase project.

The script will deploy only when invoked with
`--confirm-production-deploy`. That flag is reserved for use only after the user has
reviewed the release plan and explicitly approved production deployment. It pins
`--project pandey-mathematics-classes` and `--config firebase.production.template.json`,
and never deploys Hosting, Firestore rules, or indexes.

The script validates that the source contains exactly 33 exports: the 30 allowlisted
functions plus the three excluded Razorpay functions. It also validates runtime and
source mapping before tests. It does not delete unlisted functions.

## Separate later work

- Firestore indexes: compare the four staging composite indexes against production query
  needs and deploy only the required definitions in a separately approved operation.
- Firestore rules: review as a separate security-sensitive release; do not replace
  production rules automatically.
- Razorpay: separate Stage B, only after live-mode source support, production secrets,
  webhook configuration, payment reconciliation, and end-to-end verification are ready.
- Production-Firebase Cloudflare preview: after Stage A, build and test through the
  isolated `production-firebase-test` branch; do not alter `cloudflare-preview` or
  `main` without explicit approval.

## Status

Prepared: scope manifest and safety contract.
Not performed: production deployment, rules/index deployment, Hosting deployment,
production branch merge, payment enablement.
