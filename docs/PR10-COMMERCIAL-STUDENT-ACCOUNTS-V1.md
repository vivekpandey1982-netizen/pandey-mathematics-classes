# PR10 — Commercial Student Accounts V1

## Status
Architecture and implementation specification. This document is the first PR10 checkpoint; it does not itself add registration, login, or dashboard behavior.

## Goal
Introduce a distinct commercial-student experience while reusing PMC's existing Firebase Authentication project and Secure CBT platform. Commercial account/profile data must remain separate from PMC institute-enrolment records.

## Existing capabilities to reuse
- Firebase Authentication already powers the PMC student login.
- `students/{uid}` is the existing PMC enrolment/approval profile and must not be repurposed for commercial purchasers.
- PR7 already provides the public Test Series catalogue, admin series manager, exam audience metadata (`pmc`, `commercial`, `both`), and `getPublicTestSeries`.
- PR7 already provides `getMyTestSeries` for the existing PMC student context; it must not be treated as a commercial entitlement check.
- The existing Secure CBT engine, attempts, grading and PR8/PR9 performance reporting remain the single examination/reporting system.
- PR10 must not create a second catalogue, question bank, exam engine, grading pipeline, or performance-report implementation.

## User experience
Create separate commercial routes:
- `commercial-register.html`
- `commercial-login.html`
- `commercial-dashboard.html`

The existing `student-login.html`, `student-portal.html`, PMC approval workflow, portal cards, and CBT player must remain unchanged.

The commercial dashboard in PR10 is an account shell. It shows the student's profile and a clear empty state explaining that purchased series will appear after the purchase feature is introduced. Do not add payment controls or pretend that purchases can be made in PR10.

## Identity and profile model
Use the existing Firebase Authentication identity. Store the commercial profile separately at:

```
commercialStudents/{uid}
  uid
  fullName
  email
  class
  accountStatus       // active | suspended
  emailVerified       // last server-observed value; not a client authority
  createdAt
  updatedAt
  profileVersion
```

Rules:
- The Firebase Auth UID is the document ID; one person has at most one commercial profile per Auth identity.
- Never create or modify `students/{uid}` as a side effect of commercial registration.
- Existing PMC students who use the same email/Auth account may add a `commercialStudents/{uid}` profile after authenticating. They keep their existing `students/{uid}` profile and PMC permissions.
- Do not create a second Firebase Auth identity for an email that already has an account. If registration returns `auth/email-already-in-use`, direct the user to sign in with that account and complete commercial-profile setup.
- Do not infer PMC approval from a commercial profile, or commercial access from a PMC student profile.
- Email verification is required before a commercial profile becomes active. The registration flow sends Firebase's verification email; after verification, the authenticated user completes/refreshes profile setup. The backend checks the verified token claim, not a browser-supplied boolean.
- Class is profile metadata only in PR10. It must not itself grant access to any examination.

## Backend contract
Implement callable functions in the existing `functions/index.js` and existing Functions deployment package (no parallel Firebase project or second Functions codebase):

1. `completeCommercialStudentRegistration`
   - Requires Firebase Authentication.
   - Requires `request.auth.token.email_verified === true`.
   - Uses UID and email from the verified auth token; ignores/rejects client attempts to choose another UID/email or set privileged fields.
   - Validates full name and class against the supported PMC class range 6–12.
   - Creates `commercialStudents/{uid}` if absent; idempotently returns the existing profile if already created.
   - Does not overwrite a suspended account or silently reactivate it.
   - Does not write to `students`, `testSeries`, `exams`, purchases, or entitlements.

2. `getCommercialStudentProfile`
   - Requires Authentication and a commercial profile for the caller.
   - Returns only the caller's safe profile fields.
   - Rejects suspended profiles.

Keep authorization helpers separate from `requireApprovedStudent`; commercial users must not be forced to have an approved PMC `students/{uid}` document. Do not weaken or change existing PMC callable guards.

## Firestore security
Add a narrowly scoped `commercialStudents/{uid}` rule:
- A signed-in user may read only their own profile.
- Client create, update and delete are denied; trusted Functions/Admin SDK own writes.
- Admin read access may use the existing, narrowly defined PMC admin identity helper if already present.
- No broad student access and no change to existing `students`, `exams`, `examAttempts`, `examSessions`, or answer-key rules.
- Default deny remains in force.

## Frontend behavior
- Registration creates Firebase Auth credentials, sends verification email, and explains that the user must verify before completing profile setup.
- Existing-account path: sign in, verify email, then complete the commercial profile without making a duplicate Auth account.
- Login signs in and asks the backend for the commercial profile. If no profile exists, offer profile completion; do not redirect a PMC-only student into the commercial dashboard without explicit profile setup.
- Dashboard verifies the account with the callable before showing account data.
- Sign-out uses Firebase Auth.
- Provide accessible loading, validation, and error states; do not display raw backend stack traces.
- No payment, order, purchase, entitlement, refund, or test-start functionality in PR10.

## Test plan
Automated Functions tests:
- unauthenticated calls rejected;
- unverified email rejected;
- verified user can create own profile;
- repeated registration is idempotent;
- client-supplied UID/email cannot impersonate another identity;
- invalid class/name rejected;
- suspended profile is not reactivated by registration;
- commercial registration does not create/change `students/{uid}`;
- profile callable returns only caller profile, requires a verified token email, matches the verified email to the stored profile email, and rejects suspended accounts;
- unit tests exercise the shared verified-identity guard for unauthenticated, unverified, missing-email, and email-mismatch cases;
- existing PMC callables retain their current approval checks;
- Firestore rules source checks: owner-only reads and server-only writes;
- Firestore Rules Unit Testing runs against the Firestore Emulator in both CI and the staging Functions deployment gate. Verified cases: owner read allowed; cross-user and unauthenticated reads denied; owner create/update/delete denied; admin read allowed; admin client write denied. Do not deploy rules to production.

Frontend/build checks:
- registration, verification, existing-account setup, login, dashboard, logout, and error states;
- mobile and desktop layouts;
- existing PMC login/portal/CBT files unchanged;
- no payment/entitlement code introduced in this PR.

## Staging and release safety
- PR10 branch is based on PR9 head `52a84ff70060ec184c6e12a3d48c7c8a93c2e6cc`.
- Commercial Cloud Functions were deployed only to `pmc-staging-2014` by the PR10 staging workflow, including the corrected verified-identity guard. Firestore rules were not deployed; the current rules passed the Firestore Emulator tests in CI and the staging deployment gate.
- No production Firebase deploy, no merge to `main` or `cloudflare-preview`, and no production hosting deployment.
- Build configuration must fail closed unless the exact PR10 branch is selected and must emit the staging Firebase project ID `pmc-staging-2014`. Verify generated build manifest/runtime config before calling the preview safe.
- PR10 does not modify shared Cloudflare project settings.

## Explicitly deferred
- Razorpay orders, checkout, signature verification and webhooks (PR11).
- Purchase records, entitlements, validity, refund/revocation and attempt limits (PR12).
- Commercial exam authorization/start integration (PR13).
- Launch/reconciliation testing (PR14).
