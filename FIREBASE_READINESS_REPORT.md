# PMC V13.3.2 — Firebase Readiness Report

Date: 26 November 2026
Target Firebase project: `pandey-mathematics-classes`
Functions region: `asia-south2`

## Prepared and checked in this workspace

- Regenerated production Hosting build from `src/public`: 21 files.
- Regenerated emulator Hosting build from the demo Firebase profile: 21 files.
- Production build points to `pandey-mathematics-classes`; emulator build points to `demo-pmc-mathematics-test`.
- Confirmed six callable exports in `functions/index.js`: `adminSaveExam`, `adminGetExam`, `getActiveExamSession`, `startExam`, `saveExamProgress`, `submitExam`.
- Confirmed schema-v2 production publishing code has no owner UID allowlist and supports single-correct, multiple-correct, numerical and mixed exam formats.
- JavaScript syntax check passed.
- Static security/architecture audit passed 35/35 assertions. These are source-pattern checks, not a penetration test.
- HTML/module/Firebase profile preflight passed for 15 pages. This does not prove live browser runtime.
- Fixed the Contact page WhatsApp link, which contained a placeholder, to match the institute WhatsApp number already linked on the home page.

## Previously completed validation (from the user's earlier local test results)

- Backend test suite: 50/50 passed.
- Updated dependency audit: zero vulnerabilities reported.
- Upgraded Functions Emulator started and loaded all six callable functions under Node.js 22.
- User confirmed extensive emulator testing of student login, dashboard, resources, Practice Quiz, Secure CBT, typed question creation, attempts, grading and answer review.
- User separately confirmed timer-based automatic submission testing.

## Remaining before/at live Firebase deployment

1. Run the deployment from the user's authenticated Windows Firebase CLI environment. This workspace cannot access that local Firebase login.
2. Deployment target is Hosting plus all six Functions only. Firestore rules and indexes are intentionally excluded because the user previously confirmed the currently published rules are working.
3. Watch Firebase CLI output for any proposed deletion of existing functions; stop and inspect rather than accept deletion.
4. After deployment, perform owner-run live tests: admin save/retrieve, student start, progress save/resume, timer submission, grading and review for all three question types.
5. Confirm existing student login, dashboard, Study Resources and Practice Quizzes still work on the new Hosting release.

## Known limitations

- Authenticated callable-to-Firestore integration using the upgraded dependency set has not been independently completed in this workspace.
- No live Firebase deployment or live data mutation was performed during preparation.
- No production Firestore rules or indexes were changed.
- A `package-lock.json` is not included; the deployment script runs `npm install` before testing and deployment. For strict reproducibility, generate and commit a lockfile after dependency installation in the user's Node 22 environment.
