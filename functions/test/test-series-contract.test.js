'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Commercial Test Series mappings accept only commercial or both-audience exams', () => {
  const source = read('functions/index.js');
  assert.match(source, /exports\.adminSaveTestSeries\s*=\s*onCall/);
  assert.match(source, /audience !== 'commercial' && audience !== 'both'/);
  assert.match(source, /does not include the selected subject/);
});

test('Existing exams default to PMC-only and PMC access excludes commercial-only exams', () => {
  const source = read('functions/index.js');
  assert.match(source, /includes\(d\.accessType\) \? d\.accessType : 'pmc'/);
  assert.match(source, /audience !== 'commercial' && isPmcExamIdentity/);
  assert.match(source, /audience === 'pmc' \|\| audience === 'both'/);
});

test('Public catalogue returns metadata only for published commercial-audience exams', () => {
  const source = read('functions/index.js');
  assert.match(source, /exports\.getPublicTestSeries\s*=\s*onCall/);
  const publicCallable = source.slice(source.indexOf('exports.getPublicTestSeries'), source.indexOf('exports.getMyTestSeries'));
  assert.match(publicCallable, /isCommercialExamEligible\(exam\)/);
  assert.doesNotMatch(publicCallable, /examAnswerKeys|correctIndex|correctIndices/);
});

test('Existing PMC portal keeps its three learning routes and no Test Series card', () => {
  const portal = read('src/public/student-portal.html');
  assert.doesNotMatch(portal, /my-test-series\.html|My Test Series/);
  assert.match(portal, /student-resources\.html/);
  assert.match(portal, /practice-dashboard\.html/);
  assert.match(portal, /secure-exam\.html/);
});

