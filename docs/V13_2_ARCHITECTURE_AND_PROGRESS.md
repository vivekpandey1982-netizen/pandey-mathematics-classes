# PMC V13.2 Alpha — Architecture & Progress Record

## Origin

V13.1.1 was exercised in the local emulator on November 23, 2026. The main Secure CBT lifecycle was observed: exam draft/save/publish, class-based student visibility, start, answer selection, navigation, refresh restore, timer submission, grading, attempt-limit enforcement, and admin/student result history. The tests were not a complete production audit.

V13.2 is a separate development branch reconstructed from the V13.1.1 emulator-facing source archive. V13.1.1 and earlier versions are unchanged.

## Audit decisions

1. V13.1.1 had two editable-looking website roots, `public/` and `emulator/public/`. They mostly duplicated pages with environment-specific Firebase configuration differences. V13.2 takes the emulator-facing pages as the starting source and moves to one editable root: `src/public/`.
2. One shared Firebase initialization module owns app/auth/Firestore/Functions setup. Emulator and production settings are generated from separate environment profiles.
3. Student Resources, Practice Quizzes and Secure Examinations remain separate features. The Secure Exam hub no longer repeats the resources or practice quiz interface.
4. A live Secure CBT is a dedicated route (`exam-player.html`) with no links to the dashboard or other learning sections. The student pages check whether an active CBT exists and route back to the player.
5. The exam player uses a fixed viewport. Only the question content and question palette scroll internally.
6. Visit and Mark for Review states are persisted server-side with answer progress. `progressRevision` provides optimistic stale-write protection; same-tab pending edits are cached and retried after reconnection.
7. A server-managed per-student `activeExamLocks` record prevents concurrent active exams across different exam IDs. It is denied to client SDK access by Firestore Rules.
8. The answer key stays in `examAnswerKeys`; only the server grading function uses it.

## Implemented in this alpha source

- `src/public/` is the only editable web root.
- Shared Firebase client module and environment build profiles.
- Dedicated Secure CBT player page and module.
- Secure Exam hub without duplicated student resources/practice quiz cards.
- Student active-exam route guard, including a visible blocking verification overlay, 12-second timeout and retry path. Student pages are never hidden wholesale while verification runs.
- Server-side `visited`, `marked`, `progressRevision` session support.
- Active-session singleton lock in Functions and explicit deny in Firestore Rules.
- Isolated V13.2 emulator ports (Auth 9299, Firestore 8280, Functions 5201, Hosting 5200, UI 4200).
- Windows emulator launcher, account seed script and reproducible build checks.

## Known architectural work not yet completed

- The Admin Portal still has duplicated Student Management and Resource Management UI across some legacy admin pages, and quiz management appears in more than one admin workspace. Those sections were intentionally not removed in this first alpha because the replacements and navigation flow need a regression-safe admin consolidation pass. They are recorded as a next refactor, not claimed as solved.
- The admin UID remains hard-coded from the inherited implementation. A broader admin-role model needs a deliberate policy and security migration, not an incidental UI change.
- Numerical/mixed question formats remain disabled; this alpha retains single-correct MCQ support.

## Static verification run

- `python tools/build.py --target emulator`: passed.
- `python tools/emulator_preflight.py`: passed; 15 generated HTML pages and local refs checked.
- `python tools/source_security_audit.py`: passed; 24/24 source-pattern checks.
- `python tools/javascript_syntax_check.py`: passed; external JS files and inline modules parsed by Node.
- `node --check functions/index.js`: passed.
- JSON parsing for Firebase emulator config, Firebase profile and Firestore indexes: passed.

These are static checks only. They do not prove that Firestore Rules compile in the emulator, that Cloud Functions run successfully, that CDN imports load in Chrome, or that any browser workflow works end-to-end.

## Alpha Hotfix 1 — blank student portal after login

