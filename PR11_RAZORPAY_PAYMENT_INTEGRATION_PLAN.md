# PR11 — Razorpay Payment Integration V1

## Status
PR11 implementation has been committed on the feature branch. Test mode only. Automated CI, staging secrets, function deployment and runtime checkout validation are still pending. This document does not configure credentials or enable live payments.

## Branching and dependency
- PR11 branch: `feature/razorpay-payment-integration-v1`
- Base branch: `feature/commercial-student-accounts-v1` (PR10 head).
- Keep PR10 open and unmerged; PR11 is stacked on its head so the commercial account foundation is included.
- No merge to `main` or `cloudflare-preview` without explicit approval.

## Goal
Add a secure Razorpay test-mode checkout for an active commercial Test Series. PR11 processes and verifies payment only. It does not grant exam access; purchases and entitlements are PR12.

## Product price source
- Price must be authoritative on the server, never accepted from the browser.
- Add an admin-controlled `pricePaise` integer (INR paise) to the existing `testSeries/{seriesId}` record and validate a safe positive range.
- Public catalogue may expose formatted price metadata, but checkout re-reads the active series and price from Firestore.
- Existing series without a configured price remain non-purchasable until an administrator sets one.
- Preserve the existing series-to-exam mapping. Mixed CBT + PDF package contents will be handled by the subsequent package/entitlement work; PR11 must not assume all package items are CBT exams.

## Secrets and environment
Use Firebase Functions Secret Manager (no secrets in source, GitHub, browser bundles, or Firestore):
- `RAZORPAY_KEY_ID`
- `RAZORPAY_KEY_SECRET`
- `RAZORPAY_WEBHOOK_SECRET`

Use Razorpay test credentials only. Define secrets as function bindings; do not set or deploy secret values as part of this PR. The owner configures test credentials in the staging Firebase project separately.

## Backend contract
1. `createRazorpayOrder` (authenticated callable)
   - Requires a verified Firebase Auth identity and an active `commercialStudents/{uid}` profile.
   - Accepts only a `seriesId`; ignores/rejects client-supplied amount, currency, title, UID, or email.
   - Re-reads the active Test Series and server-side `pricePaise`.
   - Creates a Razorpay order in INR using server credentials.
   - Persists a server-owned payment-order record with UID, series ID, amount, currency, Razorpay order ID, status, timestamps and a non-sensitive receipt/reference.
   - Uses a bounded receipt and safe metadata; never stores card/bank credentials.
2. `verifyRazorpayPayment` (authenticated callable)
   - Confirms the pending order belongs to the caller.
   - Verifies the checkout signature with HMAC-SHA256 and constant-time comparison.
   - Confirms order ID and amount/currency against the server record; retrieve/verify payment state server-side before marking payment successful.
   - Is idempotent and does not create entitlements.
3. `razorpayWebhook` (HTTP endpoint)
   - Verifies `X-Razorpay-Signature` against the raw request body using the webhook secret.
   - Deduplicates event IDs and safely handles duplicate/out-of-order events.
   - Records payment/order state transitions; does not grant access.
   - Acknowledges only validated events and does not leak secrets or internal errors.

## Frontend
- Add a clear Buy action for eligible active series on the public Test Series catalogue.
- Require commercial login and verified email before creating an order.
- Load Razorpay Checkout using the official hosted checkout script; never expose the key secret.
- Display pending, success, failure and retry states accessibly.
- Verify checkout response through the backend callable; the browser callback alone is not proof of payment.
- Do not claim test access after payment in PR11; explain that access activation is handled by the next phase (PR12).
- Preserve existing site styling, commercial account pages, PMC student portal and CBT player.

## Data and security
- Payment records are server-write-only. Clients cannot create or alter orders, amounts, payment status, webhook events or verification fields.
- Do not weaken existing Firestore rules or PMC student authorization.
- Avoid storing unnecessary personal/payment data.
- Never log credentials, signatures, full payment payloads or sensitive headers.
- Webhook processing must be idempotent and transaction-safe.
- Do not trust client-provided amount, series title, student UID or payment status.

## Tests required
- Unit tests for amount validation, order ownership, signature verification, malformed signatures, currency/amount mismatch, duplicate verification, webhook signature failure, duplicate event delivery, and out-of-order events.
- Emulator/Firestore rules tests proving clients cannot read/write other users' payment records or create/update payment state.
- Mock Razorpay API tests; no real charges.
- Frontend tests/manual checks for signed-out, unverified, eligible, cancel, failure, retry and successful test-mode checkout.
- Existing Functions, Firestore rules, build and CBT regression suites must continue to pass.
- Static checks (lint/type/format) should be added only if the repository already has a supported toolchain or as a separately reviewed, non-disruptive addition.

## Explicitly out of scope
- Purchase entitlements, refunds/revocation and attempt limits (PR12).
- Mixed CBT + PDF package administration and delivery; design the price/product model so package items can be extended, then implement package entitlements in PR12/PR13.
- Commercial exam authorization/start integration (PR13).
- Live Razorpay credentials, live payments, production deployment, or production Firebase changes.
- Any merge into `main` or `cloudflare-preview`.

## Release safety
- Test mode and staging only.
- No production Firebase Functions, Firestore rules, Hosting or Cloudflare production deployment.
- No changes to existing CBT player behavior or appearance.
