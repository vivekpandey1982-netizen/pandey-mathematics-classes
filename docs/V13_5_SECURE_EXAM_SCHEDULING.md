# PMC Improvement Batch — Secure CBT Scheduling and Availability

**Target branch:** `develop`  
**Feature branch:** `feature/secure-exam-scheduling`  
**Release status:** Development and preview testing only. No production website deployment is authorized or performed.

## Purpose

Complete the scheduling flow already represented by the `scheduledStart` and `scheduledEnd` fields in Secure CBT. Administrators should be able to publish an exam immediately or schedule it to open at a future time. Students should see a clear Upcoming, Available, or Closed state in Indian Standard Time (IST).

## Existing architecture retained

- Scheduled examinations are stored with `status: "published"`, together with `scheduledStart` and `scheduledEnd` timestamps. Student discovery is performed by a trusted callable that filters by class and assignment; Firestore rules separately enforce direct-read eligibility.
- The Admin-only `adminSaveExam` callable remains the only exam publishing path. No client-side Firestore writes are introduced.
- `startExam` uses server time to block a new attempt before `scheduledStart` and at/after `scheduledEnd`.
- Existing active-session lookup occurs before the new-attempt time-window checks. A student who already started an exam can resume it after the examination window closes and can finish under the original session deadline.
- Hide/Restore stays independent. Hiding removes an exam from student discovery; restoring it does not erase its original schedule.
- Published schema-v2 exams may be edited through the Admin Creator before the first attempt starts. The server checks both attempt/session records and a transactional `firstAttemptStartedAt` marker; the start and edit operations contend on the same exam document to prevent a race.
- After the first attempt begins, paper content, answer key, timing, assignment and marking settings are locked. The answer-key correction workflow remains the separate audited post-publication correction path.
- Exam assignment supports all active students in the target class or a selected list of approved, active students from that class. Selected-student access is filtered by a trusted callable, checked again by `startExam`, and restricted by Firestore rules.
- The Secure CBT Admin workspace retrieves the assignment roster through an Admin-only callable; it does not read the students collection directly.
- The exam player HTML/CSS and player JavaScript are intentionally unchanged by this feature batch. Desktop, mobile portrait, mobile landscape and short-height desktop responsive breakpoints are protected by regression tests.

Firestore rules change to enforce selected-student exam reads. No Firestore rules deployment is part of this PR.

## Admin behaviour

- `Save Exam as Draft` stores a draft that is not visible to students.
- `Publish immediately` stores a published exam that is available now, with an optional future closing time.
- `Schedule for later` requires a future opening time. The exam is published for student discovery but the Start action is unavailable until the opening time.
- `Inactive` stores an exam that is not visible to students.
- The Admin list shows the effective state and opening/closing times.
- Date/time inputs are interpreted as IST and converted to UTC timestamps for storage.

## Student behaviour

The published exam card shows:

- **Upcoming:** opening time in IST; Start is disabled.
- **Available:** Start is enabled, with the optional closing time shown.
- **Closed:** closing time in IST; new attempts are blocked.

The card state is a convenience for students and uses the device clock for display. The server clock remains authoritative: direct or modified client requests cannot bypass the `startExam` time-window checks.

## Student navigation guard and route compatibility

Netlify serves the student login page through both the extensionless `/student-login` route and the explicit `/student-login.html` file route. The Secure CBT navigation guard must treat these as the same page.

- A shared `normalizePageRoute` helper removes a trailing slash, strips a terminal `.html` suffix case-insensitively, and normalises the page name.
- The guard excludes the normalised `student-login` and `exam-player` page names. The guard remains active on student learning pages such as `student-portal`, `student-resources`, and `practice-dashboard`.
- This prevents an already-authenticated browser session from running an active-exam check over the login page solely because the URL is extensionless.

### Route regression coverage

The route normaliser is tested against:

| Path | Normalised page |
|---|---|
| `/student-login` | `student-login` |
| `/student-login.html` | `student-login` |
| `/student-login/` | `student-login` |
| `/exam-player.html` | `exam-player` |
| `/student-portal.html` | `student-portal` |
| `/` | `index` |

Manual browser acceptance remains required: test both login URLs in a regular browser with an existing authenticated session, and confirm that the student learning pages still perform the active-exam navigation check.

## Acceptance tests

1. A new attempt is rejected before the scheduled opening time.
2. A new attempt is accepted within the window.
3. A new attempt is rejected at or after the scheduled closing time.
4. An already-started attempt remains resumable after the exam window closes.
5. An exam without schedule timestamps remains available as before.
6. Students see Upcoming, Available, and Closed states with IST labels.
7. Draft and inactive exams remain absent from student discovery.
8. Hide/Restore continues to override student visibility without changing the stored schedule.
9. Both `/student-login` and `/student-login.html` bypass the student navigation guard.
10. Student learning routes remain protected by the active-exam navigation guard.

