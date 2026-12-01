'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const adminUi = read('src/public/secure-exam-admin.html');
const studentUi = read('src/public/secure-exam.html');
const functions = read('functions/index.js');
const rules = read('firestore.rules');

test('Admin interface exposes individual and bulk hide/restore controls', () => {
  assert.match(adminUi, /adminSetExamAvailabilityCallable\s*=\s*httpsCallable\(functions,\s*"adminSetExamAvailability"\)/);
  assert.match(adminUi, /Hide from Students/);
  assert.match(adminUi, /Restore for Students/);
  assert.match(adminUi, /hideSelectedExamsButton/);
  assert.match(adminUi, /restoreSelectedExamsButton/);
  assert.match(adminUi, /applyExamAvailability\("hide"/);
  assert.match(adminUi, /applyExamAvailability\("restore"/);
});

test('Availability callable is administrator-only, transactional, capped and audited', () => {
  assert.match(functions, /exports\.adminSetExamAvailability\s*=\s*onCall/);
  assert.match(functions, /const adminUid = requireAdmin\(request\)/);
  assert.match(functions, /examIdsInput\.length > 200/);
  assert.match(functions, /new Set\(examIds\)\.size !== examIds\.length/);
  assert.match(functions, /db\.runTransaction\(async \(tx\) => \{/);
  assert.match(functions, /examAvailabilityAuditLogs/);
  assert.match(functions, /studentHiddenPreviousStatus/);
});

test('Student exam discovery and Firestore authorization both require published exams', () => {
  assert.match(studentUi, /where\("status",\s*"==",\s*"published"\)/);
  assert.match(rules, /resource\.data\.status == "published"/);
  assert.match(rules, /resource\.data\.targetClass == studentClass\(\)/);
});