The first local launch exposed a blank student page after login. Source inspection found that the student portal and other student pages set `body{visibility:hidden}` while the active-exam guard awaited a Firestore read and callable. The guard had no timeout, and a slow/stalled check could leave the entire page invisible indefinitely.

Hotfix 1 removes whole-page visibility hiding and replaces it with a visible blocking overlay. Student/account and active-session checks now have 12-second timeouts; failures show a clear message and a retry action. This avoids a silent blank page without briefly allowing navigation while the active-exam check is pending.

Static verification after the hotfix: emulator build passed; 15-page HTML/asset preflight passed; source security/architecture audit passed 24/24; JavaScript syntax scan passed; Functions syntax check passed. Browser runtime verification is still pending.

## Runtime checks still required

- New dedicated CBT starts and restores an active attempt after refresh.
- Visit/review state is saved and restored.
- Online answer save confirmation and save failure behaviour.
- Select an answer while offline, reconnect before deadline and verify server synchronization.
- Timer expiry online and offline; server must grade only server-saved answers after deadline.
- Manual/duplicate submission and result persistence in admin/student history.
- Two different exam start requests at nearly the same time for one student; confirm singleton lock serializes them.
- Answer-key access denied by actual Firestore Rules and no answer-key data returned from student callables.
- Existing Study Resources, Practice Quiz and admin workflows regression.
- Desktop, tablet and mobile layout.

## Release safeguards

- The active default build target is emulator/demo only.
- Production output requires an explicit build flag and is not included in the default build.
- No `firebase deploy` command has been run.
- No production Firestore, Hosting, rules, DNS, account or billing state has been touched.
- No V13.1.1 archive/source folder has been modified.

## Alpha Hotfix 2 — Secure Examination hub status

Hotfix 2 removes the redundant active-exam guard import from the Secure Examination hub and changes the initial “Checking for an active examination…” text to a clear ready-state message when the hub's own server session check completes with no active attempt. The guard remains in other student learning sections to route an active CBT student into the dedicated exam player. Hotfix 2 is packaged as a complete source build and uses isolated local ports Auth 9299, Firestore 8280, Functions 5201, Hosting 5200 and Emulator UI 4200 so the existing Hotfix 1 emulator can remain open.


## Alpha Hotfix 3 — CBT UI parity correction

Review of the V13.1.1 original CBT showed that its established question-palette interactions were already useful: numbered buttons directly selected a question, and the familiar answered/not-answered/not-visited/review states were visible. The dedicated V13.2 player had retained the JavaScript handlers but its new grid/fixed-height layout compressed the palette row and question area, making number buttons inaccessible and answer options fall below the visible question area.

Hotfix 3 keeps the dedicated player and server-backed session architecture, but restores the established palette behaviour and familiar status wording. The palette is laid out as a flex column so the numbered buttons receive the available vertical space; its list scrolls internally only when there are more questions than fit. The question panel is compacted, single-subject tabs are hidden, and normal MCQs are intended to show all options on typical laptop displays. Long prompts may still scroll inside the question area by design.

New isolated emulator ports: Auth 9399, Firestore 8380, Functions 5301, Hosting 5300, Emulator UI 4300.

Static verification must be completed before distribution. Browser visual/interaction tests are still required; no production deployment is authorized or performed.


## Alpha Hotfix 4 — MathJax in Secure CBT answer review

Hotfix 4 narrowly reuses the proven MathJax 3 setup from `practice-dashboard.html` in the Student Portal’s saved Secure CBT answer review. MathJax runs lazily when “View answer review” is expanded. Plain-text explanations remain unchanged. The live CBT player, question prompt renderer, scoring and grading logic are untouched. This supports math delimited as inline `$...$` / `\(...\)` or display `\[...\]`; raw structural LaTeX commands such as `\item` and `enumerate` are not made into HTML lists. Runtime browser verification remains pending. Hotfix 4 uses isolated ports 9499/8480/5401/5400/5402 (Hub)/5403 (UI).
