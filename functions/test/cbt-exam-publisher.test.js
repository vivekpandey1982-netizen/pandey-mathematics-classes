'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareV2ExamQuestions, assertV2PublishCompatibility } = require('../cbt-exam-publisher');

function rulesFor(max = 4) {
  return Array.from({ length: 16 }, (_, mask) => ({
    selectedIndices: [0, 1, 2, 3].filter((index) => (mask & (1 << index)) !== 0),
    marks: mask === 0 ? 0 : mask === 5 ? max : -1
  }));
}

const base = {
  totalQuestions: 1,
  subjects: ['Mathematics']
};

test('schema-v2 all-single question set resolves to legacy-compatible mcq format', () => {
  const result = prepareV2ExamQuestions({
    ...base,
    questions: [{ text: '2+2?', options: ['1', '2', '3', '4'], correctIndex: 3 }]
  });
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.questionFormat, 'mcq');
  assert.equal(result.publicQuestions[0].questionType, 'single');
  assert.equal('correctIndex' in result.publicQuestions[0], false);
  assert.equal(result.privateQuestions[0].correctIndex, 3);
});

test('schema-v2 multiple-correct question set stores answer and rules privately', () => {
  const result = prepareV2ExamQuestions({
    ...base,
    questionFormat: 'multiple-correct',
    questions: [{
      questionType: 'multiple', text: 'Select primes', options: ['2', '4', '5', '9'],
      correctIndices: [0, 2], maxMarks: 4,
      markingRules: { mode: 'custom', allowNegativeScore: true, rules: rulesFor() }
    }]
  });
  assert.equal(result.questionFormat, 'multiple-correct');
  assert.equal(result.publicQuestions[0].correctIndices, undefined);
  assert.equal(result.publicQuestions[0].markingRules, undefined);
  assert.deepEqual(result.privateQuestions[0].correctIndices, [0, 2]);
  assert.equal(result.privateQuestions[0].markingRules.rules.length, 16);
});

test('schema-v2 numerical question stores correct answer and tolerance privately', () => {
  const result = prepareV2ExamQuestions({
    ...base,
    questionFormat: 'numerical',
    questions: [{
      questionType: 'numerical', text: 'Evaluate 5/2', correctAnswer: '2.5', tolerance: '0.01',
      numericalMarking: { correct: 4, incorrect: -1, unattempted: 0 }
    }]
  });
  assert.equal(result.publicQuestions[0].correctAnswer, undefined);
  assert.equal(result.publicQuestions[0].tolerance, undefined);
  assert.equal(result.privateQuestions[0].correctAnswer, '2.5');
  assert.equal(result.privateQuestions[0].tolerance, '0.01');
});

test('mixed schema-v2 examination requires at least two question types', () => {
  assert.throws(() => prepareV2ExamQuestions({
    ...base,
    questionFormat: 'mixed',
    questions: [{ text: '2+2?', options: ['1', '2', '3', '4'], correctIndex: 3 }]
  }), /at least two different question types/);
});

test('schema-v2 format rejects a mismatch between selected format and question types', () => {
  assert.throws(() => prepareV2ExamQuestions({
    ...base,
    questionFormat: 'numerical',
    questions: [{ text: '2+2?', options: ['1', '2', '3', '4'], correctIndex: 3 }]
  }), /does not match/);
});

test('mixed schema-v2 examination can contain all three supported types', () => {
  const result = prepareV2ExamQuestions({
    totalQuestions: 3,
    subjects: ['Mathematics'],
    questionFormat: 'mixed',
    questions: [
      { text: '2+2?', options: ['1', '2', '3', '4'], correctIndex: 3 },
      { questionType: 'multiple', text: 'Select primes', options: ['2', '4', '5', '9'], correctIndices: [0, 2], maxMarks: 4, markingRules: { mode: 'custom', allowNegativeScore: false, rules: rulesFor() } },
      { questionType: 'numerical', text: '5/2?', correctAnswer: '2.5', tolerance: '0.01' }
    ]
  });
  assert.equal(result.questionFormat, 'mixed');
  assert.deepEqual(result.publicQuestions.map((q) => q.questionType), ['single', 'multiple', 'numerical']);
  assert.equal(result.publicQuestions[1].correctIndices, undefined);
  assert.equal(result.publicQuestions[2].tolerance, undefined);
});


test('schema-v2 multiple and numerical exams are publish-compatible in production', () => {
  const prepared = prepareV2ExamQuestions({
    ...base,
    questionFormat: 'numerical',
    questions: [{ questionType: 'numerical', text: '5/2?', correctAnswer: '2.5', tolerance: '0.01' }]
  });
  assert.doesNotThrow(() => assertV2PublishCompatibility(prepared, 'published'));
});

test('schema-v2 mixed typed exams are publish-compatible without pilot flags', () => {
  const prepared = prepareV2ExamQuestions({
    totalQuestions: 2, subjects: ['Mathematics'], questionFormat: 'mixed',
    questions: [
      { text: '2+2?', options: ['1', '2', '3', '4'], correctIndex: 3 },
      { questionType: 'multiple', text: 'Select primes', options: ['2', '4', '5', '9'], correctIndices: [0, 2], maxMarks: 4, markingRules: { mode: 'custom', allowNegativeScore: false, rules: rulesFor() } }
    ]
  });
  assert.doesNotThrow(() => assertV2PublishCompatibility(prepared, 'published'));
});

test('schema-v2 single-correct exams remain publish-compatible with the legacy student player', () => {
  const prepared = prepareV2ExamQuestions({
    ...base,
    questions: [{ text: '2+2?', options: ['1', '2', '3', '4'], correctIndex: 3 }]
  });
  assert.doesNotThrow(() => assertV2PublishCompatibility(prepared, 'published'));
});


test('schema-v2 typed exams publish without a production pilot flag', () => {
  const prepared = prepareV2ExamQuestions({
    totalQuestions: 2, subjects: ['Mathematics'], questionFormat: 'mixed',
    questions: [
      { text: '2+2?', options: ['1', '2', '3', '4'], correctIndex: 3 },
      { questionType: 'multiple', text: 'Select primes', options: ['2', '4', '5', '9'], correctIndices: [0, 2], maxMarks: 4, markingRules: { mode: 'custom', allowNegativeScore: false, rules: rulesFor() } }
    ]
  });
  assert.doesNotThrow(() => assertV2PublishCompatibility(prepared, 'published'));
});
