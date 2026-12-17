'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const player = fs.readFileSync(path.join(root, 'src/public/js/exam-player.js'), 'utf8');
const playerHtml = fs.readFileSync(path.join(root, 'src/public/exam-player.html'), 'utf8');
const adminHtml = fs.readFileSync(path.join(root, 'src/public/secure-exam-admin.html'), 'utf8');
const functions = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');

test('player keeps the established palette, question scroll region and fixed action controls', () => {
  for (const id of ['questionScroll', 'questionPalette', 'clearAnswer', 'markReview', 'previousQuestion', 'nextQuestion', 'submitExam']) {
    assert.match(playerHtml, new RegExp(`id="${id}"`));
  }
  assert.match(playerHtml, /grid-template-rows:[^;]*58px/);
  assert.match(player, /ui\.question\.replaceChildren\(\)/);
});

test('player recognizes answered states for all three question types', () => {
  assert.match(player, /function isAnswered\(index\)/);
  assert.match(player, /question\.questionType\s*\|\|\s*"single"/);
  assert.match(player, /response\.type === "multiple"/);
  assert.match(player, /response\.type === "numerical"/);
});

test('typed responses participate in pending cache, restore and progress saves', () => {
  assert.match(player, /responses:exam\.responses/);
  assert.match(player, /local\.responses/);
  assert.match(player, /responses:exam\.responses\.map/);
  assert.ok(player.includes("responses:isResponseArray(s.responses,questions)"));
});

test('player renders checkbox and numerical controls and clears either typed response', () => {
  assert.match(player, /checkbox\.type="checkbox"/);
  assert.match(player, /input\.type="number";input\.step="any"/);
  assert.match(player, /exam\.responses\[i\]=null/);
});

test('manual submission includes typed responses and answer review supports both typed types', () => {
  assert.match(player, /submitExam\(\{sessionId:exam\.sessionId,answers:\[\.\.\.exam\.answers\],responses:/);
  assert.match(player, /const type = q\.questionType \|\| "single"/);
  assert.match(player, /type === "multiple"/);
  assert.match(player, /type === "numerical"/);
});

test('admin builder exposes single, multiple and numerical question authoring', () => {
  for (const value of ['value="single"', 'value="multiple"', 'value="numerical"']) assert.ok(adminHtml.includes(value));
  assert.ok(adminHtml.includes('examMultipleRulesGrid'));
  assert.ok(adminHtml.includes('examAllowNegativeScore'));
  assert.ok(adminHtml.includes('examNumericalTolerance'));
  assert.ok(adminHtml.includes('schemaVersion: 2'));
});


test('student sees graduated tab-switch warnings on return without pausing or submitting the exam', () => {
  for (const id of ['tabSwitchWarningDialog','tabSwitchWarningTitle','tabSwitchWarningMessage','acknowledgeTabSwitchWarning']) {
    assert.ok(playerHtml.includes(`id="${id}"`), `missing warning UI element: ${id}`);
  }
  assert.match(player, /function tabSwitchWarningCopy\(count\)/);
  assert.match(player, /Warning 1: Examination screen left/);
  assert.match(player, /Warning 2: Repeated screen leaving/);
  assert.match(player, /Final warning: Attempt flagged for review/);
  assert.match(player, /Reminder: Attempt remains flagged/);
  assert.match(player, /function showTabSwitchWarning\(\)/);
  assert.match(player, /function acknowledgeTabSwitchWarning\(\)/);
  assert.match(player, /document\.addEventListener\("visibilitychange",onVisibility\)/);
  assert.match(player, /if\(document\.hidden\)\s*\{\s*tabSwitchCount=Math\.min\(10000,tabSwitchCount\+1\);\s*markDirty\(0\);\s*return;\s*\}\s*showTabSwitchWarning\(\)/);
  assert.match(playerHtml, /The examination timer continues while you view these instructions\./);
  assert.doesNotMatch(player, /tabSwitchCount[^;]{0,100}submitCurrentAttempt\(true\)/);
});

test('Admin secure exam reports show screen-leaving count and review flag', () => {
  assert.match(adminHtml, /Exam screen left:/);
  assert.match(adminHtml, /attempt\.tabSwitchReviewFlag === true \|\| screenLeaveCount >= 3/);
  assert.match(adminHtml, /Flagged for Admin review/);
});

test('Answer-key Apply is invalidated when correction fields change after Preview', () => {
  assert.match(adminHtml, /function invalidateAnswerKeyCorrectionPreview\(\)/);
  assert.match(adminHtml, /answerKeyCorrectionReason"\)\.addEventListener\("input", noteAnswerKeyCorrectionEdit\)/);
  assert.match(adminHtml, /answerKeyQuestionList"\)\.addEventListener\("input", noteAnswerKeyCorrectionEdit\)/);
  assert.match(adminHtml, /answerKeyQuestionList"\)\.addEventListener\("change", noteAnswerKeyCorrectionEdit\)/);
  assert.match(adminHtml, /previewRevision !== answerKeyCorrectionEditRevision/);
  assert.match(adminHtml, /JSON\.stringify\(currentCorrections\) === JSON\.stringify\(preview\.corrections\)/);
});

test('typed production examinations are not restricted by owner-pilot flags or UID allowlists', () => {
  assert.doesNotMatch(functions, /PMC_ENABLE_TYPED_EXAMS|PMC_TYPED_EXAM_TEST_UIDS|typedExamPilotUidAllowed/);
  assert.match(functions, /allowTypedInProduction: true/);
});
