'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../cbt-question-engine');

function allCombinationRules(markFor) {
  return Array.from({ length: 16 }, (_, mask) => ({
    selectedIndices: [0, 1, 2, 3].filter((index) => (mask & (1 << index)) !== 0),
    marks: markFor(mask)
  }));
}

function multipleKey({ allowNegativeScore = true } = {}) {
  return {
    correctIndices: [0, 2],
    maxMarks: 4,
    markingRules: {
      mode: 'custom',
      allowNegativeScore,
      rules: allCombinationRules((mask) => {
        if (mask === 0) return 0;
        if (mask === 5) return 4; // A + C
        if (mask === 1 || mask === 4) return 2; // A or C
        return -1;
      })
    }
  };
}

test('legacy single-correct question normalizes to the v2 public/private split', () => {
  const result = engine.validateAndNormalizeQuestionSet([
    { text: '2 + 2 = ?', options: ['1', '2', '3', '4'], correctIndex: 3, subject: 'Maths' }
  ], 1, ['Maths']);
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.publicQuestions[0].questionType, 'single');
  assert.equal('correctIndex' in result.publicQuestions[0], false);
  assert.equal(result.privateQuestions[0].correctIndex, 3);
});

test('multiple-correct question requires two or more unique correct options and all 16 rules', () => {
  const result = engine.validateAndNormalizeQuestionSet([{
    questionType: 'multiple', text: 'Select primes', options: ['2', '4', '5', '9'],
    correctIndices: [2, 0], maxMarks: 4,
    markingRules: { mode: 'custom', allowNegativeScore: true, rules: allCombinationRules(() => 0) },
    subject: 'Maths'
  }], 1, ['Maths']);
  assert.deepEqual(result.privateQuestions[0].correctIndices, [0, 2]);
  assert.equal(result.publicQuestions[0].correctIndices, undefined);
});

test('multiple-correct grading uses explicit combination rules', () => {
  const key = multipleKey();
  assert.deepEqual(engine.gradeMultipleResponse([0, 2], key), { status: 'correct', marksAwarded: 4, selectedIndices: [0, 2] });
  assert.equal(engine.gradeMultipleResponse([0], key).marksAwarded, 2);
  assert.equal(engine.gradeMultipleResponse([0, 1], key).marksAwarded, -1);
  assert.equal(engine.gradeMultipleResponse([], key).status, 'unattempted');
});

test('multiple-correct zero-floor setting clamps negative rule scores', () => {
  assert.equal(engine.gradeMultipleResponse([0, 1], multipleKey({ allowNegativeScore: false })).marksAwarded, 0);
  assert.equal(engine.gradeMultipleResponse([0, 1], multipleKey({ allowNegativeScore: true })).marksAwarded, -1);
});

test('multiple-correct marking table rejects missing, duplicate and non-zero unanswered rules', () => {
  const base = allCombinationRules(() => 0);
  assert.throws(() => engine.validateAndNormalizeQuestionSet([{
    questionType: 'multiple', text: 'Q', options: ['A', 'B', 'C', 'D'], correctIndices: [0, 1],
    markingRules: { mode: 'custom', allowNegativeScore: true, rules: base.slice(1) }
  }], 1, ['Maths']), /all 16/);
  const duplicate = [...base]; duplicate[1] = { ...duplicate[0] };
  assert.throws(() => engine.validateAndNormalizeQuestionSet([{
    questionType: 'multiple', text: 'Q', options: ['A', 'B', 'C', 'D'], correctIndices: [0, 1],
    markingRules: { mode: 'custom', allowNegativeScore: true, rules: duplicate }
  }], 1, ['Maths']), /duplicate/);
  const nonzeroEmpty = [...base]; nonzeroEmpty[0] = { selectedIndices: [], marks: 1 };
  assert.throws(() => engine.validateAndNormalizeQuestionSet([{
    questionType: 'multiple', text: 'Q', options: ['A', 'B', 'C', 'D'], correctIndices: [0, 1],
    markingRules: { mode: 'custom', allowNegativeScore: true, rules: nonzeroEmpty }
  }], 1, ['Maths']), /unanswered/);
});

