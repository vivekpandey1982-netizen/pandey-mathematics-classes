'use strict';

const { validateAndNormalizeQuestionSet, QuestionValidationError } = require('./cbt-question-engine');

const FORMAT_TYPES = Object.freeze({
  mcq: ['single'],
  'multiple-correct': ['multiple'],
  numerical: ['numerical']
});

/**
 * Prepare schema-v2 question data for the trusted Firebase publishing callable.
 * The returned public and private arrays are deliberately separate.
 */
function prepareV2ExamQuestions({ questions, totalQuestions, subjects, questionFormat }) {
  const normalized = validateAndNormalizeQuestionSet(questions, totalQuestions, subjects);
  const types = [...new Set(normalized.publicQuestions.map((question) => question.questionType))];
  let resolvedFormat = questionFormat;

  if (resolvedFormat == null || resolvedFormat === '') {
    if (types.length > 1) resolvedFormat = 'mixed';
    else if (types[0] === 'single') resolvedFormat = 'mcq';
    else if (types[0] === 'multiple') resolvedFormat = 'multiple-correct';
    else resolvedFormat = 'numerical';
  }

  if (resolvedFormat === 'mixed') {
    if (types.length < 2) {
      throw new QuestionValidationError('Mixed format requires at least two different question types.');
    }
  } else {
    const allowedTypes = FORMAT_TYPES[resolvedFormat];
    if (!allowedTypes || types.some((type) => !allowedTypes.includes(type))) {
      throw new QuestionValidationError('The selected examination format does not match its question types.');
    }
  }

  return {
    schemaVersion: 2,
    questionFormat: resolvedFormat,
    publicQuestions: normalized.publicQuestions,
    privateQuestions: normalized.privateQuestions
  };
}

function assertV2PublishCompatibility(_prepared, _status) {
  // V13.3 supports publishing all schema-v2 question types in production.
  // Question validation and answer-key separation remain enforced by the engine.
}


module.exports = { prepareV2ExamQuestions, assertV2PublishCompatibility };
