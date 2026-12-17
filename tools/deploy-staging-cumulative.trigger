Approved staging-only deployment of the PR28 unified Secure CBT lifecycle review.

Source branch: review/pr28-unified-exam-lifecycle
Target Firebase project: pmc-staging-2014
Scope: all 33 current Cloud Functions, Firestore Rules and Firestore Indexes.
No Firebase Hosting deployment. No production resources. No student or payment data migration.

The workflow must rerun the Cloud Functions suite, Firestore Rules Emulator tests and staging configuration checks before it deploys. Deployment is restricted to the pmc-staging-2014 project and the explicitly allow-listed review branch.