test('numerical question keeps correct answer and tolerance private', () => {
  const result = engine.validateAndNormalizeQuestionSet([{
    questionType: 'numerical', text: 'Evaluate 5/2', subject: 'Maths',
    correctAnswer: '2.50', tolerance: '0.01',
    numericalMarking: { correct: 4, incorrect: -1, unattempted: 0 }
  }], 1, ['Maths']);
  assert.equal(result.publicQuestions[0].options, undefined);
  assert.equal(result.publicQuestions[0].correctAnswer, undefined);
  assert.equal(result.privateQuestions[0].correctAnswer, '2.50');
  assert.equal(result.privateQuestions[0].tolerance, '0.01');
});

test('numerical tolerance is inclusive and uses exact decimal arithmetic', () => {
  assert.equal(engine.decimalWithinTolerance('2.49', '2.50', '0.01'), true);
  assert.equal(engine.decimalWithinTolerance('2.51', '2.50', '0.01'), true);
  assert.equal(engine.decimalWithinTolerance('2.5100001', '2.50', '0.01'), false);
  assert.equal(engine.decimalWithinTolerance('2.5e0', '2.50', '0.00'), true);
});

test('numerical grading handles correct, incorrect and unanswered responses', () => {
  const key = { correctAnswer: '2.5', tolerance: '0.01', numericalMarking: { correct: 4, incorrect: -1, unattempted: 0 } };
  assert.deepEqual(engine.gradeNumericalResponse('2.51', key), { status: 'correct', marksAwarded: 4 });
  assert.deepEqual(engine.gradeNumericalResponse('2.52', key), { status: 'incorrect', marksAwarded: -1 });
  assert.deepEqual(engine.gradeNumericalResponse('  ', key), { status: 'unattempted', marksAwarded: 0 });
});

test('typed response validation rejects mismatched types, duplicate indices and malformed numbers', () => {
  assert.deepEqual(engine.validateTypedResponse('multiple', { type: 'multiple', selectedIndices: [2, 0] }), { type: 'multiple', selectedIndices: [0, 2] });
  assert.throws(() => engine.validateTypedResponse('multiple', { type: 'multiple', selectedIndices: [1, 1] }), /duplicate/);
  assert.throws(() => engine.validateTypedResponse('numerical', { type: 'numerical', value: '1,000' }), /valid finite decimal/);
  assert.throws(() => engine.validateTypedResponse('single', { type: 'single', selectedIndex: 2 }), /legacy answers array/);
});

test('single-correct grading preserves the existing marking-scheme semantics', () => {
  const scheme = { correct: 4, incorrect: -1, unattempted: 0 };
  assert.deepEqual(engine.gradeSingleResponse(2, { correctIndex: 2 }, scheme), { status: 'correct', marksAwarded: 4 });
  assert.deepEqual(engine.gradeSingleResponse(1, { correctIndex: 2 }, scheme), { status: 'incorrect', marksAwarded: -1 });
  assert.deepEqual(engine.gradeSingleResponse(-1, { correctIndex: 2 }, scheme), { status: 'unattempted', marksAwarded: 0 });
});

test('decimal comparison handles negative values, scientific notation and zero tolerance', () => {
  assert.equal(engine.decimalWithinTolerance('-1.25', '-1.25', '0'), true);
  assert.equal(engine.decimalWithinTolerance('1.25e2', '125', '0'), true);
  assert.equal(engine.decimalWithinTolerance('0.0009', '0.001', '0.0001'), true);
  assert.equal(engine.decimalWithinTolerance('0.000899', '0.001', '0.0001'), false);
});

test('decimal parser rejects non-finite values, commas and oversized exponents', () => {
  for (const value of ['NaN', 'Infinity', '1,000', '1e101', '--2', '']) {
    assert.throws(() => engine.decimalWithinTolerance(value, '1', '0'));
  }
});

test('multiple-correct rule scores cannot exceed the configured maximum', () => {
  const rules = allCombinationRules(() => 5);
  assert.throws(() => engine.validateAndNormalizeQuestionSet([{
    questionType: 'multiple', text: 'Q', options: ['A', 'B', 'C', 'D'], correctIndices: [0, 1], maxMarks: 4,
    markingRules: { mode: 'custom', allowNegativeScore: true, rules }
  }], 1, ['Maths']), /between -10000 and 4/);
});


