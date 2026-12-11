'use strict';

/**
 * Pure validation and grading helpers for PMC CBT schema version 2.
 * This module deliberately has no Firebase imports so its behaviour can be
 * tested with Node's built-in test runner before callable integration.
 */

class QuestionValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'QuestionValidationError';
  }
}

const QUESTION_TYPES = new Set(['single', 'multiple', 'numerical']);
const DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const MAX_DECIMAL_CHARS = 80;
const MAX_ABS_EXPONENT = 100;
const MAX_MARKS = 10000;

function fail(message) {
  throw new QuestionValidationError(message);
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${label} must be an object.`);
  }
}

function assertOnlyKeys(value, allowed, label) {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length) fail(`${label} contains unsupported field(s): ${unexpected.join(', ')}.`);
}

function finiteMark(value, label, { min = -MAX_MARKS, max = MAX_MARKS } = {}) {
  const mark = Number(value);
  if (!Number.isFinite(mark) || mark < min || mark > max) {
    fail(`${label} must be a finite number between ${min} and ${max}.`);
  }
  return mark;
}

function parseDecimal(value, label = 'Numerical value') {
  if (typeof value !== 'string') fail(`${label} must be supplied as text.`);
  const text = value.trim();
  if (!text || text.length > MAX_DECIMAL_CHARS || !DECIMAL_PATTERN.test(text)) {
    fail(`${label} must be a valid finite decimal or scientific-notation value.`);
  }

  const match = text.match(/^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/);
  if (!match) fail(`${label} is invalid.`);
  const sign = match[1] === '-' ? -1n : 1n;
  const integerPart = match[2] || '';
  const fractionPart = match[3] || '';
  const exponent = Number(match[4] || 0);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > MAX_ABS_EXPONENT) {
    fail(`${label} exponent is outside the supported range.`);
  }

  const digits = `${integerPart}${fractionPart}`.replace(/^0+(?=\d)/, '') || '0';
  let coefficient = sign * BigInt(digits);
  let scale = fractionPart.length - exponent;
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  if (scale > MAX_ABS_EXPONENT + MAX_DECIMAL_CHARS) {
    fail(`${label} precision is outside the supported range.`);
  }
  return { coefficient, scale, text };
}

function decimalWithinTolerance(response, correctAnswer, tolerance) {
  const r = parseDecimal(response, 'Student numerical response');
  const a = parseDecimal(correctAnswer, 'Correct numerical answer');
  const t = parseDecimal(tolerance, 'Numerical tolerance');
  if (t.coefficient < 0n) fail('Numerical tolerance cannot be negative.');
  const scale = Math.max(r.scale, a.scale, t.scale);
  const factor = (value) => value.coefficient * (10n ** BigInt(scale - value.scale));
  const difference = factor(r) - factor(a);
  const absoluteDifference = difference < 0n ? -difference : difference;
  return absoluteDifference <= factor(t);
}

function normalizeIndices(indices, label, { minLength = 0, maxLength = 4 } = {}) {
  if (!Array.isArray(indices) || indices.length < minLength || indices.length > maxLength) {
    fail(`${label} must contain between ${minLength} and ${maxLength} option indices.`);
  }
  const normalized = [...indices];
  if (normalized.some((index) => !Number.isInteger(index) || index < 0 || index > 3)) {
    fail(`${label} contains an invalid option index.`);
  }
  if (new Set(normalized).size !== normalized.length) fail(`${label} cannot contain duplicate option indices.`);
  return normalized.sort((a, b) => a - b);
}

function selectionMask(indices) {
  return indices.reduce((mask, index) => mask | (1 << index), 0);
}

function normalizeMultipleMarkingRules(value, maxMarks) {
  assertPlainObject(value, 'Multiple-correct marking rules');
  assertOnlyKeys(value, ['mode', 'allowNegativeScore', 'rules'], 'Multiple-correct marking rules');
  if (!['jee-advanced-style', 'custom'].includes(value.mode)) {
    fail('Multiple-correct marking mode must be jee-advanced-style or custom.');
  }
  if (typeof value.allowNegativeScore !== 'boolean') {
    fail('allowNegativeScore must be true or false.');
  }
  if (!Array.isArray(value.rules) || value.rules.length !== 16) {
    fail('Multiple-correct marking rules must define all 16 possible option combinations.');
  }

  const byMask = {};
  for (const [index, rule] of value.rules.entries()) {
    assertPlainObject(rule, `Marking rule ${index + 1}`);
    assertOnlyKeys(rule, ['selectedIndices', 'marks'], `Marking rule ${index + 1}`);
    const selectedIndices = normalizeIndices(rule.selectedIndices, `Marking rule ${index + 1} selections`);
    const mask = selectionMask(selectedIndices);
    if (Object.prototype.hasOwnProperty.call(byMask, mask)) {
      fail('Multiple-correct marking rules contain a duplicate option combination.');
    }
    const marks = finiteMark(rule.marks, `Marking rule ${index + 1} marks`, { max: maxMarks });
    byMask[mask] = { selectedIndices, marks };
  }
  for (let mask = 0; mask < 16; mask += 1) {
    if (!Object.prototype.hasOwnProperty.call(byMask, mask)) {
      fail('Multiple-correct marking rules must cover every option combination.');
    }
  }
  if (byMask[0].marks !== 0) fail('An unanswered multiple-correct question must award zero marks.');

  return {
    mode: value.mode,
    allowNegativeScore: value.allowNegativeScore,
    rules: Object.keys(byMask).map(Number).sort((a, b) => a - b).map((mask) => byMask[mask])
  };
}

function validateAndNormalizeQuestion(question, index, subjects) {
  const label = `Question ${index + 1}`;
  assertPlainObject(question, label);
  const text = typeof question.text === 'string' ? question.text.trim() : '';
  if (!text) fail(`${label} has no question text.`);
  const subject = String(question.subject || subjects[0] || 'Mathematics');
  if (!subjects.includes(subject)) fail(`${label} uses a subject that was not selected for this exam.`);
  if (question.chapter != null && typeof question.chapter !== 'string') fail(`${label} chapter/topic must be text.`);
  const chapter = String(question.chapter || '').trim();
  if (chapter.length > 100) fail(`${label} chapter/topic must be 100 characters or fewer.`);
  const questionType = question.questionType || 'single';
  if (!QUESTION_TYPES.has(questionType)) fail(`${label} has an unsupported question type.`);
  const explanation = String(question.explanation || '');

  if (questionType === 'numerical') {
    assertOnlyKeys(question, ['questionType', 'text', 'subject', 'chapter', 'correctAnswer', 'tolerance', 'numericalMarking', 'explanation'], label);
    const correct = parseDecimal(question.correctAnswer, `${label} correct answer`);
    const tolerance = parseDecimal(question.tolerance ?? '0', `${label} tolerance`);
    if (tolerance.coefficient < 0n) fail(`${label} tolerance cannot be negative.`);
    const marking = question.numericalMarking || {};
    assertPlainObject(marking, `${label} numerical marking`);
    assertOnlyKeys(marking, ['correct', 'incorrect', 'unattempted'], `${label} numerical marking`);
    const numericalMarking = {
      correct: finiteMark(marking.correct ?? 4, `${label} correct marks`, { min: Number.MIN_VALUE }),
      incorrect: finiteMark(marking.incorrect ?? 0, `${label} incorrect marks`, { min: -MAX_MARKS, max: 0 }),
      unattempted: finiteMark(marking.unattempted ?? 0, `${label} unattempted marks`, { min: 0, max: 0 })
    };
    return {
      publicQuestion: { questionId: `q${index + 1}`, questionType, text, subject, ...(chapter ? { chapter } : {}) },
      privateQuestion: { correctAnswer: correct.text, tolerance: tolerance.text, numericalMarking, explanation }
    };
  }

  assertOnlyKeys(question, ['questionType', 'text', 'subject', 'chapter', 'options', 'correctIndex', 'correctIndices', 'maxMarks', 'markingRules', 'explanation'], label);
  if (!Array.isArray(question.options) || question.options.length !== 4 || question.options.some((option) => typeof option !== 'string' || !option.trim())) {
    fail(`${label} must have four non-empty MCQ options.`);
  }
  const options = question.options.map((option) => option.trim());

  if (questionType === 'single') {
    if (!Number.isInteger(question.correctIndex) || question.correctIndex < 0 || question.correctIndex > 3) {
      fail(`${label} has an invalid correct option.`);
    }
    return {
      publicQuestion: { questionId: `q${index + 1}`, questionType, text, options, subject, ...(chapter ? { chapter } : {}) },
      privateQuestion: { correctIndex: question.correctIndex, explanation }
    };
  }

  const correctIndices = normalizeIndices(question.correctIndices, `${label} correct options`, { minLength: 2 });
  const maxMarks = finiteMark(question.maxMarks ?? 4, `${label} maximum marks`, { min: Number.MIN_VALUE, max: MAX_MARKS });
  const markingRules = normalizeMultipleMarkingRules(question.markingRules, maxMarks);
  return {
    publicQuestion: { questionId: `q${index + 1}`, questionType, text, options, subject, ...(chapter ? { chapter } : {}) },
    privateQuestion: { correctIndices, maxMarks, markingRules, explanation }
  };
}

function validateAndNormalizeQuestionSet(questions, totalQuestions, subjects) {
  if (!Array.isArray(subjects) || !subjects.length || subjects.some((subject) => typeof subject !== 'string' || !subject.trim())) {
    fail('Select at least one valid subject.');
  }
  if (!Array.isArray(questions) || !Number.isInteger(totalQuestions) || questions.length !== totalQuestions || totalQuestions < 1 || totalQuestions > 300) {
    fail('Add exactly the configured number of questions (maximum 300).');
  }
  const normalized = questions.map((question, index) => validateAndNormalizeQuestion(question, index, subjects));
  return {
    schemaVersion: 2,
    publicQuestions: normalized.map((item) => item.publicQuestion),
    privateQuestions: normalized.map((item) => item.privateQuestion)
  };
}

function validateTypedResponse(questionType, response) {
  if (questionType === 'single') {
    if (response !== null) fail('Single-correct MCQ responses must use the legacy answers array.');
    return null;
  }
  // A null typed response means the question has not been answered.
  if (response === null) return null;
  if (questionType === 'multiple') {
    assertPlainObject(response, 'Multiple-correct response');
    if (response.type !== 'multiple') fail('Multiple-correct response type does not match the question.');
    assertOnlyKeys(response, ['type', 'selectedIndices'], 'Multiple-correct response');
    return { type: 'multiple', selectedIndices: normalizeIndices(response.selectedIndices, 'Selected options') };
  }
  if (questionType === 'numerical') {
    assertPlainObject(response, 'Numerical response');
    if (response.type !== 'numerical') fail('Numerical response type does not match the question.');
    assertOnlyKeys(response, ['type', 'value'], 'Numerical response');
    if (typeof response.value !== 'string') fail('Numerical response value is invalid.');
    const value = response.value.trim();
    if (value !== '') parseDecimal(value, 'Student numerical response');
    return { type: 'numerical', value };
  }
  fail('Unsupported question type.');
}

function gradeSingleResponse(selectedIndex, answerKey, markingScheme) {
  if (!Number.isInteger(selectedIndex) || selectedIndex < -1 || selectedIndex > 3) fail('Single-correct response is invalid.');
  if (selectedIndex === -1) return { status: 'unattempted', marksAwarded: Number(markingScheme.unattempted || 0) };
  if (selectedIndex === Number(answerKey.correctIndex)) return { status: 'correct', marksAwarded: Number(markingScheme.correct) };
  return { status: 'incorrect', marksAwarded: Number(markingScheme.incorrect) };
}

function gradeMultipleResponse(selectedIndices, answerKey) {
  const normalized = normalizeIndices(selectedIndices, 'Selected options');
  const mask = selectionMask(normalized);
  const rule = answerKey.markingRules.rules.find((candidate) => selectionMask(candidate.selectedIndices) === mask);
  if (!rule) fail('No marking rule exists for this multiple-correct response.');
  let marksAwarded = Number(rule.marks);
  if (!answerKey.markingRules.allowNegativeScore) marksAwarded = Math.max(0, marksAwarded);
  const correctSet = new Set(answerKey.correctIndices);
  const hasIncorrect = normalized.some((index) => !correctSet.has(index));
  const allCorrect = normalized.length === correctSet.size && normalized.every((index) => correctSet.has(index));
  const status = normalized.length === 0 ? 'unattempted' : allCorrect ? 'correct' : hasIncorrect ? 'incorrect' : 'partial';
  return { status, marksAwarded, selectedIndices: normalized };
}

function gradeNumericalResponse(value, answerKey) {
  if (typeof value !== 'string') fail('Numerical response must be text.');
  const response = value.trim();
  const marking = answerKey.numericalMarking;
  if (!response) return { status: 'unattempted', marksAwarded: Number(marking.unattempted || 0) };
  const correct = decimalWithinTolerance(response, answerKey.correctAnswer, answerKey.tolerance);
  return correct
    ? { status: 'correct', marksAwarded: Number(marking.correct) }
    : { status: 'incorrect', marksAwarded: Number(marking.incorrect) };
}

/**
 * Validate a typed response array aligned to the display-order public questions.
 * Single-correct questions must use the legacy answers[] array and therefore
 * carry null in responses[]. Missing arrays are normalized to unanswered.
 */
function normalizeTypedResponses(questions, candidate, fallback) {
  if (!Array.isArray(questions) || questions.length > 300) fail('Session question list is invalid.');
  const source = candidate === undefined ? fallback : candidate;
  if (source === undefined) return questions.map(() => null);
  if (!Array.isArray(source) || source.length !== questions.length) {
    fail('Typed response count does not match the configured questions.');
  }
  return questions.map((question, index) => {
    const type = question.questionType || 'single';
    return validateTypedResponse(type, source[index]);
  });
}

function validateLegacyAnswersForQuestions(questions, answers) {
  if (!Array.isArray(questions) || !Array.isArray(answers) || questions.length !== answers.length) {
    fail('Legacy answer array does not match the configured questions.');
  }
  questions.forEach((question, index) => {
    const type = question.questionType || 'single';
    const answer = answers[index];
    if (!Number.isInteger(answer) || answer < -1 || answer > 3) {
      fail(`Legacy answer ${index + 1} is invalid.`);
    }
    if (type !== 'single' && answer !== -1) {
      fail(`Question ${index + 1} must use its typed response field, not the legacy answer field.`);
    }
  });
  return answers;
}

function gradeQuestionResponse(question, answerKey, legacyAnswer, typedResponse, markingScheme) {
  const type = question.questionType || 'single';
  if (type === 'single') return gradeSingleResponse(legacyAnswer, answerKey, markingScheme);
  if (type === 'multiple') {
    return gradeMultipleResponse(typedResponse?.selectedIndices || [], answerKey);
  }
  if (type === 'numerical') {
    return gradeNumericalResponse(typedResponse?.value ?? '', answerKey);
  }
  fail('Unsupported question type in the published examination.');
}

module.exports = {
  QuestionValidationError,
  decimalWithinTolerance,
  validateAndNormalizeQuestion,
  validateAndNormalizeQuestionSet,
  validateTypedResponse,
  gradeSingleResponse,
  gradeMultipleResponse,
  gradeNumericalResponse,
  normalizeTypedResponses,
  validateLegacyAnswersForQuestions,
  gradeQuestionResponse
};
