'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');
const adminUi = read('src/public/secure-exam-admin.html');
const studentUi = read('src/public/secure-exam.html');
const functions = read('functions/index.js');
const routeGuard = read('src/public/js/student-active-exam-guard.js');
const backendSource = read('functions/index.js');
const lifecycleAdmin = read('src/public/institute-admin.html');
const studentLogin = read('src/public/student-login.html');
const studentPortal = read('src/public/student-portal.html');
const studentResources = read('src/public/student-resources.html');
const practiceDashboard = read('src/public/practice-dashboard.html');
const firestoreRules = read('firestore.rules');

test('Admin distinguishes immediate publication from scheduled publication', () => {
  assert.match(adminUi, /value="publish-now">Publish immediately/);
  assert.match(adminUi, /value="scheduled">Schedule for later/);
  assert.match(adminUi, /availability === "scheduled"/);
  assert.match(adminUi, /availability === "publish-now"/);
  assert.match(adminUi, /scheduledStart: istInputToIso/);
  assert.match(adminUi, /scheduledEnd: istInputToIso/);
  assert.match(adminUi, /timeZone: "Asia\/Kolkata"/);
  assert.match(adminUi, /status = "published"/);
});

test('Student exam centre explains upcoming, available and closed states', () => {
  assert.match(studentUi, /label: "Upcoming"/);
  assert.match(studentUi, /label: "Available"/);
  assert.match(studentUi, /label: "Closed"/);
  assert.match(studentUi, /button\.disabled = !availability\.canStart/);
  assert.match(studentUi, /timeZone: "Asia\/Kolkata"/);
  assert.match(studentUi, /getAvailableSecureExams/);
});

test('Server enforces the exam time window for new attempts', () => {
  assert.match(functions, /exam\.scheduledStart && now\.toMillis\(\) < exam\.scheduledStart\.toMillis\(\)/);
  assert.match(functions, /exam\.scheduledEnd && now\.toMillis\(\) >= exam\.scheduledEnd\.toMillis\(\)/);
  assert.match(functions, /This exam has not started yet/);
  assert.match(functions, /The exam availability window has ended/);
});

test('Active session resume is checked before the new-attempt schedule window', () => {
  const startExamIndex = functions.indexOf('exports.startExam =');
  const resumeBranchIndex = functions.indexOf('return {\n        sessionId: existingSnap.id', startExamIndex);
  const scheduleGateIndex = functions.indexOf('if (exam.scheduledStart && now.toMillis()', startExamIndex);
  assert.ok(startExamIndex >= 0 && resumeBranchIndex > startExamIndex);
  assert.ok(scheduleGateIndex > resumeBranchIndex);
});

test('Student navigation guard excludes extensionless and .html login routes', async () => {
  const { normalizePageRoute } = await import(
    pathToFileURL(path.join(root, 'src/public/js/route-utils.mjs')).href
  );

  assert.match(routeGuard, /import \{ normalizePageRoute \} from "\.\/route-utils\.mjs";/);
  assert.match(routeGuard, /const currentPage = normalizePageRoute\(location\.pathname\);/);
  assert.match(routeGuard, /new Set\(\["exam-player", "student-login"\]\)/);

  const routes = [
    ['/student-login', 'student-login'],
    ['/student-login.html', 'student-login'],
    ['/student-login/', 'student-login'],
    ['/exam-player.html', 'exam-player'],
    ['/student-portal.html', 'student-portal'],
    ['/', 'index']
  ];

  for (const [pathname, expected] of routes) {
    assert.equal(normalizePageRoute(pathname), expected, pathname);
  }
});


