# PMC V13.3.2 — Version Register

| Build | Status | Scope |
|---|---|---|
| V13.1.1 | Preserved baseline | Previous tested platform; do not modify. |
| V13.2 Alpha | Development | Consolidated source and dedicated CBT architecture. |
| V13.2 Hotfix 1 | Superseded | Visible auth/active-session verification state. |
| V13.2 Hotfix 2 | Superseded | Active-session message state correction. |
| V13.2 Hotfix 3 | Superseded / reference | CBT visual parity and core navigation checks. |
| V13.2 Hotfix 4 Port Fix | Previous local package | Answer-review MathJax and isolated Hub/UI ports. |
| V13.2 Hotfix 4 Mobile LAN Test | Superseded test baseline | Same Hotfix 4 app; separate ports, LAN-bound Hosting/Auth/Firestore/Functions and dynamic browser SDK host. No production deployment. |
| V13.2 Hotfix 5 Responsive Layout | Prepared for retesting | Targeted mobile question-card scrolling, action-row containment, reduced palette allocation and viewport-height fallbacks. CBT engine and question renderer unchanged. |

## Validation status — Hotfix 5 Responsive Layout

- Build completed with the demo Firebase project.
- 15 HTML pages passed asset/module preflight.
- 35/35 source-pattern security/architecture assertions passed.
- External and inline JavaScript syntax checks passed.
- Firebase configuration JSON parsed successfully.
- LAN host mapping confirmed in source.
- Actual Firebase emulator startup and phone browser connection remain unverified until run on the Windows laptop and phones.

## Ports

Hosting 5500; Functions 5501; Hub 5502 (loopback only); UI 5503 (loopback only); Firestore 8580; Auth 9599.

## Hotfix 5 runtime status

- Static build and checks passed.
- Browser visual verification after the CSS change is pending on the user's Windows laptop, iPhone and Android phone.


## V13.2 Alpha Hotfix 6 — Landscape Toolbar Correction (25 Nov 2026)

- Scope: CSS-only landscape correction in `src/public/exam-player.html`; mirrored to emulator output by the emulator build.
- For touch devices in landscape with a short viewport, the question card uses a flex column so the question scroll region yields space to the persistent 2x2 action toolbar.
- The action toolbar is explicitly kept visible above the card edge; the right-side palette remains in the existing two-column layout.
- Portrait layout, CBT JavaScript, grading, autosave, timer, question renderer, and Firebase configuration were not changed.
- Validation: emulator build completed; JavaScript syntax checks passed; HTML/module/Firebase/port preflight passed; HTML parse and targeted CSS/toolbar assertions passed.
- Not yet verified: actual browser rendering on the user's device after package replacement. Emulator runtime and production deployment were not performed.


## V13.2 Alpha Hotfix 7 — Responsive Stabilization
- New isolated responsive layout rules for phone portrait and phone landscape.
- Portrait question palette occupies its own grid row; it no longer overlays the question action toolbar.
- Landscape keeps the question/action panel on the left and palette on the right.
- Desktop default layout is retained; only existing compact-height desktop rules remain.
- No CBT JavaScript, grading, session, Firestore rules, or MathJax renderer changes.
- Static validation performed; physical-device verification remains required.


## V13.2 Alpha Hotfix 8 — Laptop Action-Toolbar Stabilization

- Based on the user-tested Hotfix 7 package.
- Adds a desktop/laptop-only (`min-width:681px` and `pointer:fine`) layout rule that reserves the question action toolbar as a non-shrinking grid row.
- Keeps long question content in the independently scrollable question region.
- Mobile portrait and landscape CSS blocks are retained unchanged.
- CBT JavaScript is unchanged.
- Static checks only; laptop browser verification at 100% zoom remains pending.


## V13.2 Alpha Hotfix 9 — Desktop Toolbar Sizing and Colour Polish (25 Nov 2026)

