# PMC V13.3 Alpha — Branch Checkpoint

## Baseline

- Separate working copy based on the uploaded `PMC_V13.2_Alpha_Hotfix10_Desktop_Viewport_Stabilization(2).zip`.
- Source SHA-256 comparisons at branch creation confirmed exact matches for `functions/index.js`, `src/public/js/exam-player.js`, `src/public/exam-player.html`, and `src/public/style.css`.
- Hotfix 10 archive and the user's original working copy remain untouched.
- User-confirmed Hotfix 10 local viewport testing reached 10 questions; user also confirmed offline answer-recovery tests are already completed. Do not infer unconfirmed test outcomes.

## Phase 1 implementation status

- Added `functions/cbt-question-engine.js` with pure schema-v2 question normalization, typed response validation, multiple-correct marking-table grading, and exact decimal tolerance comparison.
- Added `functions/test/cbt-question-engine.test.js` with 13 passing Node built-in tests.
- Added `npm test` script to `functions/package.json`.
- `node --check` passed for the new module and tests.
- `python tools/javascript_syntax_check.py` passed.
- `python tools/source_security_audit.py` passed 35/35 existing source-pattern assertions. These are static checks, not runtime or penetration tests.

## Phase 1 end-state (before Phase 2)

- At the end of Phase 1, the new helper functions had not yet been connected to Firebase callables; Phase 2 below records the publishing/admin-retrieval integration.
- No Firestore schema migration or V2 exam publishing has been implemented.
- Student player, exam-player JavaScript, and layout CSS remain unchanged from Hotfix 10.
- No Firebase emulator runtime test has been run for V13.3.
- No laptop/phone V13.3 browser regression test has been run.
- No production build or deployment has been performed.

## Protected requirements and decisions

- Keep the existing single-correct MCQ data and grading path backward-compatible.
- Add multiple-correct MCQ with explicit 16-combination marking rules and configurable negative scoring/zero-floor behaviour.
- Add numerical answers with decimal-string correct answers and configurable inclusive tolerance.
- Keep answer keys, marking rules and numerical tolerance private.
- Preserve fixed question icons, palette, established question view range, fixed action toolbar, 58px desktop toolbar row, and phone portrait/landscape layouts.
- Retain one main administrator and the three progressive admin portals. No role migration or portal consolidation.
- Production deployment requires separate explicit approval.


## Phase 2 implementation status — schema-v2 publishing and admin retrieval

- Added `functions/cbt-exam-publisher.js` to validate question-format consistency and prepare public/private schema-v2 question arrays.
- Extended `adminSaveExam` with an explicit `schemaVersion: 2` branch. Schema-v1 requests continue through the original legacy implementation.
- Added supported schema-v2 formats: `mcq` (single-correct), `multiple-correct`, `numerical`, and `mixed` (at least two distinct types). Format may be derived from question types if omitted.
- Public question data is written to `exams`; correct answers, explanations, marking tables, numerical answers and tolerances are stored only in `examAnswerKeys`.
- Extended admin-only `adminGetExam` to return the private schema-v2 fields to the authenticated administrator while retaining the schema-v1 response shape.
- Published schema-v2 exams retain immutability. Multiple-correct/numerical/mixed V2 exams are draft-only until session and player integration is complete; both publishing and `startExam` enforce this gate. Schema-v2 single-correct exams remain compatible with the existing player.
- Added eight publisher tests and five mocked Firebase-callable tests. Combined Node suite: 26/26 passed (13 engine, 8 publisher, 5 callable).
- `node --check` passed for `functions/index.js` and `functions/cbt-exam-publisher.js`; repository JavaScript syntax scan passed; static security/architecture audit passed 35/35.
- Direct comparison confirms `src/public/js/exam-player.js`, `src/public/exam-player.html`, `src/public/style.css`, and `firestore.rules` remain byte-for-byte identical to Hotfix 10.
- `functions/index.js` is changed only for V2 publishing dispatch, admin-only V2 retrieval and the student-launch safety gate. The legacy schema-v1 publishing code path remains intact.

### Still not completed / not verified

- Firebase emulator callable tests and Firestore public/private write verification.
- Student typed `responses[]` lifecycle integration (create, resume, save, offline recovery, reconnect, manual submit, timer-expiry submit).
- Server-side schema-v2 grading wired into `submitExam`.
- Admin browser UI for creating/editing new question types.
- Student checkbox/numerical input UI and result review.
- Laptop and phone browser regression testing.
- Production build or deployment.


## Phase 3 implementation status — typed student session lifecycle

- Added `responses[]` for schema-v2 sessions while retaining `answers[]` for legacy/single-correct MCQs.
- Schema-v2 session creation initializes `responses[]` and stores display-order `questionTypes[]`; schema-v1 sessions retain their original stored shape.
- Active-session retrieval and schema-v2 resume payloads restore typed responses without exposing answer keys.
- Progress save validates typed responses against server-stored question types, preserves omitted response arrays, and retains progress revision conflict protection. Client-side typed offline cache/reconnect remains for Phase 4.
- Manual submission requires final typed responses for typed exams. Deadline submission grades only server-saved typed responses and ignores late client payloads.
- Server-side grading dispatches by question type, calculates question-specific maximum marks, records partial outcomes, and preserves duplicate-submission idempotency.
- The multiple-correct/numerical `startExam` safety gate remains active until student player UI integration.
- New mocked Firestore lifecycle tests cover restore, save, mismatch rejection, stale revisions, mixed grading, deadline submission, idempotency, V2 single-MCQ session initialization and typed launch gating.
- Combined Node suite: 40/40 passed. JavaScript syntax scan passed. Emulator build passed; 15-page emulator preflight passed. Static security/architecture audit passed 35/35.
- Byte comparisons confirm player JS, player HTML, player CSS and Firestore rules remain unchanged from Hotfix 10.
- Actual Firebase Emulator runtime, typed client-side offline cache/reconnect, and browser/device testing remain outstanding. No production build or deployment has been performed.
