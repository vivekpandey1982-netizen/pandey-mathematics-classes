Approved staging-only deployment of the PR29 cumulative production release candidate for verification.

Source branch: release/pmc-cloudflare-production-v1
Target Firebase project: pmc-staging-2014
Scope: all current Cloud Functions, Firestore Rules and Firestore Indexes.
No Firebase Hosting deployment. No production resources. No student or payment data migration.

The workflow must rerun the Cloud Functions suite, Firestore Rules Emulator tests and staging configuration checks before it deploys. Deployment is restricted to the pmc-staging-2014 project and the explicitly allow-listed review branches, including this release branch. The push trigger is enabled for release/pmc-cloudflare-production-v1.