- Based on the user-tested Hotfix 8 package.
- Desktop/laptop only (`min-width:681px` and `pointer:fine`): action toolbar has a fixed 58px row and buttons have a consistent 40px height, preventing short-question stretching while keeping the toolbar visible for long questions.
- Toolbar background uses a subtle light blue-grey; existing white/outlined Clear Response and Previous, purple Mark for Review, and blue Save & Next identities are retained.
- Mobile portrait and landscape media-query blocks are unchanged.
- CBT JavaScript, MathJax configuration, Firebase configuration, grading and session logic are unchanged.
- Static checks only; browser/device verification is still required.

## V13.2 Alpha Hotfix 10 — Desktop Viewport Stabilization (25 Nov 2026)

- Source baseline: uploaded `PMC_V13.2_Alpha_Hotfix10_Desktop_Viewport_Stabilization(2).zip`.
- Desktop/laptop viewport stabilization; the user confirmed local viewport testing through 10 questions.
- The user separately confirmed offline answer-recovery testing is already completed. Other test outcomes must not be inferred from the package's generic test plan.
- Hotfix 10 remains preserved and is the V13.3 reference/rollback baseline.

## V13.3 Alpha — Backend Phase 1: Pure Validation and Grading Helpers

- Created a separate development copy; SHA-256 comparisons confirm that `functions/index.js`, `src/public/js/exam-player.js`, `src/public/exam-player.html`, and `src/public/style.css` match the uploaded Hotfix 10 archive at branch creation.
- Added `functions/cbt-question-engine.js`, a Firebase-independent helper module for schema-version-2 question normalization, typed-response validation, multiple-correct rule-table grading, and numerical tolerance grading.
- Multiple-correct rule tables explicitly cover all 16 possible four-option response combinations. Negative scores may be permitted or floored at zero according to the private rule configuration; unanswered is required to award zero.
- Numerical comparison uses decimal-string arithmetic with inclusive tolerance boundaries.
- Added 13 Node built-in unit tests; all 13 pass.
- JavaScript syntax checks passed.
- Existing static security/architecture audit passed 35/35 assertions.
- The helper layer is not yet wired into Firebase callable endpoints. Existing `functions/index.js`, player JavaScript and CSS remain unchanged. No emulator runtime test or production deployment was performed for V13.3.

## V13.3 Alpha — Backend Phase 2: Schema-v2 Publishing and Admin Retrieval

- Added `functions/cbt-exam-publisher.js` to prepare schema-v2 public/private question arrays and enforce question-format consistency.
- Extended `adminSaveExam` with an explicit `schemaVersion: 2` branch for single-correct, multiple-correct, numerical and mixed exams. Legacy requests continue through the original schema-v1 code path.
- Public questions are stored in `exams`; correct answers, multiple-correct marking rules, numerical correct answers/tolerances and explanations remain in `examAnswerKeys`.
- Extended admin-only `adminGetExam` to reload schema-v2 private question data while preserving the legacy schema-v1 response shape.
- Published schema-v2 exam immutability is enforced; changed exam structures require a new exam.
- Added eight publisher tests and five mocked Firebase-callable tests. Combined Node test suite: 26/26 passed (13 engine, 8 publisher, 5 callable).
- JavaScript syntax check passed; static security/architecture audit passed 35/35.
- `firestore.rules`, `src/public/js/exam-player.js`, `src/public/exam-player.html`, and `src/public/style.css` remain byte-for-byte identical to Hotfix 10.
- A safety gate permits V2 draft storage but blocks publication of multiple-correct/numerical exams until the student session and player paths are integrated; `startExam` independently rejects these unsupported V2 types. V2 single-correct exams remain launch-compatible.
- No Firebase emulator runtime test, student session integration, player integration, production build or deployment has been performed.


## V13.3 Alpha — Backend Phase 3: Typed Student Session Lifecycle

