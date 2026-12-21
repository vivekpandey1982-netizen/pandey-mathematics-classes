'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');

test('Payment entitlement IDs are deterministic and scoped to student plus series', () => {
  assert.match(source, /function commercialEntitlementId\(uid, seriesId\)/);
  assert.match(source, /createHash\('sha256'\)\.update\(String\(uid\) \+ ':' \+ String\(seriesId\)\)/);
  assert.match(source, /commercialEntitlements\/' \+ commercialEntitlementId\(uid, seriesId\)/);
});

test('Trusted checkout verification and captured webhook share transactional entitlement creation', () => {
  const verify = source.slice(source.indexOf('exports.verifyRazorpayPayment'), source.indexOf('exports.razorpayWebhook'));
  const webhook = source.slice(source.indexOf('exports.razorpayWebhook'));
  assert.match(verify, /db\.runTransaction/);
  assert.match(verify, /preparePaymentEntitlement/);
  assert.match(webhook, /verifyWebhookSignature/);
  assert.match(webhook, /paymentEntity\.status === 'captured'/);
  assert.match(webhook, /preparePaymentEntitlement/);
  assert.match(source, /existing\.paymentId === paymentId/);
});

test('Checkout is blocked when the student already owns the series', () => {
  const create = source.slice(source.indexOf('exports.createRazorpayOrder'), source.indexOf('exports.verifyRazorpayPayment'));
  assert.match(create, /existingEntitlement\.exists && existingEntitlement\.data\(\)\.status === 'active'/);
  assert.match(create, /already have lifetime access/);
});

test('Commercial student listing returns only active entitlements for the authenticated owner', () => {
  const callable = source.slice(source.indexOf('exports.getMyCommercialTestSeries'), source.indexOf('exports.adminListCommercialEntitlements'));
  assert.match(callable, /requireVerifiedCommercialIdentity/);
  assert.match(callable, /commercialStudents\//);
  assert.match(callable, /where\('uid', '==', uid\)/);
  assert.match(callable, /where\('status', '==', 'active'\)/);
});

test('Commercial attempt history is owner-scoped and returns summaries without answer-key data', () => {
  const history = source.slice(source.indexOf('exports.getMyCommercialExamHistory'), source.indexOf('// Admin-only, audited re-evaluation'));
  assert.match(history, /requireVerifiedCommercialIdentity/);
  assert.match(history, /commercialStudents\//);
  assert.match(history, /accountStatus !== 'active'/);
  assert.match(history, /where\('studentUid', '==', uid\)/);
  assert.match(history, /candidateType !== 'commercial'/);
  assert.match(history, /examSessions\//);
  assert.doesNotMatch(history, /questionSnapshot|correctAnswer|correctIndices|explanation/);
  assert.match(source, /candidateType: session\.candidateType \|\| 'pmc'/);
  const dashboard = fs.readFileSync(path.join(root, 'src/public/commercial-dashboard.html'), 'utf8');
  assert.match(dashboard, /getMyCommercialExamHistory/);
  assert.match(dashboard, /id="myAttempts"/);
  assert.match(dashboard, /attempt\.score/);
});

test('Admin entitlement management is admin-only and records reason and actor', () => {
  for (const name of ['adminListCommercialEntitlements','adminGrantCommercialEntitlement','adminRevokeCommercialEntitlement','adminRestoreCommercialEntitlement']) {
    const start = source.indexOf('exports.' + name);
    assert.notEqual(start, -1, name + ' callable exists');
    const next = source.indexOf('\nexports.', start + 1);
    const block = source.slice(start, next === -1 ? source.length : next);
    assert.match(block, /requireAdmin\(request\)/, name + ' requires admin');
  }
  assert.match(source, /normalizeEntitlementReason/);
  assert.match(source, /actorUid: adminUid/);
  assert.match(source, /action: 'admin_revoke'/);
  assert.match(source, /action: 'admin_restore'/);
});

test('Entitlement revocation and restoration never mutate commercial payment records', () => {
  const revoke = source.slice(source.indexOf('exports.adminRevokeCommercialEntitlement'), source.indexOf('exports.adminRestoreCommercialEntitlement'));
  const restore = source.slice(source.indexOf('exports.adminRestoreCommercialEntitlement'), source.indexOf('function razorpayCredentials'));
  assert.doesNotMatch(revoke + restore, /commercialPayments|paymentRef\.update/);
  assert.match(revoke, /status: 'revoked'/);
  assert.match(restore, /status: 'active'/);
});

test('Entitlement and audit collections remain inaccessible to client SDKs', () => {
  assert.match(rules, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.doesNotMatch(rules, /match \/commercialEntitlements\//);
  assert.doesNotMatch(rules, /match \/commercialEntitlementAuditLogs\//);
});

test('PMC student portal keeps its existing learning routes and offers a separate commercial switch only to dual-profile users', () => {
  const portal = fs.readFileSync(path.join(root, 'src/public/student-portal.html'), 'utf8');
  assert.doesNotMatch(portal, /My Test Series/);
  assert.match(portal, /secure-exam\.html/);
  assert.match(portal, /id="commercialSwitch" hidden/);
  assert.match(portal, /getCommercialStudentProfile/);
  assert.match(portal, /location\.replace\('commercial-dashboard\.html'\)/);
});


test('Commercial exam sessions require verified identity and an active purchased entitlement', () => {
  assert.match(source, /function isCommercialExamIdentity\(request, uid, profile\)/);
  assert.match(source, /async function hasCommercialExamEntitlementInTransaction\(tx, uid, examId\)/);
  assert.match(source, /where\('uid', '==', uid\)\.where\('status', '==', 'active'\)/);
  assert.match(source, /entitlement\.testsSnapshot\.some/);
  assert.match(source, /candidateType = 'commercial'/);
});

test('Commercial access is selected for commercial-only exams even when a PMC profile exists', () => {
  const start = source.slice(source.indexOf('exports.startExam'), source.indexOf('exports.saveExamProgress'));
  assert.match(start, /audience === 'commercial'/);
  assert.match(start, /audience !== 'commercial' && isPmcExamIdentity/);
  assert.match(start, /const commercialEligible = isCommercialExamIdentity/);
  assert.match(start, /const commercialEntitled = commercialEligible/);
  assert.match(start, /else if \(commercialEntitled\)/);
});

test('Active sessions authorize against their stored candidate type, not current profile precedence', () => {
  assert.match(source, /async function assertSessionIdentity\(request, uid, session, tx\)/);
  const resume = source.slice(source.indexOf('exports.getActiveExamSession'), source.indexOf('// Student-facing exam discovery'));
  const start = source.slice(source.indexOf('exports.startExam'), source.indexOf('exports.saveExamProgress'));
  const save = source.slice(source.indexOf('exports.saveExamProgress'), source.indexOf('exports.submitExam'));
  const submit = source.slice(source.indexOf('exports.submitExam'), source.indexOf('// Admin-only, audited re-evaluation'));
  for (const block of [resume, start, save, submit]) assert.match(block, /assertSessionIdentity/);
  assert.match(source, /session\.candidateType \|\| 'pmc'/);
  assert.match(source, /if \(type === 'commercial'\)/);
  assert.match(source, /if \(type === 'pmc'\)/);
});

test('Commercial session continuity does not depend on PMC profile or entitlement after start', () => {
  const helper = source.slice(source.indexOf('async function assertSessionIdentity'), source.indexOf('async function hasCommercialExamEntitlementInTransaction'));
  assert.match(helper, /commercialStudents\//);
  assert.doesNotMatch(helper, /commercialEntitlements|hasCommercialExamEntitlementInTransaction/);
  assert.match(helper, /isCommercialExamIdentity\(request, uid, snap\.data\(\)\)/);
});

test('Commercial exam access reuses the existing CBT player and keeps server-owned answer keys private', () => {
  const dashboard = fs.readFileSync(path.join(root, 'src/public/commercial-dashboard.html'), 'utf8');
  const player = fs.readFileSync(path.join(root, 'src/public/js/exam-player.js'), 'utf8');
  assert.match(dashboard, /httpsCallable\(functions, "startExam"\)/);
  assert.match(dashboard, /location\.assign\("exam-player\.html"\)/);
  assert.match(player, /getActiveExamSession\(\)/);
  assert.doesNotMatch(player, /getDoc\(doc\(db,\s*"exams"/);
  assert.match(source, /examAnswerKeys\//);
});


test('Commercial exam access is based on an active purchased series, not the buyer class', () => {
  const auth = source.slice(source.indexOf('async function hasCommercialExamEntitlementInTransaction'), source.indexOf('\nfunction asDate'));
  assert.doesNotMatch(auth, /profile\.class|exam\.targetClass/);
  assert.match(auth, /entitlement\.testsSnapshot/);
  assert.match(auth, /snapshot\.data\(\)\.tests/);
  assert.match(source, /academic level or leave it blank/i);
});

test('Paid payment snapshot repairs incomplete legacy entitlement mappings without trusting another purchase', () => {
  assert.match(source, /async function getVerifiedEntitlementMappings\(uid, entitlement, fallbackMappings\)/);
  assert.match(source, /payment\.status === 'paid'/);
  assert.match(source, /payment\.uid === uid && payment\.seriesId === seriesId/);
  assert.match(source, /payment\.razorpayPaymentId === paymentId/);
  assert.match(source, /const testsSnapshot = currentTestsSnapshot/);
  assert.match(source, /const snapshotChanged = JSON\.stringify\(prepared\.existing\?\.testsSnapshot \|\| \[\]\)/);
  assert.match(source, /action: prepared\.samePayment \? 'payment_snapshot_repaired' : 'payment_grant'/);
  const dashboard = source.slice(source.indexOf('exports.getMyCommercialTestSeries'), source.indexOf('exports.adminListCommercialEntitlements'));
  assert.match(dashboard, /await getVerifiedEntitlementMappings/);
  assert.match(source, /await getVerifiedEntitlementMappings/);
  assert.match(source, /hasCommercialExamEntitlementInTransaction/);
  assert.match(source, /const testsSnapshot = Array\.isArray\(previous\?\.testsSnapshot\)/);
});

test('Razorpay order captures the exact advertised series mapping before payment confirmation', () => {
  const create = source.slice(source.indexOf('exports.createRazorpayOrder'), source.indexOf('exports.verifyRazorpayPayment'));
  assert.match(create, /testsSnapshot: purchaseSnapshot\.map/);
  assert.match(source, /Array\.isArray\(paymentRecord\.testsSnapshot\)/);
  assert.match(source, /!seriesSnap\.exists && !Array\.isArray\(paymentRecord\.testsSnapshot\)/);
});
test('Exam answer-release policies are validated, stored and enforced server-side', () => {
  assert.match(source, /normalizeAnswerReleasePolicy/);
  assert.match(source, /after_scheduled_end/);
  assert.match(source, /admin_manual/);
  assert.match(source, /function studentFacingAttempt/);
  assert.match(source, /exports\.adminReleaseExamAnswers/);
  assert.match(source, /exports\.getMyExamAttemptResult/);
  assert.match(source, /answersReleased: true/);
  assert.match(source, /answerReleaseAt: exam\.scheduledEnd/);
});



test('Commercial attempt cards link to the existing authenticated attempt-review route', () => {
  const dashboard = fs.readFileSync(path.join(root, 'src/public/commercial-dashboard.html'), 'utf8');
  const player = fs.readFileSync(path.join(root, 'src/public/js/exam-player.js'), 'utf8');
  assert.match(dashboard, /View Result & Review Paper/);
  assert.match(dashboard, /exam-player\.html\?reviewAttemptId=/);
  assert.match(dashboard, /encodeURIComponent\(attempt\.attemptId\)/);
  assert.match(player, /getMyExamAttemptResult\(\{ attemptId: reviewAttemptId \}\)/);
  assert.match(player, /historicalReview\s*\?\s*"Examination Review"\s*:\s*"Examination submitted"/);
  assert.match(player, /Return to Commercial Dashboard/);
  assert.match(player, /getActiveExamSession\(\)/);
});


test('Available PMC discovery excludes exhausted exams while preserving authoritative attempt accounting', () => {
  const available = source.slice(source.indexOf('exports.getAvailableSecureExams'), source.indexOf('exports.startExam'));
  assert.match(available, /where\('studentUid', '==', uid\)/);
  assert.match(available, /submittedByExam/);
  assert.match(available, /startedByExam/);
  assert.match(available, /effectiveAttemptUsage\(startedByExam\.get\(doc\.id\), submittedByExam\.get\(doc\.id\)\)/);
  assert.match(available, /attemptsUsed, attemptsAllowed/);
  assert.match(available, /filter\(exam => !isAttemptLimitExhausted\(exam\.attemptsUsed, exam\.attemptsAllowed\)\)/);
  const start = source.slice(source.indexOf('exports.startExam'), source.indexOf('exports.saveExamProgress'));
  assert.match(start, /where\('studentUid', '==', uid\)/);
  assert.match(start, /legacySubmittedAttempts/);
  assert.match(start, /effectiveAttemptUsage\(participation\.attemptCount, legacySubmittedAttempts\)/);
  assert.match(start, /examId \+ '_' \+ uid \+ '_pmc'/);
  assert.match(start, /examId \+ '_' \+ uid \+ '_commercial'/);
  assert.match(start, /candidateType, attemptCount/);
  assert.match(source, /examParticipation\/\$\{session\.examId\}_\$\{uid\}_\$\{session\.candidateType \|\| 'pmc'\}/);
  // A completed purchased exam remains in the owned series; only the PMC available list is filtered.
  const commercial = source.slice(source.indexOf('exports.getMyCommercialTestSeries'), source.indexOf('exports.adminListCommercialEntitlements'));
  assert.match(commercial, /tests: tests\.filter\(Boolean\)/);
});

test('PMC exam portal uses backend attempt usage rather than result-history availability', () => {
  const portal = fs.readFileSync(path.join(root, 'src/public/secure-exam.html'), 'utf8');
  assert.match(portal, /function studentExamAvailability\(exam, nowMillis\)/);
  assert.match(portal, /Number\(exam\.attemptsUsed\)/);
  assert.match(portal, /studentExamAvailability\(exam, Date\.now\(\)\)/);
});

test('PMC exam history callable returns owner-scoped summaries without answer-key fields', () => {
  const history = source.slice(source.indexOf('exports.getMyPmcExamHistory'), source.indexOf('// Commercial-owned attempt history'));
  assert.match(history, /requireApprovedStudent\(uid\)/);
  assert.match(history, /where\('studentUid', '==', uid\)/);
  assert.match(history, /candidateType \|\| 'pmc'/);
  assert.match(history, /\(candidateType \|\| 'pmc'\) !== 'pmc'/);
  assert.match(history, /answersReleased/);
  assert.doesNotMatch(history, /questionSnapshot|correctAnswer|correctIndices|explanation/);
  const portal = fs.readFileSync(path.join(root, 'src/public/secure-exam.html'), 'utf8');
  assert.match(portal, /getMyPmcExamHistory/);
  assert.match(portal, /getMyExamAttemptResult\(\{ attemptId: attempt\.attemptId \}\)/);
  assert.doesNotMatch(portal, /getDocs\(query\(collection\(db, "examAttempts"/);
});

test('Student clients cannot read raw secure exam attempts directly', () => {
  const block = rules.slice(rules.indexOf('match /examAttempts/{attemptId}'));
  assert.match(block, /allow read: if isAdmin\(\)/);
  assert.doesNotMatch(block.split('match /examParticipation/')[0], /isApprovedStudent\(\).*resource\.data\.studentUid/);
});


test('Commercial attempt history returns the same saved performance breakdown and answer-release status as PMC history', async () => {
  const history = source.slice(source.indexOf('exports.getMyCommercialExamHistory'), source.indexOf('// Admin-only, audited re-evaluation'));
  for (const field of ['subjectBreakdown', 'chapterBreakdown', 'questionTypeBreakdown', 'averageSecondsPerQuestion', 'answersReleased', 'answerReleasePolicy']) {
    assert.match(history, new RegExp(field), field + ' is included in the commercial summary');
  }
  assert.match(history, /isAttemptAnswerReviewReleased\(attempt, exam, Timestamp\.now\(\)\)/);
  assert.doesNotMatch(history, /questionSnapshot|correctAnswer|correctIndices|explanation/);
});


test('Razorpay checkout reservation reuses one unique receipt for concurrent and interrupted requests', () => {
  const create = source.slice(source.indexOf('exports.createRazorpayOrder'), source.indexOf('exports.verifyRazorpayPayment'));
  assert.ok(source.includes('function commercialCheckoutLockId(uid, seriesId)'));
  for (const fragment of [
    'commercialCheckoutLocks/',
    'db.runTransaction',
    "receipt: 'pmc_' + proposedPaymentId",
    'orders?receipt=',
    'order.receipt !== reservation.receipt',
    'Another concurrent invocation may have created this unique receipt',
    "saved.status === 'paid'",
    'Number(lock.amountPaise) !== amountPaise'
  ]) assert.ok(create.includes(fragment), 'checkout code includes ' + fragment);
});

test('Razorpay capture processing cannot replace a different already-recorded payment', () => {
  const verify = source.slice(source.indexOf('exports.verifyRazorpayPayment'), source.indexOf('exports.razorpayWebhook'));
  const webhook = source.slice(source.indexOf('exports.razorpayWebhook'));
  for (const fragment of [
    'record.razorpayPaymentId && record.razorpayPaymentId !== paymentGatewayId',
    'latest.data().razorpayPaymentId !== paymentGatewayId'
  ]) assert.ok(verify.includes(fragment), 'verification code includes ' + fragment);
  for (const fragment of [
    'sameRecordedCapture',
    "paymentRecord?.status === 'created' || sameRecordedCapture",
    'lastFailureCode'
  ]) assert.ok(webhook.includes(fragment), 'webhook code includes ' + fragment);
  assert.ok(!webhook.includes("status: 'failed'"), 'failed attempts remain retryable');
});
