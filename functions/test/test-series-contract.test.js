[object Object]

test('Firestore rules block direct student reads of commercial-only exam documents', () => {
  const rules = read('firestore.rules');
  const examRules = rules.slice(rules.indexOf('match /exams/{examId}'), rules.indexOf('match /examAnswerKeys/{examId}'));
  assert.match(examRules, /resource\.data\.accessType == "pmc"/);
  assert.match(examRules, /resource\.data\.accessType == "both"/);
  assert.match(examRules, /!\('accessType' in resource\.data\)/);
});
