# PMC Razorpay Live production rollout

This runbook is for the isolated release branch. It does not authorize a production deployment.
The production website branch is `cloudflare-preview`; production Firebase is
`pandey-mathematics-classes`; the staging project remains `pmc-staging-2014`.

## What the release changes

- Accepts Razorpay key IDs with either the `rzp_test_` or `rzp_live_` prefix.
- Stores the mode on each new payment record from the configured key ID.
- Prevents checkout retries or verification from crossing Test/Live modes.
- Requires webhook events to match the payment record's mode, in addition to validating
  the webhook signature against the environment-specific webhook secret.
- Does not change the checkout page or unrelated Firebase functions.

## Production secrets — do not run until the production release is approved

Run from a trusted terminal. Firebase CLI prompts for each value. Never put secret values
in command arguments, source files, chat, GitHub, or Firestore.

```powershell
firebase.cmd functions:secrets:set RAZORPAY_KEY_ID --project pandey-mathematics-classes
firebase.cmd functions:secrets:set RAZORPAY_KEY_SECRET --project pandey-mathematics-classes
firebase.cmd functions:secrets:set RAZORPAY_WEBHOOK_SECRET --project pandey-mathematics-classes
```

Use the Live Key ID and Live Key Secret generated in the PMC owner's Razorpay account.
Create a new, separate webhook secret for the Live webhook. Do not reuse the staging
webhook secret. Confirm the Firebase project shown by the CLI before entering secrets.

## Deploy scope — do not run until the production release is approved

Deploy only the three payment functions. Do not deploy Hosting, Firestore rules, indexes,
or the entire Functions codebase.

```powershell
firebase.cmd deploy --only functions:createRazorpayOrder,functions:verifyRazorpayPayment,functions:razorpayWebhook --project pandey-mathematics-classes --config firebase.production.template.json
```

Note: the repository file is named `firebase.production.template.json`; verify that this
is the intended deploy config and that the CLI is authenticated to the production project
before running the command. If the team uses a separately generated production deploy
config, use that reviewed config instead.

## Live webhook setup

After deployment, copy the exact HTTPS URL reported for the production
`razorpayWebhook` function. Do not guess the URL. In the Razorpay dashboard, switch to
Live Mode and create a webhook using that exact URL and the new Live webhook secret.
Subscribe to:
- `payment.captured`
- `payment.failed`

Keep the staging webhook pointing only to the staging function and its Test Mode secret.

## Post-deployment verification

1. Confirm the three functions are deployed in `asia-south2` in project
   `pandey-mathematics-classes`.
2. Confirm the production checkout page loads and receives the Live Key ID from
   `createRazorpayOrder`.
3. Make one controlled, low-value Live purchase with the institute's approval.
4. Verify the order, captured payment, amount, currency, and checkout signature.
5. Verify the Live webhook signature and event delivery in Razorpay.
6. Confirm exactly one paid payment record and one active entitlement are created.
7. Confirm duplicate webhook delivery is idempotent.
8. Confirm staging remains in Test Mode and existing CBT/student portal flows are intact.

Do not test Live payment with a real student purchase without a controlled test plan.
