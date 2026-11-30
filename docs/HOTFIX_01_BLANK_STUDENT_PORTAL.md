# V13.2 Alpha — Hotfix 1

## Symptom
After successful student login, `student-portal.html` rendered as a completely blank page.

## Cause found in source
The student portal and other student pages hid the entire `<body>` using `visibility:hidden`. The active-exam guard only restored visibility after asynchronous Firestore and callable requests returned. The active-session callable had no timeout, so a delayed or stalled request could leave the entire document invisible indefinitely.

## Correction
- Removed whole-page visibility hiding from student pages.
- Replaced it with a visible, blocking examination-status overlay.
- Added 12-second timeouts to student account and active-session checks.
- Added a retry action when verification fails or times out.
- Kept the dashboard controls behind the overlay until the active-exam check returns inactive; active sessions still redirect to the dedicated CBT player.

## Validation
- Emulator build: passed.
- HTML / asset / Firebase config preflight: passed (15 HTML pages).
- Source security and architecture checks: passed (24/24).
- JavaScript syntax scan: passed.
- Cloud Functions JavaScript syntax: passed.

These are static checks. A live browser test is still required. No production deployment was performed.