test('Student exam availability refreshes when time passes or a hidden tab regains focus', () => {
  assert.match(studentUi, /window\.setInterval\(/);
  assert.match(studentUi, /document\.addEventListener\("visibilitychange"/);
  assert.match(studentUi, /window\.addEventListener\("focus"/);
});

test('Student cards show submitted status and link to the latest result', () => {
  assert.match(studentUi, /Attempt Submitted/);
  assert.match(studentUi, /View Latest Result/);
  assert.match(studentUi, /attemptsByExam/);
  assert.match(studentUi, /formatDateTimeIST/);
});

test('Manual closure remains visible and blocks new attempts on the server', () => {
  assert.match(studentUi, /exam\.manuallyClosed === true/);
  assert.match(backendSource, /exam\.manuallyClosed === true/);
  assert.match(backendSource, /Choose hide, restore, close or reopen/);
  assert.match(adminUi, /Close Examination/);
  assert.match(adminUi, /Reopen Examination/);
});

test('Exam creator includes a student-style preview which does not persist responses', () => {
  assert.match(adminUi, /Preview as Student/);
  assert.match(adminUi, /Student-style preview only/);
  assert.match(adminUi, /studentExamPreviewDialog/);
});


test('Student lifecycle operations are Admin-only and audited', () => {
  assert.match(lifecycleAdmin, /Deactivate/);
  assert.match(lifecycleAdmin, /Reactivate/);
  assert.match(lifecycleAdmin, /Archive/);
  assert.match(lifecycleAdmin, /View History/);
  assert.match(lifecycleAdmin, /Request Permanent Delete/);
  assert.match(backendSource, /exports\.adminSetStudentLifecycle/);
  assert.match(backendSource, /const actorUid = requireAdmin\(request\)/);
  assert.match(backendSource, /studentLifecycleAuditLogs/);
});

test('Permanent-deletion request confirms identity and does not erase records', () => {
  assert.match(lifecycleAdmin, /type the student's complete email address/);
  assert.match(backendSource, /confirmEmail !== String\(student\.email/);
  assert.match(backendSource, /no records have been erased/i);
  assert.doesNotMatch(backendSource, /deleteUser\(/);
});

test('Inactive and archived students are denied access across student surfaces', () => {
  assert.match(backendSource, /!isStudentLifecycleActive\(snap\.data\(\)\)/);
  assert.match(firestoreRules, /lifecycleStatus == "active"/);
  assert.match(studentLogin, /lifecycleStatus !== "active"/);
  assert.match(studentPortal, /lifecycleStatus==='active'/);
  assert.match(studentResources, /lifecycleStatus !== "active"/);
  assert.match(practiceDashboard, /lifecycleStatus !== "active"/);
});

test('Student login routes active PMC students first and falls back to verified commercial identity for other profiles', () => {
  const pmcCheckIndex = studentLogin.indexOf('const pmcActive = Boolean(studentData');
  const pmcRedirectIndex = studentLogin.indexOf('student-portal.html', pmcCheckIndex);
  const commercialCheckIndex = studentLogin.indexOf('getCommercialStudentProfile', pmcRedirectIndex);
  const commercialRedirectIndex = studentLogin.indexOf('commercial-dashboard.html', commercialCheckIndex);
  const signOutIndex = studentLogin.indexOf('await signOut(auth)', commercialRedirectIndex);

  assert.ok(pmcCheckIndex >= 0);
  assert.ok(pmcRedirectIndex > pmcCheckIndex);
  assert.ok(commercialCheckIndex > pmcRedirectIndex);
  assert.ok(commercialRedirectIndex > commercialCheckIndex);
  assert.ok(signOutIndex > commercialRedirectIndex);
  assert.match(studentLogin, /studentData.lifecycleStatus !== "active"/);
  assert.match(studentLogin, /httpsCallable\(functions,\s*"getCommercialStudentProfile"\)/);
});

test('historical performance tables are contained in an accessible horizontal-scroll region on narrow screens', () => {
  assert.match(studentUi, /history-performance-table-wrap/);
  assert.match(studentUi, /overflow-x:auto/);
  assert.match(studentUi, /scroll horizontally to see all columns/);
  assert.match(studentUi, /tableWrap\.tabIndex=0/);
});
