# Pandey Mathematics Classes — V13.3.2 Complete Project

This is the complete V13.3.2 project folder, not a Functions-only source fragment. It includes the website source/builds, Firebase configuration templates, Cloud Functions source and modules, tests, emulator tools, documentation, and version register.

## Local browser test
1. Extract this folder separately; do not overwrite `C:\PMC-Testing` or any earlier version.
2. Run `START_LOCAL_PRODUCTION_BACKEND.bat` to serve the already-built production frontend locally at `http://localhost:8000`.
3. **Caution:** the production frontend config connects to the live Firebase project. Use only the designated test account and clearly-labelled test exams. A local web server does not deploy Hosting.

## Production deployment scope
Run `DEPLOY_FUNCTIONS_ONLY.bat` only when ready. It installs Functions dependencies, runs backend tests, then executes exactly: `firebase deploy --only functions --project pandey-mathematics-classes --config firebase.production.template.json`.

It does **not** deploy Hosting, Firestore rules, or indexes. It does not build or publish the website. If Firebase proposes deleting an existing function, answer **NO** and stop. Billing/API/permission changes are not performed by this package.

The original Firebase Ready archive and previous PMC versions are not modified.
