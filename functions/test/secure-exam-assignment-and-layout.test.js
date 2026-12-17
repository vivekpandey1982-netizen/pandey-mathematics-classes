'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Secure CBT selected-student assignment is enforced by trusted server functions', () => {
  const functions = read('functions/index.js');
  assert.match(functions, /exports\.adminListExamStudents\s*=\s*onCall/);
  assert.match(functions, /exports\.getAvailableSecureExams\s*=\s*onCall/);
  assert.match(functions, /assignmentMode:\s*'selected'/);
  assert.match(functions, /assignedStudentUids/);
  assert.match(functions, /exam\.assignmentMode === 'selected'[\s\S]{0,180}assignedStudentUids/);
  assert.match(functions, /approved, active and enrolled in the examination class/);
});

test('Student exam discovery uses server-filtered results, not a broad Firestore exam query', () => {
  const studentPage = read('src/public/secure-exam.html');
  assert.match(studentPage, /getAvailableSecureExams/);
  assert.match(studentPage, /payload\.contractVersion !== 2/);
  assert.match(studentPage, /const exams = payload\.exams/);
  assert.match(studentPage, /validUsage/);
  assert.doesNotMatch(studentPage, /collection\(db,\s*["']exams["']\)/);
});

test('Firestore rules restrict selected-student exam reads', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /resource\.data\.assignmentMode == "selected"/);
  assert.match(rules, /request\.auth\.uid in resource\.data\.assignedStudentUids/);
  assert.match(rules, /resource\.data\.assignmentMode == "class"/);
});

test('Secure CBT exam-player responsive layout breakpoints remain protected', () => {
  const player = read('src/public/exam-player.html');
  assert.match(player, /@media\s*\(min-width:681px\) and \(pointer:fine\)/);
  assert.match(player, /@media\s*\(max-width:680px\) and \(orientation:portrait\)/);
  assert.match(player, /@media\s*\(max-width:900px\) and \(orientation:landscape\) and \(pointer:coarse\)/);
  assert.match(player, /@media\s*\(min-width:681px\) and \(max-height:720px\)/);
  assert.match(player, /height:100dvh/);
});

test('Exam-player interactions and recovery code are retained', () => {
  const player = read('src/public/js/exam-player.js');
  for (const feature of [
    'saveExamProgress', 'flushSaves', 'markDirty', 'deadlineMillis',
    'submitCurrentAttempt', 'visibilitychange', 'navigator.onLine',
    'tabSwitchCount', 'restorePending'
  ]) assert.ok(player.includes(feature), feature + ' should remain present');
});
