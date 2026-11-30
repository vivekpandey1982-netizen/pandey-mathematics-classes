# PMC V13.3 Alpha — Phase 3: Student Session Response Integration

**Baseline:** PMC V13.2 Alpha Hotfix 10  
**Input branch:** V13.3 Alpha Phase 2 — Firebase publishing/admin retrieval  
**Release status:** Development only. No production deployment authorized.

## 1. Scope implemented

Phase 3 extends the backend session lifecycle with a typed `responses[]` array while retaining the existing `answers[]` array for single-correct MCQs.

### Session creation

- Schema-v2 sessions initialize `answers[]` to `-1` and `responses[]` to `null` in display order.
- Schema-v2 sessions also store `questionTypes[]` in display order and `schemaVersion: 2` for server-side response validation.
- Schema-v1 session creation retains its original stored shape; it does not gain V2 metadata.
- The `startExam` safety gate remains active for multiple-correct and numerical exams until the student player is integrated.

### Active-session retrieval and resume

- `getActiveExamSession` returns the saved `responses[]` for schema-v2 sessions.
- Legacy sessions continue to return their original fields and are not given an artificial typed response payload.
- The existing `startExam` resume path returns `responses[]` for schema-v2 sessions.
- Public question data only is returned; answer keys, marking rules, numerical correct answers and tolerances are not exposed.

### Progress save and reconnect

- `saveExamProgress` accepts an optional `responses[]` aligned to the display-order question list.
- Every typed response is validated against the server-stored question type.
- Single-correct questions must use `answers[]`; their corresponding typed response must be `null`.
- Multiple-correct responses accept only `{ type: 'multiple', selectedIndices: [...] }` with unique option indices in range.
- Numerical responses accept only `{ type: 'numerical', value: '...' }` with validated decimal text (or an empty string for an unanswered response).
- `null` represents an unanswered typed question.
- If the client omits `responses[]`, the server preserves the latest saved response array. A malformed or mismatched array is rejected.
- Existing `progressRevision` transaction checks, deadline checks, visited state, review markers, tab-switch count and answer array semantics remain in place.
- The backend accepts typed response arrays when the client synchronizes them after connectivity returns. The student player's local pending-response cache and reconnect UI have not yet been extended for typed values because the player JavaScript remains unchanged. Existing Hotfix 10 offline recovery for legacy `answers[]` is preserved.

### Manual and deadline submission

- Manual submission of a schema-v2 examination containing typed questions must include the final `responses[]` array.
- At deadline, the server ignores any late browser payload and grades only the latest server-saved `answers[]` and `responses[]`.
- The server reads private answer keys and grades each question by its type.
- Single-correct grading continues to use the existing correct/incorrect/unattempted marking scheme.
- Multiple-correct grading uses the private 16-combination rule table and its configured negative-score/zero-floor setting.
- Numerical grading uses the private decimal answer and inclusive tolerance.
- Maximum score is calculated from each question's own maximum marks for multiple-correct and numerical questions, and the existing general correct mark for single-correct questions.
- V2 result snapshots include typed student responses and post-submission correct-answer details. The private answer key is not included in start, resume or progress-save responses.
- Duplicate submission continues to return the already-created attempt rather than grading twice.

## 2. Compatibility and safety gates

- Schema-v1 sessions without `responses[]` continue to be interpreted as single-correct MCQ sessions.
- Schema-v1 progress writes do not add schema-v2 response metadata.
- Existing `answers[]` remains authoritative for single-correct questions.
- A typed question cannot smuggle a response through the legacy `answers[]` array.
- Multiple-correct/numerical publication and `startExam` launch remain blocked until student player controls and lifecycle integration are ready.
- The student player JavaScript, player HTML, layout CSS, and Firestore rules remain byte-for-byte identical to Hotfix 10.
- One main administrator and the three progressive admin portals remain unchanged.

## 3. Tests added

New `functions/test/cbt-session-v2.test.js` uses a mocked Firestore transaction layer to verify:

- Active session typed-response restoration without answer-key leakage.
- Typed response progress persistence and progress revision increment.
- Type mismatch rejection and legacy-answer-field enforcement.
- Stale progress revision rejection.
- Manual mixed-question grading and maximum-score calculation.
- Deadline submission grades only server-saved responses and ignores late client changes.
- Duplicate submission idempotency.
- Schema-v2 single-MCQ session creation initializes aligned response metadata.
- Typed question launch remains blocked until player integration.

These are Node tests against a mocked Firestore layer. They are not Firebase Emulator runtime tests.

## 4. Validation results

- Node test suite: 40 passed, 0 failed.
- JavaScript syntax scan: passed.
- Emulator build: passed, using `demo-pmc-mathematics-test`.
- Emulator HTML/module/Firebase preflight: 15 HTML pages passed.
- Static security/architecture audit: 35/35 assertions passed. The audit's grading assertion was updated to recognize the new shared server-side grading dispatcher; it remains a source-pattern check, not a penetration test.
- Direct comparison against the Hotfix 10 source confirms these files are byte-for-byte unchanged:
  - `src/public/js/exam-player.js`
  - `src/public/exam-player.html`
  - `src/public/style.css`
  - `firestore.rules`

## 5. Not performed / still pending

- Actual Firebase Emulator startup and Firestore callable integration.
- Client-side typed-response offline cache, pending-change replay and browser reconnect integration.
- Browser testing of save/resume/reconnect and deadline submission.
- Student checkbox and numerical input controls.
- Admin UI for marking-rule configuration.
- Laptop/phone V13.3 player regression testing.
- Production build or deployment.

The typed-question start/publish safety gates remain active. Hotfix 10 is preserved as the rollback baseline.