## PR #3 implementation additions — 2 December 2026

### Student examination experience
- Published examination cards recalculate Upcoming, Available, Closed, and Attempt Submitted states every 15 seconds while visible.
- Returning to the tab or window focus recalculates the displayed state without a full page reload.
- A student who has used the configured attempt limit sees Attempt Submitted, a disabled Start action, and a link to the latest result.
- Submitted-result timestamps use the Indian date/time format and explicitly show IST.

### Admin examination controls
- Admin can preview the question paper in a student-style dialog before saving/publishing. Preview answers are local only and are not persisted.
- Admin can manually Close an existing published examination. It remains visible with a Closed label, new attempts are blocked on the server, and existing active sessions retain the existing resume/submit path.
- Admin can Reopen a manually closed examination. Its original scheduled window remains authoritative.
- Close/Reopen actions use the existing audited availability callable and retain Hide/Restore as separate controls.

### Student lifecycle policy and controls
- Existing approved student profiles default to lifecycle status Active when the field is absent.
- Admin can Deactivate, Reactivate, Archive, View History, and Request Permanent Delete.
- Deactivation/archive/deletion request require a reason and are audited. A student with an in-progress Secure CBT cannot be deactivated or archived.
- Inactive/archived/deletion-requested accounts are blocked by student login/page checks, Firestore rules, and student Cloud Function guards.
- View History presents Secure CBT and practice quiz history.
- A permanent-deletion request requires typing the exact student email and a second confirmation. This records a request and blocks access; it does not erase Firebase Auth or Firestore records. Actual erasure remains gated on PMC's separately approved academic, personal-data, and financial retention periods.
- Bulk deactivation is deliberately deferred.

### Test and release gates
- Backend tests cover student lifecycle actions, reactivation, active-session protection, manual close/reopen, and single-MCQ negative marking.
- Source-contract tests cover student UI refresh, submitted-attempt status, student-style preview, lifecycle access guards, audit controls, and function deployment scope.
- Node.js 22 GitHub Actions test suite passed for PR #3 commit `3f47cb5e8c140ca20b9f84683928ed6457acf9fc` before the added negative-marking/reactivation tests in this update.
- Netlify Deploy Preview #3 is ready at https://deploy-preview-3--pandeymathematicsclasses.netlify.app.
- The current Netlify build command uses the production Firebase build profile. The preview may therefore point at the live PMC Firebase project; do not use lifecycle or close/reopen controls until the corresponding Cloud Functions and Firestore rules are deployed to a deliberately approved test environment.
- The `adminSetStudentLifecycle`, `adminSetExamAvailability`, `adminListExamStudents`, and `getAvailableSecureExams` callables, plus the updated Firestore rules, exist in PR #3 source only. No Firebase Functions or Firestore Rules deployment was performed as part of this work.
- PR #3 remains open against `develop`. No merge, `develop` update, `main` update, or production website deployment was performed.
- Manual browser acceptance remains required for Admin preview, automatic state refresh, submitted-status/result link, manual close/reopen, lifecycle actions, student-history dialog, mobile layout, and existing Hide/Restore behaviour.


## Additional implementation — controlled pre-attempt editing and student assignment

- Admin can assign a formal CBT to all active students in its target class or to selected approved, active students from that class.
- The assignment picker obtains only the minimal student roster fields through `adminListExamStudents`; selected UIDs are validated again by `adminSaveExam`.
- Student discovery uses `getAvailableSecureExams`, which filters selected-student exams on the server. `startExam` independently enforces the assignment. Firestore rules also deny direct reads of selected-student exams to unassigned students.
- A published schema-v2 examination can be edited before any attempt/session exists. The first real attempt sets `firstAttemptStartedAt` in the same Firestore transaction that creates the session. The admin edit transaction reads and writes that exam document and checks legacy attempt/session records, preventing an edit/start race.
- After the first attempt begins, the paper, answer key, duration, schedule, assignment and marking settings remain locked. The existing answer-key correction/regrading workflow remains available as the audited correction mechanism.
- New callable exports: `adminListExamStudents` and `getAvailableSecureExams`. The Functions-only deployment allowlist was updated, but no deployment was performed.
- Regression tests protect the student assignment gate, server-filtered discovery, Firestore read restriction, pre-attempt edit policy, post-start immutability, and existing responsive layout breakpoints.
- Responsive layout source files `src/public/exam-player.html` and `src/public/js/exam-player.js` were not modified in this implementation batch.
