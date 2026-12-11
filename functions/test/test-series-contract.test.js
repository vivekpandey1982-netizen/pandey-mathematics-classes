[object Object]

test('Firestore rules block direct student reads of commercial-only exam documents', () => {
  const rules = read('firestore.rules');
  const examRules = rules.slice(rules.indexOf('match /exams/{examId}'), rules.indexOf('match /examAnswerKeys/{examId}'));
  assert.match(examRules, /resource\.data\.accessType == "pmc"/);
  assert.match(examRules, /resource\.data\.accessType == "both"/);
  assert.match(examRules, /!\('accessType' in resource\.data\)/);
});


test('Public catalogue excludes manually closed exams even when their status remains published', () => {
  const source = read('functions/index.js');
  const callable = source.slice(source.indexOf('exports.getPublicTestSeries'), source.indexOf('exports.getMyTestSeries'));
  assert.match(callable, /exam\.manuallyClosed === true/);
});

test('Performance breakdowns are recalculated after individual and answer-key regrading', () => {
  const source = read('functions/index.js');
  const individual = source.slice(source.indexOf('exports.adminRegradeExamAttempt'), source.indexOf('exports.adminGetExamAttemptAudit'));
  const answerKey = source.slice(source.indexOf('function calculateSubmittedAttemptResult'), source.indexOf('async function prepareAnswerKeyCorrectionPlan'));
  assert.match(individual, /chapterBreakdown/);
  assert.match(individual, /questionTypeBreakdown/);
  assert.match(individual, /chapterBreakdown,/);
  assert.match(individual, /questionTypeBreakdown,/);
  assert.match(answerKey, /chapterBreakdown/);
  assert.match(answerKey, /questionTypeBreakdown/);
  assert.match(answerKey, /\.\.\.\(chapter \? \{ chapter \} : \{\}\)/);
});
