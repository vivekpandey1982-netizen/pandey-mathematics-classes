'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Test Series administration is server-authorized and maps existing Secure CBT exam IDs', () => {
  const source = read('functions/index.js');
  assert.match(source, /exports\.adminListTestSeriesExams\s*=\s*onCall/);
  assert.match(source, /exports\.adminListTestSeries\s*=\s*onCall/);
  assert.match(source, /exports\.adminSaveTestSeries\s*=\s*onCall/);
  assert.match(source, /const adminUid = requireAdmin\(request\)/);
  assert.match(source, /db\.doc\('exams\/' \+ test\.examId\)/);
  assert.match(source, /does not include the selected subject/);
  assert.match(source, /normalizeTestSeriesTests/);
});

test('Test Series mappings require at least one examination', () => {
  const source = read('functions/index.js');
  assert.match(source, /!Array\.isArray\(input\) \|\| input\.length < 1 \|\| input\.length > 200/);
});

test('Test Series exposes schedule and manual-closure metadata without changing exam authorization', () => {
  const source = read('functions/index.js');
  assert.match(source, /scheduledStart: exam\.scheduledStart\?\.toDate/);
  assert.match(source, /scheduledEnd: exam\.scheduledEnd\?\.toDate/);
  assert.match(source, /manuallyClosed: exam\.manuallyClosed === true/);
});

test('Admin Test Series filters exams by subject and displays schedule metadata', () => {
  const admin = read('src/public/test-series-admin.html');
  assert.match(admin, /exams\.filter\(e=>Array\.isArray\(e\.subjects\)&&e\.subjects\.includes\(subject\)\)/);
  assert.match(admin, /examScheduleLabel/);
  assert.match(admin, /function examStatusLabel\(exam\)/);
  assert.match(admin, /closed by Admin/);
  assert.match(admin, /\"scheduled\"/);
  assert.match(admin, /addEventListener\("change",refreshMappingOptions\)/);
});

test('Student Test Series labels upcoming, available and closed exams', () => {
  const student = read('src/public/my-test-series.html');
  assert.match(student, /function getAvailability\(test\)/);
  assert.match(student, /"Upcoming"/);
  assert.match(student, /"Available"/);
  assert.match(student, /"Closed"/);
  assert.match(student, /aria-disabled/);
});

test('Student Test Series discovery preserves existing class and selected-student access checks', () => {
  const source = read('functions/index.js');
  assert.match(source, /exports\.getMyTestSeries\s*=\s*onCall/);
  assert.match(source, /const student = await requireApprovedStudent\(uid\)/);
  assert.match(source, /where\('targetClass', '==', String\(student\.class \|\| ''\)\)/);
  assert.match(source, /where\('status', '==', 'published'\)/);
  assert.match(source, /exam\.assignmentMode !== 'selected'/);
  assert.match(source, /exam\.assignedStudentUids\.includes\(uid\)/);
});

test('Student portal links to My Test Series without replacing existing learning routes', () => {
  const portal = read('src/public/student-portal.html');
  assert.match(portal, /my-test-series\.html/);
  assert.match(portal, /student-resources\.html/);
  assert.match(portal, /practice-dashboard\.html/);
  assert.match(portal, /secure-exam\.html/);
  const examPage = read('src/public/secure-exam.html');
  assert.match(examPage, /new URLSearchParams\(location\.search\)\.get\("examId"\)/);
  assert.match(examPage, /filter\(item => item\.id === requestedExamId\)/);
});

test('Test Series admin UI uses callable functions and maps exam IDs rather than copying questions', () => {
  const admin = read('src/public/test-series-admin.html');
  assert.match(admin, /adminListTestSeriesExams/);
  assert.match(admin, /adminListTestSeries/);
  assert.match(admin, /adminSaveTestSeries/);
  assert.match(admin, /examId/);
  assert.doesNotMatch(admin, /correctIndex|correctIndices|correctAnswer/);
});
