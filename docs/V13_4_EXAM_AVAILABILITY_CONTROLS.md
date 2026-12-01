# PMC V13.4 Enhancement — Secure CBT Student Availability Controls

**Development branch:** `feature/exam-availability-controls`  
**Integration target:** `develop`  
**Base:** V13.4 main commit `f355f72958a6c99acac2bad0e20bfe336b674fb2`  
**Status:** Implementation and automated Cloud Functions tests complete; controlled live-Firebase verification remains pending.

## Purpose

Allow the administrator to make any published Secure CBT unavailable to students, individually or in bulk, without deleting the examination or its historical records. The administrator can later restore examinations that were hidden using this control.

## Admin experience

- Each published examination has a **Hide from Students** action.
- Each examination hidden through this control has a **Restore for Students** action.
- Admins can select multiple eligible examinations and apply **Hide Selected from Students** or **Restore Selected for Students**.
- Drafts, unrelated inactive examinations and other non-eligible records cannot be selected for these actions.
- The Admin interface displays the availability action's audit ID and outcome.
- A confirmation message explains that hiding blocks new attempts but preserves attempts already in progress.

## Backend and data behaviour

The new Admin-only callable is `adminSetExamAvailability`.

- It accepts 1–200 unique examination IDs and either `hide` or `restore`.
- It uses a Firestore transaction. If any selected examination is missing or ineligible, the complete operation aborts without partial changes.
- Hiding a published examination sets `status: inactive`, `active: false`, and records `studentHidden: true` plus the original published state and actor/time metadata.
- Restore is allowed only for an inactive examination carrying the hidden marker written by this facility. It returns that examination to `status: published` and `active: true`.
- Each individual or bulk action writes one `examAvailabilityAuditLogs` document with actor, action, reason, timestamp and per-exam before/after status.
- Questions, private answer keys, exam sessions, participation records, submitted attempts, marks and re-evaluation history are not changed by the availability callable.

## Student access and active-session safety

- Existing student discovery still queries published examinations for the student's class.
- Firestore rules still permit students to read only published examinations for their class.
- The existing `startExam` callable still rejects examinations that are not published, so hiding blocks new attempts even if a student tries to start through a stale link.
- `getActiveExamSession` retrieves an already-started session and its saved questions without requiring the exam to remain published.
- `saveExamProgress` and `submitExam` operate on the saved session and do not require the examination to remain published. An in-progress student can therefore resume and submit after the exam is hidden.
- Student attempt history and saved answer-review snapshots are not modified.

## Limits and safeguards

- Bulk operations are capped at 200 examinations per call.
- Only exams currently published can be hidden.
- Only exams explicitly hidden by this facility can be restored. An older inactive draft is not accidentally republished.
- The existing desktop/mobile answer-key correction modal styling is unchanged.
- No Firestore rules or indexes are changed by this feature.

## Verification recorded

- GitHub source comparison confirms this branch is based directly on the V13.4 `main` commit.
- JavaScript syntax parsing passed for `functions/index.js`, the modified backend test file, the new source-contract test file, and the Admin page's module script.
- Focused mocked-backend checks passed individual hide/restore, audit creation, atomic bulk rejection, non-admin rejection and the 200-ID cap.
- GitHub Actions completed `npm ci` and the full `npm test` suite successfully with Node.js 22 for the PR #2 feature code (pull-request run `46559913331`).
- The GitHub Actions test workflow is now present on both `develop` and the feature branch. It runs the Cloud Functions test suite on non-production branch pushes and PRs targeting `develop`.
- Netlify Deploy Preview #2 was confirmed successful for the feature branch. The preview uses the production Firebase configuration.
- The new callable has **not** been deployed to live Firebase. The guarded deployment helper `PMC_DEPLOY_EXAM_AVAILABILITY_FUNCTION.bat` targets only this callable and requires explicit typed confirmation.
- Authenticated live-Firebase Hide/Restore verification with the owner's designated test student/class remains pending.
- No production website deployment, merge to `main`, live Firebase deployment, student-record change or exam availability change has been performed for this feature.