- Added aligned backend `responses[]` storage for schema-v2 sessions while retaining the existing `answers[]` array for single-correct MCQs.
- Schema-v2 sessions store display-order `questionTypes[]` and schema version metadata. Schema-v1 session creation and progress writes retain their original stored shape.
- Extended active-session retrieval, start/resume payloads and progress persistence to restore and validate typed responses.
- Typed response validation is bound to server-stored question types. Multiple-correct responses store unique option indices; numerical responses store validated decimal text; `null` means unanswered. Typed responses cannot be submitted through the legacy answer array.
- Extended manual submission and deadline submission to grade using private answer keys. Deadline submission grades only server-saved responses and ignores late client payloads.
- Added question-type-aware result snapshots, per-question maximum marks, partial-result counts and idempotent duplicate-submission coverage.
- Retained the `startExam` safety gate for multiple-correct/numerical exams until student player integration is complete.
- Node suite: 40/40 passed, including mocked Firestore callable lifecycle tests. JavaScript syntax scan passed. Emulator build and 15-page preflight passed. Static source security/architecture audit: 35/35.
- Direct byte comparison confirms `src/public/js/exam-player.js`, `src/public/exam-player.html`, `src/public/style.css`, and `firestore.rules` remain unchanged from Hotfix 10.
- Not yet performed: actual Firebase Emulator runtime/callable testing, client-side typed offline cache/reconnect integration, browser lifecycle testing, player UI integration, laptop/phone V13.3 testing, production build or deployment.


## V13.3 Alpha — Integrated Player/Admin checkpoint (25 Nov 2026)

- Working copy recovered from the Phase 3 archive and created separately from the Hotfix 10 reference. Hotfix 10 source remains untouched.
- Extended `src/public/js/exam-player.js` to render single-correct radio controls, multiple-correct checkboxes and numerical text input inside the existing question scroll region.
- Added `isAnswered` semantics for palette/summary/unanswered confirmation, and typed-response handling in progress snapshots, sessionStorage pending cache/restore, save calls, manual submission and post-submission answer review.
- Extended `src/public/secure-exam-admin.html` with per-question type selection, multiple-correct answer selection and editable 16-combination marking rules, negative-score/zero-floor control, numerical answer/tolerance/mark configuration, and mixed-format validation. JEE Advanced-style option is explicitly an editable simulation template, not a universal official formula.
- Added only small typed-input styles inside the existing question content region. `src/public/style.css`, Firestore rules, and player outer layout/grid/toolbar rules remain unchanged.
- Node test suite: 50/50 passed (43 backend unit/mocked-callable tests plus 7 player/admin source-contract tests). JavaScript syntax scan passed. Emulator build completed for `demo-pmc-mathematics-test`; 15-page preflight passed; static security/architecture audit passed 35/35.
- **Not yet verified:** actual Firebase Emulator startup/callable integration (Firebase CLI is not installed in the current execution environment), browser interaction, typed offline/reconnect in a browser, laptop/phone portrait/landscape rendering, and end-to-end publish/start/submit for new question types.
- Multiple-correct/numerical publish and launch are enabled only when the Firebase Functions Emulator sets its emulator runtime flag; outside the emulator, the safety gate remains active until runtime/regression sign-off. No production build or deployment.


## V13.3.2 — Production Candidate / Dependency Refresh (26 Nov 2026)

- Based on V13.3 Alpha Integrated; delivered as a separate complete package.
- Cloud Functions dependencies updated to firebase-admin ^14.5.1 and firebase-functions ^7.4.0; Node.js 22 retained.
- Existing CBT source, legacy schema-v1 path, schema-v2 single-correct path, Firestore rules and configuration retained.
- Multiple-correct/numerical production publish/start safety gates intentionally retained; emulator use remains enabled.
- Setup-and-test Windows batch file included; it installs dependencies, runs backend tests and npm audit only. It does not deploy.
- Prior upgraded dependency test copy: 50/50 tests passed; npm audit reported zero vulnerabilities. Isolated emulator initialized all six callable functions under Node.js 22.23.4.
- Deferred: authenticated callable-to-Firestore integration using upgraded dependencies; formal browser/device regression for typed exams; production deployment verification.
- No production data migration or deployment performed.


## V13.3.2 — Firebase Production Preparation (26 Nov 2026)

