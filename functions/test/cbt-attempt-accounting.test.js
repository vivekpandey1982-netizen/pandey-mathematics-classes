'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  resolveAttemptCandidateType,
  countSubmittedAttemptsByExam,
  resolveParticipationCandidateType,
  effectiveAttemptUsage,
  isAttemptLimitExhausted
} = require('../cbt-attempt-accounting');

const root = path.resolve(__dirname, '../..');

test('Explicit attempt candidate type takes precedence over linked legacy session data', () => {
  assert.equal(resolveAttemptCandidateType(
    { candidateType: 'commercial' },
    { candidateType: 'pmc' }
  ), 'commercial');
  assert.equal(resolveAttemptCandidateType(
    { candidateType: 'pmc' },
    { candidateType: 'commercial' }
  ), 'pmc');
});

test('Legacy attempts inherit candidate type from their linked session', () => {
  assert.equal(resolveAttemptCandidateType({}, { candidateType: 'commercial' }), 'commercial');
  assert.equal(resolveAttemptCandidateType({}, { candidateType: 'pmc' }), 'pmc');
});

test('Pre-snapshot legacy attempts retain the established PMC fallback', () => {
  assert.equal(resolveAttemptCandidateType({}, null), 'pmc');
  assert.equal(resolveAttemptCandidateType({ candidateType: 'unknown' }, null), 'pmc');
});

test('Submitted attempts are counted independently for PMC and commercial identities', () => {
  const attempts = [
    { examId: 'exam-1', candidateType: 'pmc' },
    { examId: 'exam-1', candidateType: 'commercial' },
    { examId: 'exam-1', sessionId: 'legacy-commercial' },
    { examId: 'exam-1', sessionId: 'legacy-pmc' },
    { examId: 'exam-2', candidateType: 'commercial' }
  ];
  const sessions = new Map([
    ['legacy-commercial', { candidateType: 'commercial' }],
    ['legacy-pmc', { candidateType: 'pmc' }]
  ]);

  const pmc = countSubmittedAttemptsByExam(attempts, 'pmc', sessions);
  const commercial = countSubmittedAttemptsByExam(attempts, 'commercial', sessions);

  assert.equal(pmc.get('exam-1'), 2);
  assert.equal(commercial.get('exam-1'), 2);
  assert.equal(commercial.get('exam-2'), 1);
  assert.equal(pmc.has('exam-2'), false);
});

test('Firestore attempt snapshots and plain attempt objects use the same counter', () => {
  const docs = [
    { id: 'a', data: () => ({ examId: 'exam-1', candidateType: 'commercial' }) },
    { id: 'b', data: () => ({ examId: 'exam-1', candidateType: 'pmc' }) }
  ];
  assert.equal(countSubmittedAttemptsByExam(docs, 'commercial').get('exam-1'), 1);
});

test('Legacy participation records can be identified from their scoped document IDs', () => {
  assert.equal(resolveParticipationCandidateType({}, 'exam-1_student-1_commercial'), 'commercial');
  assert.equal(resolveParticipationCandidateType({}, 'exam-1_student-1_pmc'), 'pmc');
  assert.equal(resolveParticipationCandidateType({ candidateType: 'commercial' }, 'legacy_pmc'), 'commercial');
  assert.equal(resolveParticipationCandidateType({}, 'unscoped-record'), null);
});

test('Started and submitted records are combined without double-counting the same attempts', () => {
  assert.equal(effectiveAttemptUsage(3, 2), 3);
  assert.equal(effectiveAttemptUsage(1, 2), 2);
  assert.equal(effectiveAttemptUsage(undefined, 2), 2);
  assert.equal(effectiveAttemptUsage(-1, -4), 0);
});

test('Exhausted exams are excluded from discovery but unlimited exams remain available', () => {
  assert.equal(isAttemptLimitExhausted(1, 1), true);
  assert.equal(isAttemptLimitExhausted(2, 2), true);
  assert.equal(isAttemptLimitExhausted(1, 2), false);
  assert.equal(isAttemptLimitExhausted(0, 1), false);
  assert.equal(isAttemptLimitExhausted(100, 'unlimited'), false);
});

test('Both portals consume server-authoritative attempt usage and preserve the existing CBT player', () => {
  const functions = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
  const pmcPortal = fs.readFileSync(path.join(root, 'src/public/secure-exam.html'), 'utf8');
  const commercialPortal = fs.readFileSync(path.join(root, 'src/public/commercial-dashboard.html'), 'utf8');
  const player = fs.readFileSync(path.join(root, 'src/public/js/exam-player.js'), 'utf8');

  assert.match(functions, /countSubmittedAttemptsByExam\(attemptsSnap\.docs, 'pmc', sessionsById\)/);
  assert.match(functions, /countSubmittedAttemptsByExam\(submittedAttemptsSnap\.docs, candidateType, sessionsById\)/);
  assert.match(functions, /attemptsUsed: effectiveAttemptUsage\(startedByExam\.get\(examSnap\.id\), submittedByExam\.get\(examSnap\.id\)\)/);
  assert.match(functions, /attemptsAllowed: exam\.attemptsAllowed === 'unlimited'/);
  assert.match(pmcPortal, /Number\(exam\.attemptsUsed\)/);
  assert.match(pmcPortal, /payload\.contractVersion !== 2/);
  assert.match(pmcPortal, /validUsage/);
  assert.match(commercialPortal, /function commercialExamAvailability\(test, nowMillis\)/);
  assert.match(commercialPortal, /test\.attemptsUsed/);
  assert.match(commercialPortal, /test\.attemptsAllowed/);
  assert.match(commercialPortal, /launch\.disabled=!availability\.canStart/);
  assert.match(player, /historicalReview/);
});
