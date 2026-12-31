Approved staging-only deployment for PR #47: server-side automatic submission of expired CBT sessions.

Source branch: feature/cbt-server-side-auto-submit
Target Firebase project: pmc-staging-2014
Deployment scope: functions:autoSubmitExpiredExamSessions only.
Firestore Rules and Indexes are validated by the workflow but are not deployed by this command.
No Firebase Hosting deployment. No production resources. No production data migration.

The workflow must rerun the Cloud Functions suite, Firestore Rules Emulator tests and staging configuration checks before deployment. Deployment is restricted to pmc-staging-2014 and explicitly allow-listed review branches.

Deployment command: firebase deploy --only functions:autoSubmitExpiredExamSessions --project pmc-staging-2014.
This is a targeted function deployment; it does not deploy other Functions, Firestore Rules, Firestore Indexes or Hosting.