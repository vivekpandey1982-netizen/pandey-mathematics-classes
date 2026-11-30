# PMC V13.3 Alpha — Implementation Specification

**Baseline:** PMC V13.2 Alpha Hotfix 10  
**Working branch:** V13.3 Alpha (separate copy)  
**Release status:** Development only; no production deployment authorized.

## 1. Non-negotiable preservation requirements

Hotfix 10 is the protected reference implementation. The following must not be redesigned or displaced:

- Fixed question icons: position, size, state colours and interaction.
- Question palette: arrangement, navigation and status semantics.
- Established question view range and independent question-content scrolling.
- Fixed action toolbar and its placement.
- Desktop/laptop layout, including the dedicated 58px action-toolbar grid row.
- Phone portrait and landscape layouts.
- Existing single-correct MCQ rendering and grading behaviour.
- Existing timer, progress revision, offline pending-state recovery, session restoration and server-side deadline submission semantics.

New answer controls must be rendered inside the existing `#questionScroll` content region. The surrounding player layout and toolbar must not be changed merely to accommodate new controls.

## 2. Source-confirmed Hotfix 10 architecture

- Editable web source: `src/public/`.
- Student player: `src/public/exam-player.html` and `src/public/js/exam-player.js`.
- Player layout: `src/public/style.css` plus the player page's scoped layout rules.
- Admin question builder: `src/public/secure-exam-admin.html`.
- Server-side publishing, session, save and grading: `functions/index.js`.
- Public examination documents: `exams/{examId}`.
- Private answer keys: `examAnswerKeys/{examId}`.
- Student sessions: `examSessions/{sessionId}`.
- Submitted attempts and answer review: `examAttempts/{attemptId}`.
- Existing single-MCQ response representation: `answers[]`, where `-1` means unanswered and `0..3` identifies the selected option.
- Progress writes use `progressRevision`; offline pending edits are cached in `sessionStorage` and synchronized after reconnection.
- Timer-expiry submission grades server-saved session responses, not unsynchronized browser-only edits.

## 3. Question schema and backward compatibility

Legacy schema-version-1 exams remain single-correct MCQ exams. Missing `questionType` on a legacy question is interpreted as `single`.

New schema-version-2 exams may contain:

- `single`: four options, one correct option.
- `multiple`: four options, two or more correct options.
- `numerical`: numeric text response, correct answer and non-negative tolerance.

Public question data contains only question text, options (when applicable), subject and question type. Correct answers, tolerances and marking rules remain in `examAnswerKeys`.

The legacy `answers[]` array remains unchanged and continues to carry single-MCQ responses. For new types it retains the `-1` placeholder. A separate aligned `responses[]` array stores typed responses:

- `null` for questions answered through the legacy single-MCQ `answers[]` field.
- `{ type: 'multiple', selectedIndices: [ ... ] }` for multiple-correct MCQs.
- `{ type: 'numerical', value: '...' }` for numerical answers.

The response array must have exactly the same length and order as the session question list. Server validation must check that each response type matches the corresponding public question type and reject extra fields, invalid indices, duplicate indices, non-finite numbers and malformed values.

## 4. Multiple-correct marking

Each multiple-correct question stores its correct option indices and an explicit marking-rule table in the private answer key. The table is authoritative: the server calculates the selected-option combination's outcome relative to that question's correct set, then applies the configured score.

The admin editor must make the consequences of each response category visible before publication. At minimum, the rule configuration must distinguish:

- Fully correct selection (all correct options and no incorrect options).
- Partially correct selection (one or more correct options selected, no incorrect options selected, but not all correct options selected).
- Selection containing one or more incorrect options.
- Unanswered.

Where the administrator chooses more detailed combination rules, the table may distinguish the number/pattern of correct and incorrect selections. It must not silently assume a single universal formula.

The admin can configure zero or negative marks for incorrect selections. A separate setting determines whether a negative question score is permitted or floored at zero. The final question score must follow the saved table and this setting exactly.

A JEE Advanced-style preset may be offered as a starting template, but it must be explicitly labelled with its applicable pattern/year or as a configurable simulation. It must not be presented as one immutable formula for every JEE Advanced paper or year. Admins can inspect and edit the generated rules before publication.

## 5. Numerical answer rules

Each numerical question stores privately:

- Correct answer as a validated decimal string.
- Non-negative tolerance as a validated decimal string.
- Correct, incorrect and unattempted marks according to the configured exam policy.

The student response is stored as text to preserve the entered decimal representation. The server accepts only a strict finite decimal/scientific-notation grammar, trims surrounding whitespace, rejects commas and non-numeric tokens, and evaluates the inclusive condition `abs(response - correctAnswer) <= tolerance`.

The accepted tolerance must be applied server-side only. The client must not receive the correct answer or tolerance before submission.

## 6. Session lifecycle changes

The new `responses[]` field has been added to backend session creation, retrieval, progress persistence and submission for schema-v2 sessions. Student player/local-cache integration remains a later phase. It must be handled consistently in:

- New session creation.
- Active session retrieval and refresh restoration.
- `saveExamProgress` validation and writes.
- Local pending-state cache and restoration.
- Reconnection synchronization.
- Manual submission.
- Timer-expiry submission.
- Submitted attempt snapshot and answer review.

Legacy sessions without `responses[]` must continue to load as single-MCQ sessions with an all-null response array. Existing `answers[]`, `visited[]`, `marked[]`, `currentQuestionIndex` and `progressRevision` semantics must remain intact.

