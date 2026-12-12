# PR11 — Razorpay staging setup (test mode only)

This guide is for the isolated Firebase staging project. Do not use live Razorpay credentials or deploy these functions to production.

## Prerequisites
- PR11 branch: `feature/razorpay-payment-integration-v1`
- Firebase project: `pmc-staging-2014`
- Functions region: `asia-south2`
- Commercial student registration/profile from PR10 must be available in staging.
- Razorpay account must be in Test Mode.

## Configure Firebase secrets
Run these commands from the repository root in a trusted terminal. Firebase CLI prompts for each value; paste only the Razorpay **test** credentials into the prompt. Never put secret values in command-line arguments, source files, chat, GitHub Actions variables, or Firestore.

```powershell
firebase.cmd use pmc-staging-2014
firebase.cmd functions:secrets:set RAZORPAY_KEY_ID
firebase.cmd functions:secrets:set RAZORPAY_KEY_SECRET
firebase.cmd functions:secrets:set RAZORPAY_WEBHOOK_SECRET
```

Use the Razorpay Test Mode Key ID and Key Secret. Create a separate webhook secret for the staging webhook endpoint.

## Deploy only the three PR11 payment functions to staging

Only after PR11 code review and CI pass, and after the test secrets are configured:

```powershell
firebase.cmd deploy --only functions:createRazorpayOrder,functions:verifyRazorpayPayment,functions:razorpayWebhook --project pmc-staging-2014 --config firebase.staging.deploy.json
```

This is a staging-only command. Do not run it against the production Firebase project.

## Configure Razorpay webhook (Test Mode)

After the webhook function has been deployed, use its actual HTTPS URL from the Firebase deployment output. Expected region/project URL shape:

`https://asia-south2-pmc-staging-2014.cloudfunctions.net/razorpayWebhook`

Configure the webhook in the Razorpay dashboard while Test Mode is selected:
- URL: deployed staging `razorpayWebhook` endpoint
- Secret: same value entered for `RAZORPAY_WEBHOOK_SECRET`
- Events: `payment.captured`, `payment.failed`

Do not enable live mode or point the live webhook to this staging endpoint.

## Test checklist
1. Create a commercial student account and verify its email.
2. In Test Series Manager, set a price (INR) and activate the series. A zero price leaves it unavailable for checkout.
3. Confirm the mapped exam is published, not manually closed, and has a commercial audience.
4. Open the staging Cloudflare Pages preview and sign in as the commercial student.
5. Start checkout and use Razorpay's documented test payment instruments.
6. Confirm the browser callback alone does not mark payment successful; backend verification must return success.
7. Confirm duplicate webhook deliveries do not create duplicate payment records or state changes.
8. Confirm wrong signatures, wrong amount/currency, another student's payment ID, and failed payments do not become paid.
9. Confirm payment verification does not create access entitlements in PR11.
10. Run the existing CBT and PMC student portal regression checks.

## PR11 boundary
PR11 records and verifies payment only. It deliberately does not activate test-series access. Entitlements, refunds/revocation and exam authorization are subsequent phases. Existing PMC student records and CBT authorization remain unchanged.