- Release candidate prepared from the preserved V13.3 Alpha integrated source and V13.2 Hotfix 10 baseline.
- Production and emulator builds regenerated from the canonical `src/public` source; each build contains 21 files.
- Production Firebase profile targets `pandey-mathematics-classes` and Functions region `asia-south2`; emulator profile targets the demo project.
- All six callable Cloud Functions are exported by `functions/index.js`.
- Schema-v2 production publishing supports single-correct, multiple-correct, numerical and mixed examinations; no owner UID allowlist remains.
- Static security/architecture audit: 35/35; JavaScript syntax check passed; 15-page HTML preflight passed.
- The user previously confirmed 50/50 backend tests, zero npm audit vulnerabilities, and successful startup of the upgraded Functions Emulator.
- Full authenticated callable-to-Firestore integration against the upgraded Functions and live Firebase deployment have not been performed from this workspace.
- Production Firestore rules/indexes are intentionally not included in the deployment target because the user previously confirmed the published rules are working. They must not be redeployed without a separate comparison and approval.
- Corrected the Contact page WhatsApp link to the institute contact number already used on the home page.
- No live Firebase deployment was performed while preparing this release.


## V13.4 — Admin Re-evaluation (30 Nov 2026)

- Added individual submitted-attempt re-evaluation with question-level marks/status validation and before/after audit history.
- Added answer-key correction with a read-only preview, score-impact summary, explicit apply confirmation, transactional update of the private key and submitted attempts, and an exam-wide audit record.
- Supports single-correct, multiple-correct (including maximum marks and all 16 selection rules), and numerical answer/tolerance corrections.
- Exam-wide apply is limited to 200 submitted attempts per exam; larger batches abort without writes.
- Added Admin-only audit retrieval combining individual and exam-wide re-evaluation events.
- Four callable functions were deployed separately to the live Firebase project with owner approval: `adminRegradeExamAttempt`, `adminPreviewExamAnswerKeyCorrection`, `adminApplyExamAnswerKeyCorrection`, and `adminGetExamAttemptAudit`.
- The owner confirmed successful live-connected preview testing of Admin re-evaluation, answer-key correction, audit history, and student-side updated results.
- Incremental V13.4 changes since the V13.3.3 checkpoint modify only `functions/index.js` and `src/public/secure-exam-admin.html`; student CBT page/player files, Firestore rules and indexes are unchanged by this incremental feature work.
- Review-branch maintenance: both Windows deployment helpers now explicitly target the six core CBT functions rather than the entire Functions codebase. New automated tests cover individual re-evaluation, read-only preview, batch apply and attempt isolation, stale-preview rejection, the 200-attempt cap, Admin-only access, and deployment-script scope.
- The owner confirmed 58/58 tests passed before the tab-switch policy enhancement. Four additional regression tests now cover graduated student warnings, Admin visibility, monotonic counter persistence, and the three-event review flag; the expanded suite requires a fresh run in the owner's Node.js 22 environment before sign-off.
- PR #1 remains open and unmerged. The production website has not been deployed. Any future merge to `main` or production website deployment requires separate explicit owner approval.


## V13.4 Enhancement — Graduated CBT Tab-Switch Warnings (30 Nov 2026)

- Implemented the owner-approved warning policy in the review branch.
- The student sees a blocking acknowledgement dialog on return to the exam screen: first warning at event 1, strong warning at event 2, final warning and administrator-review notice at event 3, and a reminder for every later event.
- Warning acknowledgement state is retained for the current browser tab/session so previously acknowledged events do not repeatedly trigger the same warning after an ordinary refresh.
- Screen-leaving counts are cached with pending local progress and sent through the existing progress/submission flow.
- Backend progress writes keep the count monotonic; at three or more events the session and submitted attempt store `tabSwitchReviewFlag: true`.
- Admin secure-exam reports display the screen-leaving count and flag attempts for review from the third event onward.
- The timer continues; no marks are deducted; no attempt is automatically submitted or cancelled because of screen leaving.
- Browser visibility events are an activity signal only. They may also occur for calls, app switching, locking the device, or browser minimization; the review flag is not a finding of cheating.
- Two backend regression tests and two student/Admin source-contract tests were added. Physical-device testing of first/second/third/fourth event messaging and refreshed/offline recovery remains required.
- Changes are limited to the V13.4 review branch. No new Firebase deployment, merge to `main`, or production website deployment was performed.
