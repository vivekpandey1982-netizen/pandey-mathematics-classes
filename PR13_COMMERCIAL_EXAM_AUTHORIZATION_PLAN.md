# PR13 — Commercial Exam Authorization V1

## Goal
Allow an active commercial student with an active lifetime entitlement to retrieve, start, resume and complete only the Secure CBT examinations mapped to a purchased test series. Preserve the existing PMC student authorization path and the current CBT player UI.

## Branch and release boundaries
- Branch: `feature/commercial-exam-authorization-v1`
- Base: `feature/commercial-test-series-entitlements-v1` (PR12).
- PR10, PR11 and PR12 remain open and unmerged.
- PR13 remains a Draft until automated tests, staging deployment and browser validation are complete.
- No production Firebase, Hosting, Cloudflare production deployment, or merge to `main` / `cloudflare-preview` without explicit approval.

## Current architecture findings
- Commercial identities live in `commercialStudents/{uid}`; they are intentionally not PMC enrolment records in `students/{uid}`.
- Active lifetime entitlements live in `commercialEntitlements/{sha256(uid:seriesId)}`.
- A series maps tests through `testSeries/{seriesId}.tests[].examId`.
- The existing PMC centre is `secure-exam.html`; its player is `exam-player.html`.
- Existing `startExam`, `getActiveExamSession`, `saveExamProgress` and `submitExam` currently require an approved PMC student. Existing PMC portal and CBT UI must remain unchanged.
- Commercial dashboard currently lists purchased tests but does not provide a secure exam launch flow.

## Authorization policy
1. Commercial account must be authenticated, email-verified, and have an active `commercialStudents/{uid}` profile.
2. The requested exam must exist, be published, be commercial/both audience, match the commercial student's class, and be mapped to at least one active entitlement-owned series.
3. The entitlement document must be active at the point exam details are returned and again inside the transaction that creates a new exam session.
4. Exam schedule, manual close, attempt limits, single-active-session lock, question/answer-key separation and server-side grading continue to apply.
5. An active session may be resumed only by its owning UID and only if the associated exam remains part of an active entitlement. Revocation must block new starts and new session retrieval. Define whether already-started sessions may finish; default proposal is allow the owner to save/submit an already-created session to avoid destroying an in-progress attempt, while preventing new sessions.
6. Never trust a client-supplied series ID, class, student name, entitlement status or exam access type. Resolve ownership and mapping on the server.
7. Do not grant commercial access through PMC `students/{uid}` records or weaken existing PMC approval checks.

## Implementation scope
### Backend
- Add server-only helpers to validate an active commercial profile and resolve the series/entitlement that owns an exam.
- Add commercial exam discovery callable returning only safe metadata for exams mapped to the caller's active entitlements.
- Extend secure session start/resume handling to support commercial profiles without changing the approved-PMC branch's behavior.
- Bind commercial session records to the account type and the owning series/entitlement for auditability.
- Ensure progress and submission endpoints accept only the authenticated owner of an existing valid session; retain existing server-side grading and answer-key protections.
- Ensure all exam retrieval paths used by commercial clients enforce entitlement. Never return private answer keys.
- Preserve current attempt counters, session locks, schedule/manual-close rules and existing PMC behaviour.

### Frontend
- Add start-exam actions to the existing commercial dashboard test list, using server-returned exam IDs.
- Provide a commercial entry path into the existing Secure CBT player flow. Do not add a fourth card to the PMC student portal and do not redesign the CBT player.
- Keep commercial identity handling separate from PMC student login/profile checks.
- Display schedule/closed/attempt-used states based on server-authoritative exam metadata.
- Use a server callable for commercial attempt history if required; do not loosen Firestore rules to expose commercial records.

### Firestore rules
- Keep answer keys, sessions, participation and locks server-owned.
- If any client read rule is needed for commercial history, scope it strictly to the authenticated owner and active commercial profile; prefer callable endpoints where practical.
- Do not broaden PMC exam/session/attempt permissions.

## Automated test requirements
- Active entitled commercial student can discover only mapped exams from active owned series.
- No entitlement, revoked entitlement, another student's entitlement, unmapped exam, wrong class, PMC-only exam, unpublished exam and malformed IDs are denied.
- New session creation rechecks entitlement transactionally (including concurrent revocation).
- Commercial student cannot retrieve answer keys or another student's session/attempt.
- Resume, progress save and submit enforce session ownership and the chosen revocation policy.
- Schedule, manual close, attempt limits, single-active-session lock, grading and typed-response behavior remain correct.
- Approved PMC students retain existing discovery/start/resume/save/submit behavior unchanged.
- Unauthenticated and unverified commercial identities are denied.
- Existing Functions tests, Firestore Rules Emulator tests and staging build pass.

## Staging validation
- Deploy only the explicitly approved PR13 functions to Firebase project `pmc-staging-2014`.
- Validate purchased student can start, resume, save, submit and view their result.
- Validate a non-purchaser and a revoked purchaser cannot start the same commercial exam.
- Validate an unrelated PMC student cannot enter commercial-only exams and existing PMC Secure CBT regression flows still work.
- Validate desktop, mobile portrait and mobile landscape without changing the player layout.

## Out of scope
- Payment, refunds and entitlement lifecycle administration (PR12).
- New test-series marketplace features, external-institute platform (Stage 2), analytics redesign, or CBT player redesign.
- Production deployment or any PR merge.
