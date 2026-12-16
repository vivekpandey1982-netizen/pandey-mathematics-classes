# PR12 — Commercial Test-Series Entitlements V1

## Status
Design and implementation branch created. Lifetime access policy agreed. This PR is stacked on PR11 and must remain a Draft until implementation, automated tests and staging validation are complete.

## Branch dependency
- PR10: commercial student accounts foundation (open, unmerged).
- PR11: Razorpay Test-Mode payment integration (open, Draft, unmerged).
- PR12 branch: `feature/commercial-test-series-entitlements-v1`.
- PR12 base: `feature/razorpay-payment-integration-v1`.
- Do not merge PR10, PR11 or PR12, and do not deploy production, without explicit owner approval.

## Goal
Grant, list and administer commercial test-series entitlements after trusted payment verification, while preserving the existing PMC student portal and CBT experience.

## Product policy
- A successfully purchased series grants lifetime ownership; no expiry field or automatic expiry job is required.
- Entitlement is tied to the student's Firebase UID and one test-series ID.
- Individual exams remain governed by their own published status, schedule and manual-close settings.
- Admin can manually grant, revoke and restore an entitlement.
- Revoking access never deletes or edits the original payment record.
- Every grant, revoke and restore action is audited with actor UID, action, reason, previous/new status and server timestamp.
- Only the existing authorised administrator may perform administrative entitlement actions.

## Data model
### `commercialEntitlements/{entitlementId}`
Use a deterministic ID derived from the student's UID and series ID so the same student/series pair cannot acquire duplicate entitlement documents.

Suggested fields:
- `uid`, `seriesId`, `seriesTitle`
- `status`: `active` or `revoked`
- `grantSource`: `payment` or `admin`
- `paymentId` (present for payment grants; do not copy gateway secrets)
- `amountPaise` (present for payment grants)
- `purchasedAt` (server timestamp for verified payment grant; absent for a manual grant)
- `createdAt`, `updatedAt`
- `revokedAt`, `revokedBy`, `revocationReason` when revoked
- `restoredAt`, `restoredBy`, `restorationReason` when restored

### `commercialEntitlementAuditLogs/{logId}`
Server-created append-only audit events containing entitlement ID, student UID, series ID, action, reason, actor UID, previous/new status, optional payment ID and server timestamp. Clients cannot write or delete audit records.

## Trusted backend behaviour
1. Extract a shared server-only entitlement-grant helper that operates inside the same Firestore transaction as the trusted payment status transition.
2. Invoke it from both `verifyRazorpayPayment` and the validated `payment.captured` webhook path. This covers either event arriving first and prevents a successful webhook-only payment from remaining without access.
3. Use deterministic entitlement IDs and transaction reads to make checkout/webhook races and duplicate deliveries idempotent.
4. Keep payment verification authoritative: browser callbacks alone never grant access; only the existing server-verified checkout path or validated captured webhook can do so.
5. Add an authenticated callable for a commercial student to list only their own active entitlements and safe series metadata.
6. Add admin-only callables to list entitlements and grant/revoke/restore them. Validate the target student profile and series on the server; require a non-empty reason for revoke/restore and record the actor from auth, never from client input.
7. Firestore rules remain default-deny for entitlement and audit collections; clients use callable functions. Do not weaken payment, answer-key or existing CBT rules.

## Frontend scope
- Replace the commercial dashboard's current empty `My Test Series` placeholder with a list of active purchased series and a useful empty state.
- Add a focused entitlement-management section to the existing Test Series Admin page: search/list by student and series, show status, grant, revoke and restore with reason prompts/fields, and refresh after successful actions.
- Keep the commercial catalogue/checkout workflow intact.
- Do not add a fourth card to the existing PMC student portal.
- Do not redesign or change the existing CBT player, student portal, resources or practice quiz UI.

## Explicit boundary with PR13
PR12 records ownership and presents the student's purchased series. Full authorization at exam retrieval/start/session creation must be implemented and tested in PR13. Until PR13, PR12 must not claim that a purchased entitlement alone has completed all secure CBT authorization. Preserve existing PMC authorization paths.

## Tests
- Payment verification grants exactly one active entitlement.
- Captured webhook grants exactly one active entitlement, including when it arrives before checkout verification.
- Checkout/webhook race and duplicate webhook are idempotent.
- Invalid/unverified/failed payment cannot grant entitlement.
- Student listing returns only the caller's active entitlements.
- Non-admin cannot list all entitlements or grant/revoke/restore.
- Admin grant, revoke and restore require valid target, valid action and reason; audit actor/reason/status transitions are correct.
- Revocation does not mutate or delete payment history.
- Firestore rules deny client reads/writes to entitlement and audit collections.
- Existing Functions tests, Firestore rules tests, staging build and PMC portal/CBT regression tests continue to pass.

## Release safety
- Build and test on the PR12 feature branch, stacked on PR11.
- Staging validation only after code review and explicit approval for the staging deployment.
- No live Razorpay keys or live payments.
- No production Firebase/Hosting/Cloudflare deployment.
- No merge to `main` or `cloudflare-preview`.
