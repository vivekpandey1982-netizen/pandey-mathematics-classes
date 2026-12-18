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

## Remaining release gate: Firebase CLI configuration

The source branch has the environment profiles under `config/firebase.*.json`, but the
repository path `firebase.json` was not present when inspected for this package. These
environment profiles are frontend build configuration; they do not, by themselves,
establish the Firebase CLI Functions source mapping.

Before issuing a final executable command, confirm the actual Firebase CLI config used
for the previously successful staging Functions deployment. In particular, verify:

- the config file path and its `functions[].source` mapping;
- the project alias mapping, if any;
- the deployment working directory;
- that the config resolves the same `functions/` source whose package lockfile is
  committed here.

Do not create a guessed Firebase CLI config or deploy from a different source directory.
Once this gate is resolved, generate the exact explicit `--only functions:name,...`
command from the allowlist and validate the command's project/config/source before
requesting production deployment approval.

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
