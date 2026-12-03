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
const deployScript = read('PMC_DEPLOY_EXAM_AVAILABILITY_FUNCTION.bat');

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
  assert.match(studentUi, /getAvailableSecureExams/);
  assert.match(rules, /resource\.data\.status == "published"/);
  assert.match(rules, /resource\.data\.targetClass == studentClass\(\)/);
  assert.match(rules, /request\.auth\.uid in resource\.data\.assignedStudentUids/);
});


test('Availability deployment helper is branch-guarded and deploys only the new callable after explicit confirmation', () => {
  const deployCommand = deployScript.split(/\r?\n/).find(line => line.includes('firebase.cmd deploy'));
  assert.ok(deployCommand, 'A Firebase deployment command must be present.');
  assert.match(deployCommand, /--only functions:adminSetExamAvailability/);
  assert.doesNotMatch(deployCommand, /--only\s+functions(?:\s|$)/);
  assert.ok(deployScript.includes('feature/exam-availability-controls'));
  assert.match(deployScript, /git pull --ff-only origin %BRANCH%/);
  assert.match(deployScript, /npm.cmd test/);
  assert.match(deployScript, /DEPLOY-AVAILABILITY-FUNCTION/);
});
