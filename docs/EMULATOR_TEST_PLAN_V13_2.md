# PMC V13.2 Alpha — Focused Emulator Test Plan

Run only against the V13.2 local demo project and ports.

## A. Core student CBT
1. Admin creates a two-question Class 10 single-correct MCQ exam, saves as draft, then publishes.
2. Approved Class 10 student sees the exam. Pending and Class 11 users must not be able to start it.
3. Start the exam. Confirm the player opens as a dedicated screen with no dashboard, resources or quiz navigation.
4. Answer Q1, wait for the visible `All changes saved` state, navigate to Q2, mark it for review, and navigate away/back.
5. Refresh the player. Confirm the same exam, question position, answers, visited status, review status and original countdown are restored.
6. Use browser DevTools Offline. Select an answer while offline, then restore network before the deadline. Confirm it displays saved only after the server accepts it; reload and verify it came back from server state.
7. Submit manually. Confirm result and answer review. Retry submission only through the same session; it must not create a second attempt.
8. Run a separate short timed exam to verify server-triggered expiry and result recording.

## B. Isolation and access control
1. Confirm a pending account remains blocked from the learning and CBT dashboard.
2. Confirm a Class 11 student cannot query/start the Class 10 test exam.
3. Attempt client Firestore reads of `examAnswerKeys` and `activeExamLocks`; both must be denied by emulator Rules.
4. Inspect the student `startExam` and `getActiveExamSession` callable responses; neither may contain `correctIndex` or answer explanations.
5. Attempt to start a second different exam while a first exam is active for the same student; the server must block it or resume the same active exam, never create a second concurrent session.

## C. Regression
1. Open Study Resources and verify class/common resources load.
2. Open Practice Quizzes and complete a basic practice quiz.
3. Verify institute admin, practice admin and secure exam admin login, CRUD, publish, approval and reports.
4. Repeat key screens at laptop, tablet and mobile viewport sizes.

## Test evidence

Record exact browser behaviour, emulator logs and Firestore state. Do not mark a test passed from static source inspection alone. Never use production accounts or `firebase deploy` for these tests.
