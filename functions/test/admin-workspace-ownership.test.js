'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');

const portal = read('src/public/admin-portal.html');
const instituteAdmin = read('src/public/institute-admin.html');
const practiceAdmin = read('src/public/practice-admin.html');
const secureExamAdmin = read('src/public/secure-exam-admin.html');
const studentPortal = read('src/public/student-portal.html');

test('Admin Portal keeps the three established workspace destinations', () => {
  assert.match(portal, /href="institute-admin\.html"/);
  assert.match(portal, /href="practice-admin\.html"/);
  assert.match(portal, /href="secure-exam-admin\.html"/);
});

test('Students & Resources is the single owner of student administration and resources', () => {
  assert.match(instituteAdmin, /Registered Students/);
  assert.match(instituteAdmin, /changeStatus\(studentDoc\.id, "approved"\)/);
  assert.match(instituteAdmin, /changeStatus\(studentDoc\.id, "rejected"\)/);
  assert.match(instituteAdmin, /changeStudentClass/);
  assert.match(instituteAdmin, /adminSetStudentLifecycle/);
  assert.match(instituteAdmin, /studentHistoryDialog/);
  assert.match(instituteAdmin, /resourceForm/);
});

test('Practice Quiz Admin contains quiz workflows without student or resource administration', () => {
  assert.match(practiceAdmin, /Quiz Management/);
  assert.match(practiceAdmin, /Existing Quizzes/);
  assert.match(practiceAdmin, /Student Quiz Attempts/);
  assert.match(practiceAdmin, /statPublishedQuizzes/);
  assert.match(practiceAdmin, /statInactiveQuizzes/);
  assert.doesNotMatch(practiceAdmin, /Registered Students|Manage Learning Resources|studentSearch|studentStatusFilter|resourceForm|resourceList/);
  assert.doesNotMatch(practiceAdmin, /loadStudents|loadResources|changeStudentClass|changeStatus/);
  assert.doesNotMatch(practiceAdmin, /collection\(db,\s*["']students["']\)|collection\(db,\s*["']resources["']\)/);
});

test('Secure CBT Admin contains formal examination workflows only', () => {
  assert.match(secureExamAdmin, /Examination Creator/);
  assert.match(secureExamAdmin, /Secure Examination Reports/);
  assert.match(secureExamAdmin, /adminSaveExamCallable/);
  assert.match(secureExamAdmin, /adminSetExamAvailabilityCallable/);
  assert.match(secureExamAdmin, /adminRegradeExamAttemptCallable/);
  assert.match(secureExamAdmin, /adminPreviewExamAnswerKeyCorrectionCallable/);
  assert.match(secureExamAdmin, /adminApplyExamAnswerKeyCorrectionCallable/);
  assert.match(secureExamAdmin, /adminGetExamAttemptAuditCallable/);
  assert.match(secureExamAdmin, /loadSecureExams/);
  assert.match(secureExamAdmin, /loadSecureExamAttempts/);
  assert.doesNotMatch(secureExamAdmin, /Registered Students|Quiz Management|Manage Learning Resources|studentSearch|studentStatusFilter|resourceForm|quizForm/);
  assert.doesNotMatch(secureExamAdmin, /loadStudents|loadResources|loadQuizzes|loadQuizAttempts|changeStudentClass|changeStatus/);
  assert.doesNotMatch(secureExamAdmin, /collection\(db,\s*["']students["']\)|collection\(db,\s*["']resources["']\)|collection\(db,\s*["']quizzes["']\)|collection\(db,\s*["']quizAttempts["']\)/);
});

test('All admin workspaces provide a return path to the Admin Portal', () => {
  for (const source of [instituteAdmin, practiceAdmin, secureExamAdmin]) {
    assert.match(source, /href="admin-portal\.html"/);
  }
});

test('Student Portal retains its three existing learning destinations', () => {
  assert.match(studentPortal, /href="student-resources\.html"/);
  assert.match(studentPortal, /href="practice-dashboard\.html"/);
  assert.match(studentPortal, /href="secure-exam\.html"/);
});
