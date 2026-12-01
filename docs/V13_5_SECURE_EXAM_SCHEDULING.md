# PMC Improvement Batch — Secure CBT Scheduling and Availability

**Target branch:** `develop`  
**Feature branch:** `feature/secure-exam-scheduling`  
**Release status:** Development and preview testing only. No production website deployment is authorized or performed.

## Purpose

Complete the scheduling flow already represented by the `scheduledStart` and `scheduledEnd` fields in Secure CBT. Administrators should be able to publish an exam immediately or schedule it to open at a future time. Students should see a clear Upcoming, Available, or Closed state in Indian Standard Time (IST).

## Existing architecture retained

- Scheduled examinations are stored with `status: "published"`, together with `scheduledStart` and `scheduledEnd` timestamps. This is intentional: student discovery and the existing Firestore read rule allow published exams.
- The Admin-only `adminSaveExam` callable remains the only exam publishing path. No client-side Firestore writes are introduced.
- `startExam` uses server time to block a new attempt before `scheduledStart` and at/after `scheduledEnd`.
- Existing active-session lookup occurs before the new-attempt time-window checks. A student who already started an exam can resume it after the examination window closes and can finish under the original session deadline.
- Hide/Restore stays independent. Hiding removes an exam from student discovery; restoring it does not erase its original schedule.
- Published exam content and settings, including schedule times, remain immutable under the current backend policy. An administrator must create a new exam to change the schedule of an already-published exam.

No Firestore rules or indexes change is expected.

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

## Acceptance tests

1. A new attempt is rejected before the scheduled opening time.
2. A new attempt is accepted within the window.
3. A new attempt is rejected at or after the scheduled closing time.
4. An already-started attempt remains resumable after the exam window closes.
5. An exam without schedule timestamps remains available as before.
6. Students see Upcoming, Available, and Closed states with IST labels.
7. Draft and inactive exams remain absent from student discovery.
8. Hide/Restore continues to override student visibility without changing the stored schedule.

## Current verification record

- Added backend regression tests for early start, open-window start, late start, and active-session resume after closing.
- Added source-contract tests for Admin scheduling modes, student availability states, IST formatting, and server-side schedule gates.
- GitHub Actions and the Netlify PR preview are the next verification gates.
- Manual browser testing is still required for Admin creation, student display, mobile layout, and Hide/Restore interaction before the batch is considered complete.
