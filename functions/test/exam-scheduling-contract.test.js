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
  assert.match(studentUi, /where\("status", "==", "published"\)/);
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
