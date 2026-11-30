# PMC V13.3 Alpha — Phase 2 Backend Integration

**Baseline:** V13.2 Alpha Hotfix 10  
**Phase:** Firebase publishing and admin retrieval integration  
**Release status:** Development only; no production deployment authorized.

## Scope completed

Phase 2 connects schema-v2 question normalization to the existing Firebase callable boundary for examination creation and administrator retrieval.

### 1. Schema-v2 publishing

- `adminSaveExam` remains administrator-gated through the existing `requireAdmin` check.
- Requests explicitly identify `schemaVersion: 2`; requests without it continue through the original schema-v1 path.
- The callable validates the question set using `cbt-question-engine.js` and `cbt-exam-publisher.js`.
- Supported formats are `mcq` (single-correct only), `multiple-correct`, `numerical`, and `mixed` (at least two distinct question types).
- If the format is omitted, the server derives it from the question types.
- Public questions are written to `exams/{examId}`. Correct answers, multiple-correct marking tables, numerical answer/tolerance and explanations are written separately to `examAnswerKeys/{examId}`.
- Published schema-v2 exams are immutable under the same policy as the legacy path. Changing questions, answers, timing or marking requires a new exam.
- Safety gate: schema-v2 exams containing multiple-correct or numerical questions may be saved as drafts, but publication is blocked until student session and player support is integrated. `startExam` also rejects such a schema-v2 exam defensively. Schema-v2 single-correct exams remain compatible with the existing student player.

### 2. Administrator retrieval

- `adminGetExam` remains administrator-gated.
- Schema-v2 questions are returned with their private answer-key fields merged into the admin-only response so a future editor can reload them.
- Schema-v1 retrieval retains its existing `correctIndex` and explanation shape.
- Student-facing `startExam`, resume, save and submit callables have not been extended in this phase; they do not return answer keys.

### 3. Backward compatibility

- The original schema-v1 `adminSaveExam` implementation remains the path for legacy requests and is unchanged apart from the new schema-version dispatch immediately before it.
- Existing schema-v1 public documents and private answer keys are not migrated or rewritten.
- `firestore.rules` is unchanged; clients still cannot directly read or write `examAnswerKeys`.
- Student player JavaScript, player HTML and CSS remain byte-for-byte identical to the Hotfix 10 baseline.

## Validation performed

- Node unit tests: 26 passed, 0 failed (13 Phase-1 tests, 8 publisher tests and 5 mocked-callable tests).
- `node --check functions/index.js`: passed.
- `node --check functions/cbt-exam-publisher.js`: passed.
- `python tools/javascript_syntax_check.py`: passed.
- `python tools/source_security_audit.py`: 35/35 static assertions passed.
- Direct file comparison against Hotfix 10: `src/public/js/exam-player.js`, `src/public/exam-player.html`, `src/public/style.css`, and `firestore.rules` are byte-for-byte identical.
- `functions/index.js` changes are limited to importing the schema-v2 publisher helpers, the additive schema-v2 publishing branch, and schema-aware admin retrieval. The legacy schema-v1 publishing block remains intact.

## Not performed / not yet verified

- Firebase emulator startup or callable integration test.
- Firestore emulator verification of public/private document writes.
- Actual admin browser workflow for schema-v2 create/reload.
- Student session `responses[]` integration, autosave, resume, manual submission or timer-expiry grading for new types. The publication safety gate remains in place until those paths are ready.
- Student player checkbox/numerical controls.
- Laptop/phone browser regression testing of V13.3.
- Production build or deployment.

## Next phase

Phase 3 should extend session lifecycle persistence with a separate typed `responses[]` array while preserving the legacy `answers[]` array. This phase must include create, resume, progress save, reconnect recovery, manual submit and deadline auto-submit semantics. Do not enable new question types for students until Phase 3 and later player integration are complete.