At deadline, the server must grade only the latest server-saved `answers[]` and `responses[]`. Browser-only pending changes must never be accepted after expiry merely because the client submits them.

## 7. Student player changes

- Single-correct questions continue to use the existing radio-button renderer and answer storage.
- Multiple-correct questions use checkbox controls in the existing question content area.
- Numerical questions use a numeric-entry control in the existing question content area; the response is stored as a string.
- `isAnswered(questionIndex)` must replace assumptions that `answers[i] >= 0` is the only definition of an answered question.
- Palette status, summary counts, clear-response, unanswered confirmation and answer review must recognise all three response types.
- Fixed icons, palette dimensions, question view range, toolbar and outer layout remain unchanged.

## 8. Server-side grading and result review

- Legacy single-MCQ grading remains on its existing path.
- Multiple-correct scores are resolved from the private rule table.
- Numerical responses are compared with the private correct answer and tolerance.
- Maximum possible score must be calculated from each question's configured maximum marks, not by assuming every question shares the single-MCQ positive mark.
- Result snapshots must identify question type, student's response, correct response (only in the post-submission result), status and marks awarded.
- Subject breakdown, totals, percentage, correct/incorrect/unattempted counts and admin/student result history must remain internally consistent.
- Duplicate submission must continue returning the existing attempt rather than awarding marks twice.

## 9. Security requirements

- Public exam documents and student callables never expose answer keys, numerical tolerance or marking rules.
- Admin-only callables are the only path to retrieve private answer keys.
- Server validates every submitted response against the published question structure.
- Client-supplied scores are never trusted.
- Existing Firestore denial for direct client access to `examAnswerKeys` remains in force.
- Published exam immutability is preserved; changed questions or marking rules require a new exam.

## 10. Implementation sequence

1. Add pure server-side schema validators and grading helpers with unit-testable inputs. (Phase 1 complete.)
2. Add schema-version-2 publishing and admin retrieval while retaining schema-version-1 support. (Phase 2 complete.)
3. Add `responses[]` to schema-v2 session creation, retrieval and progress persistence. (Phase 3 backend complete.)
4. Add manual and timer-expiry grading for the new response types. (Phase 3 backend complete.)
5. Extend admin question creation and marking configuration.
6. Extend the player renderer, local cache, palette, clear-response and result review. (Integrated in current development branch; runtime verification pending.)
7. Extend admin question authoring and marking configuration. (Integrated in current development branch; runtime verification pending.)
8. Build emulator output and run static/security checks. (Completed for current branch.)
9. Run actual Firebase Emulator tests, then laptop and phone regression tests against Hotfix 10 reference behaviour. (Pending.)

## 11. Acceptance criteria

- Existing schema-version-1 single-MCQ exams load, save, resume, submit and grade exactly as before.
- New single, multiple and numerical questions publish with private answer keys.
- All supported multiple-correct response categories receive the exact configured marks.
- Negative marking and zero-floor settings both work exactly as configured.
- Numerical tolerance boundaries are inclusive and tested immediately inside, on and outside the boundary.
- New responses survive refresh, offline pending recovery and reconnection.
- Timer expiry grades only server-saved responses.
- Student access to private keys is denied.
- No visual or interaction regression in fixed icons, question palette, question view range, action toolbar, laptop layout or phone portrait/landscape layouts.
- No production build, deployment or production Firebase operation without separate explicit approval.

## 12. Known documentation mismatch to correct in V13.3 branch

The inherited V13.2 architecture document contains older admin-consolidation and role-model roadmap notes. They do not override the current project decisions: retain the three progressive admin portals and one main administrator. V13.3 documentation must carry forward those decisions and must not initiate portal consolidation or role migration.

## 13. Phase 1 implementation checkpoint — pure backend helpers

Implemented in the separate V13.3 branch:

- `functions/cbt-question-engine.js` provides Firebase-independent validators and grading helpers.
- Schema-v2 normalization separates public question content from private answer-key data for single, multiple and numerical questions.
- Multiple-correct rules require an explicit score for all 16 possible four-option combinations. The unanswered combination must award zero. A per-question `allowNegativeScore` flag determines whether a negative table score is retained or floored at zero.
- Numerical answers and tolerances are validated as decimal strings. Tolerance comparison uses exact base-10 integer arithmetic and includes the tolerance boundary.
- Typed response validation rejects mismatched response types, duplicate option indices, malformed numeric strings and unsupported extra fields.
- `functions/test/cbt-question-engine.test.js`: 13 tests passing with Node's built-in test runner.

This is a pure helper layer only. It is not yet wired into Firebase callables or Firestore writes. `functions/index.js`, `src/public/js/exam-player.js`, `src/public/exam-player.html` and `src/public/style.css` remain unchanged from the Hotfix 10 baseline. Static checks passed; emulator runtime and browser/device testing have not yet been performed.


## Current integrated development checkpoint
The student player and admin builder have been extended in the separate V13.3 working copy. New answer controls remain within the existing question scroll area. Typed response arrays are included in local pending-state cache/restore, progress saves and manual submission; deadline submission remains server-authoritative. The current code passes the 50-test Node suite (43 backend tests plus 7 player/admin source-contract tests), syntax scan, emulator build, 15-page preflight and 35/35 static security assertions. Actual Firebase Emulator runtime, browser interaction, and laptop/phone regression are still pending. The emulator-only publish/start path is enabled for end-to-end testing; outside the Firebase Emulator, multiple-correct and numerical publish/start remains gated until those tests are completed.
