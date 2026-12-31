Approved staging-only deployment for PR #47: server-side automatic submission of expired CBT sessions.

Source branch: feature/cbt-server-side-auto-submit
Target Firebase project: pmc-staging-2014
Scope: all current Cloud Functions, Firestore Rules and Firestore Indexes.
No Firebase Hosting deployment. No production resources. No production data migration.

The workflow must rerun the Cloud Functions suite, Firestore Rules Emulator tests and staging configuration checks before deployment. Deployment is restricted to pmc-staging-2014 and explicitly allow-listed review branches.

Recovery run: targeted redeployment of autoSubmitExpiredExamSessions only after Cloud Scheduler IAM permission correction.