test('Admin Test Series Manager filters to commercial or both-audience exams', () => {
  const admin = read('src/public/test-series-admin.html');
  assert.match(admin, /e\.accessType===\"commercial\"\|\|e\.accessType===\"both\"/);
  assert.match(admin, /Commercial or Both-audience exams/);
  assert.match(admin, /adminSaveTestSeries/);
});

test('Admin CBT creator supports exam audience and commercial duplication', () => {
  const admin = read('src/public/secure-exam-admin.html');
  assert.match(admin, /id=\"examAccessType\"/);
  assert.match(admin, /accessType: \$\(\"examAccessType\"\)\.value/);
  assert.match(admin, /Duplicate for Commercial Test Series/);
  assert.match(admin, /copyMode \? \"commercial\"/);
});

test('Test Series Manager offers only published, open exams and backend enforces the same rule', () => {
  const admin = read('src/public/test-series-admin.html');
  const source = read('functions/index.js');
  assert.match(admin, /e\.status===\"published\"/);
  assert.match(admin, /e\.manuallyClosed!==true/);
  const saveCallable = source.slice(source.indexOf('exports.adminSaveTestSeries'), source.indexOf('exports.getPublicTestSeries'));
  assert.match(saveCallable, /exam\.status !== 'published'/);
  assert.match(saveCallable, /exam\.manuallyClosed === true/);
});

test('Audience restrictions are applied to both V1 and V2 saves and locked after attempts', () => {
  const source = read('functions/index.js');
  const saveCallable = source.slice(source.indexOf('exports.adminSaveExam'), source.indexOf('exports.adminGetExam'));
  assert.equal((saveCallable.match(/accessType,/g) || []).length, 2);
  assert.ok(saveCallable.includes('existing.accessType') && saveCallable.includes('=== publicData.accessType'));
  assert.match(source, /audience !== 'commercial' && isPmcExamIdentity/);
});

test('Hybrid mapping rejects duplicate typed references and mismatched subjects', () => {
  const source = read('functions/index.js');
  const mappingCode = source.slice(source.indexOf('function normalizeTestSeriesTests'), source.indexOf('exports.getPublicTestSeries'));
  const helper = read('functions/commercial-test-series.js');
  assert.match(mappingCode, /normalizeTestSeriesItems\(input, HttpsError\)/);
  assert.match(helper, /seen\.has\(key\)/);
  assert.match(mappingCode, /exam\.subjects\.includes\(subject\)/);
  assert.match(helper, /between 1 and 200 test items/);
  assert.match(helper, /item\?\.type == null.*'cbt'/);
});

test('PMC student Test Series exposure is limited to Both-audience exams and assigned students', () => {
  const source = read('functions/index.js');
  const callable = source.slice(source.indexOf('exports.getMyTestSeries'), source.length);
  assert.match(callable, /audience === 'both'/);
  assert.match(callable, /exam\.assignedStudentUids\.includes\(uid\)/);
  assert.match(callable, /requireApprovedStudent\(uid\)/);
});

test('Firestore rules block direct student reads of commercial-only exam documents', () => {
  const rules = read('firestore.rules');
  const examRules = rules.slice(rules.indexOf('match /exams/{examId}'), rules.indexOf('match /examAnswerKeys/{examId}'));
  assert.match(examRules, /resource\.data\.accessType == \"pmc\"/);
  assert.match(examRules, /resource\.data\.accessType == \"both\"/);
  assert.match(examRules, /!\('accessType' in resource\.data\)/);
});

test('Public catalogue excludes manually closed exams even when their status remains published', () => {
  const source = read('functions/index.js');
  const callable = source.slice(source.indexOf('exports.getPublicTestSeries'), source.indexOf('exports.getMyTestSeries'));
  assert.match(source, /isCommercialExamEligible\(exam\)/);
  const { isCommercialExamEligible } = require('../commercial-series-eligibility');
  assert.equal(isCommercialExamEligible({ status: 'published', accessType: 'commercial', manuallyClosed: true }), false);
});

test('Performance breakdowns are recalculated after individual and answer-key regrading', () => {
  const source = read('functions/index.js');
  const individual = source.slice(source.indexOf('exports.adminRegradeExamAttempt'), source.indexOf('exports.adminGetExamAttemptAudit'));
  const answerKey = source.slice(source.indexOf('function calculateSubmittedAttemptResult'), source.indexOf('async function prepareAnswerKeyCorrectionPlan'));
  assert.match(individual, /chapterBreakdown/);
  assert.match(individual, /questionTypeBreakdown/);
  assert.match(answerKey, /chapterBreakdown/);
  assert.match(answerKey, /questionTypeBreakdown/);
  assert.match(answerKey, /\.\.\.\(chapter \? \{ chapter \} : \{\}\)/);
});
test('WhatsApp enquiry links use a single encoded message and block rapid duplicate launches', () => {
  const page = read('src/public/test-series.html');
  assert.match(page, /encodeURIComponent\("Hello PMC, I would like to enquire about: "\+item\.title\+"\."\)/);
  assert.match(page, /lastWhatsAppLaunchAt/);
  assert.match(page, /now - lastWhatsAppLaunchAt < 1500/);
  assert.match(page, /event\.preventDefault\(\)/);
});


test('Commercial student profiles are separate from PMC enrolment and require verified auth', () => {
  const source = read('functions/index.js');
  const registration = source.slice(source.indexOf('exports.completeCommercialStudentRegistration'), source.indexOf('exports.getCommercialStudentProfile'));
  const profile = source.slice(source.indexOf('exports.getCommercialStudentProfile'));
  assert.match(registration, /requireVerifiedCommercialIdentity\(request, HttpsError, requireAuth\)/);
  assert.match(registration, /commercialStudents\//);
  assert.match(registration, /accountStatus === 'suspended'/);
  assert.doesNotMatch(registration, /students\//);
  assert.match(profile, /commercialStudents\//);
  assert.match(profile, /accountStatus !== 'active'/);
});

test('Commercial student profile Firestore access is owner-read-only and server-write-only', () => {
  const rules = read('firestore.rules');
  const block = rules.slice(rules.indexOf('match /commercialStudents/'), rules.indexOf('match /resources/'));
  assert.match(block, /request\.auth\.uid == studentId/);
  assert.match(block, /allow create, update, delete: if false/);
});


test('Commercial identity guard requires verified email and matches the stored profile email', () => {
  const { requireVerifiedCommercialIdentity } = require('../commercial-identity');
  class TestHttpsError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  const requireAuth = request => {
    if (!request.auth) throw new TestHttpsError('unauthenticated', 'Sign in first.');
    return request.auth.uid;
  };
  const verified = { auth: { uid: 'student-a', token: { email: 'Student@Example.com', email_verified: true } } };
  assert.deepEqual(
    requireVerifiedCommercialIdentity(verified, TestHttpsError, requireAuth),
    { uid: 'student-a', email: 'student@example.com' }
  );
  assert.throws(
    () => requireVerifiedCommercialIdentity({ auth: { uid: 'student-a', token: { email: 'student@example.com', email_verified: false } } }, TestHttpsError, requireAuth),
    error => error.code === 'failed-precondition'
  );
  assert.throws(
    () => requireVerifiedCommercialIdentity({ auth: { uid: 'student-a', token: { email: '', email_verified: true } } }, TestHttpsError, requireAuth),
    error => error.code === 'failed-precondition'
  );
  assert.throws(
    () => requireVerifiedCommercialIdentity(verified, TestHttpsError, requireAuth, 'other@example.com'),
    error => error.code === 'failed-precondition'
  );
  assert.throws(
    () => requireVerifiedCommercialIdentity({ auth: null }, TestHttpsError, requireAuth),
    error => error.code === 'unauthenticated'
  );
});

test('Commercial profile retrieval applies verified identity and stored-email matching before returning profile data', () => {
  const source = read('functions/index.js');
  const callable = source.slice(source.indexOf('exports.getCommercialStudentProfile'), source.length);
  assert.match(callable, /const \{ uid, email \} = requireVerifiedCommercialIdentity\(request, HttpsError, requireAuth\)/);
  assert.match(callable, /requireVerifiedCommercialIdentity\(request, HttpsError, requireAuth, profile\.email\)/);
  assert.match(callable, /accountStatus !== 'active'/);
});