test('typed response arrays normalize unanswered values and preserve display order', () => {
  const questions = [
    { questionType: 'single' },
    { questionType: 'multiple' },
    { questionType: 'numerical' }
  ];
  const normalized = engine.normalizeTypedResponses(questions, [
    null,
    { type: 'multiple', selectedIndices: [2, 0] },
    { type: 'numerical', value: '2.50' }
  ]);
  assert.deepEqual(normalized, [
    null,
    { type: 'multiple', selectedIndices: [0, 2] },
    { type: 'numerical', value: '2.50' }
  ]);
});

test('typed response arrays reject wrong length and question-type mismatches', () => {
  const questions = [{ questionType: 'multiple' }, { questionType: 'numerical' }];
  assert.throws(() => engine.normalizeTypedResponses(questions, [null]), /count does not match/);
  assert.throws(() => engine.normalizeTypedResponses(questions, [
    { type: 'numerical', value: '2' }, { type: 'multiple', selectedIndices: [0, 1] }
  ]), /type does not match/);
});

test('omitted typed response payload preserves the latest server-saved response array', () => {
  const questions = [{ questionType: 'single' }, { questionType: 'multiple' }];
  const saved = [null, { type: 'multiple', selectedIndices: [1, 3] }];
  assert.deepEqual(engine.normalizeTypedResponses(questions, undefined, saved), saved);
  assert.deepEqual(engine.normalizeTypedResponses(questions, undefined, undefined), [null, null]);
});

test('legacy answers array cannot carry responses for multiple or numerical questions', () => {
  const questions = [{ questionType: 'single' }, { questionType: 'multiple' }, { questionType: 'numerical' }];
  assert.deepEqual(engine.validateLegacyAnswersForQuestions(questions, [2, -1, -1]), [2, -1, -1]);
  assert.throws(() => engine.validateLegacyAnswersForQuestions(questions, [2, 1, -1]), /typed response field/);
  assert.throws(() => engine.validateLegacyAnswersForQuestions(questions, [2, -1, 0]), /typed response field/);
});

test('unified question grading dispatches to the existing single and new typed grading paths', () => {
  const scheme = { correct: 4, incorrect: -1, unattempted: 0 };
  assert.deepEqual(
    engine.gradeQuestionResponse({ questionType: 'single' }, { correctIndex: 1 }, 1, null, scheme),
    { status: 'correct', marksAwarded: 4 }
  );
  assert.equal(
    engine.gradeQuestionResponse({ questionType: 'multiple' }, multipleKey(), -1,
      { type: 'multiple', selectedIndices: [0] }, scheme).marksAwarded,
    2
  );
  assert.equal(
    engine.gradeQuestionResponse({ questionType: 'numerical' },
      { correctAnswer: '3.14', tolerance: '0.01', numericalMarking: { correct: 4, incorrect: -1, unattempted: 0 } },
      -1, { type: 'numerical', value: '3.15' }, scheme).status,
    'correct'
  );
});


test('optional chapter/topic tags are preserved in public questions for performance reporting', () => {
  const result = engine.validateAndNormalizeQuestionSet([
    { text: 'Find the probability of an event.', options: ['0', '1/2', '1', '2'], correctIndex: 1, subject: 'Maths', chapter: 'Probability' }
  ], 1, ['Maths']);
  assert.equal(result.publicQuestions[0].chapter, 'Probability');
  assert.equal('chapter' in result.privateQuestions[0], false);
});

test('chapter/topic tags are optional and length-limited', () => {
  const base = { text: '2 + 2 = ?', options: ['1', '2', '3', '4'], correctIndex: 3, subject: 'Maths' };
  const withoutTag = engine.validateAndNormalizeQuestionSet([base], 1, ['Maths']);
  assert.equal('chapter' in withoutTag.publicQuestions[0], false);
  assert.throws(() => engine.validateAndNormalizeQuestionSet([{ ...base, chapter: 'x'.repeat(101) }], 1, ['Maths']), /100 characters or fewer/);
});


test('multiple-correct questions preserve optional chapter/topic tags in public metadata', () => {
  const result = engine.validateAndNormalizeQuestionSet([{
    questionType: 'multiple', text: 'Select the prime numbers.', options: ['2', '4', '5', '9'],
    correctIndices: [0, 2], maxMarks: 4,
    markingRules: { mode: 'custom', allowNegativeScore: true, rules: allCombinationRules(() => 0) },
    subject: 'Maths', chapter: 'Number Theory'
  }], 1, ['Maths']);
  assert.equal(result.publicQuestions[0].chapter, 'Number Theory');
  assert.equal('chapter' in result.privateQuestions[0], false);
});
