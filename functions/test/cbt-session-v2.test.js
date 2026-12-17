'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

class MockHttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
class MockTimestamp {
  constructor(ms) { this.ms = ms; }
  toMillis() { return this.ms; }
  toDate() { return new Date(this.ms); }
  static now() { return new MockTimestamp(Date.now()); }
  static fromMillis(ms) { return new MockTimestamp(ms); }
  static fromDate(date) { return new MockTimestamp(date.getTime()); }
}

const store = new Map();
let nextId = 1;
const serverTimestamp = Object.freeze({ __mockServerTimestamp: true });
const deleteField = Object.freeze({ __mockDeleteField: true });
const clone = (value) => value === undefined ? undefined : structuredClone(value);

class MockDocRef {
  constructor(path) { this.path = path; this.id = path.split('/').pop(); }
  async get() {
    const value = store.get(this.path);
    return { exists: value !== undefined, id: this.id, data: () => value };
  }
}
class MockQuery {
  constructor(collection, filters = []) { Object.assign(this, { collection, filters }); }
  where(field, _operator, value) {
    return new MockQuery(this.collection, [...this.filters, { field, value }]);
  }
  async get() {
    const docs = [];
    for (const [path, data] of store.entries()) {
      const matches = this.filters.every(filter => data?.[filter.field] === filter.value);
      if (path.startsWith(`${this.collection}/`) && matches) {
        const ref = new MockDocRef(path);
        docs.push({ id: ref.id, ref, exists: true, data: () => data });
      }
    }
    return { docs, empty: docs.length === 0, size: docs.length };
  }
}
const mockDb = {
  doc(path) { return new MockDocRef(path); },
  collection(name) {
    return {
      doc(id) { return new MockDocRef(`${name}/${id || `phase3-${nextId++}`}`); },
      where(field, _operator, value) { return new MockQuery(name, [{ field, value }]); }
    };
  },
  async runTransaction(callback) {
    const writes = [];
    const tx = {
      async get(ref) { return ref instanceof MockQuery ? ref.get() : ref.get(); },
      create(ref, value) { writes.push({ type: 'create', ref, value: clone(value) }); },
      update(ref, value) { writes.push({ type: 'update', ref, value: clone(value) }); },
      set(ref, value, options = {}) { writes.push({ type: 'set', ref, value: clone(value), options }); }
    };
    const result = await callback(tx);
    for (const write of writes) {
      const previous = store.get(write.ref.path);
      if (write.type === 'create' && previous !== undefined) throw new Error(`Document already exists: ${write.ref.path}`);
      if (write.type === 'update' && previous === undefined) throw new Error(`Document missing: ${write.ref.path}`);
      if (write.type === 'set' && write.options.merge) store.set(write.ref.path, { ...(previous || {}), ...write.value });
      else if (write.type === 'update') {
        const next = { ...(previous || {}) };
        for (const [key, value] of Object.entries(write.value)) {
          if (value && value.__mockDeleteField === true) delete next[key];
          else next[key] = value;
        }
        store.set(write.ref.path, next);
      } else store.set(write.ref.path, write.value);
    }
    return result;
  }
};

const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'firebase-functions/v2/https') return { onCall: (_options, handler) => handler, onRequest: (_options, handler) => handler, HttpsError: MockHttpsError };
  if (request === 'firebase-admin/app') return { initializeApp() {} };
  if (request === 'firebase-admin/firestore') {
    return { getFirestore: () => mockDb, Timestamp: MockTimestamp, FieldValue: { serverTimestamp: () => serverTimestamp, delete: () => deleteField } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const functions = require('../index');
Module._load = originalLoad;

const studentUid = 'student-phase3';
const student = { uid: studentUid, name: 'Test Student', class: '10', status: 'approved' };
const admin = { uid: '6Z7MBdLK3HT4HDlXGiCXmQFron42' };
const rules = Array.from({ length: 16 }, (_, mask) => ({
  selectedIndices: [0, 1, 2, 3].filter(index => mask & (1 << index)),
  marks: mask === 5 ? 4 : mask === 1 || mask === 4 ? 2 : mask === 0 ? 0 : -1
}));

function seedMixedSession({ expired = false, responses } = {}) {
  store.clear();
  store.set(`students/${studentUid}`, student);
  store.set('exams/exam-phase3', {
    schemaVersion: 2, title: 'Phase 3 Mixed Test', targetClass: '10', durationMinutes: 30,
    markingScheme: { correct: 4, incorrect: -1, unattempted: 0 },
    questions: [
      { questionType: 'single', text: '2 + 2?', options: ['1', '2', '3', '4'], subject: 'Maths', chapter: 'Algebra' },
      { questionType: 'multiple', text: 'Select primes', options: ['2', '4', '5', '9'], subject: 'Maths', chapter: 'Number Theory' },
      { questionType: 'numerical', text: '5/2?', subject: 'Maths' }
    ]
  });
  store.set('examAnswerKeys/exam-phase3', { questions: [
    { correctIndex: 3, explanation: 'Four.' },
    { correctIndices: [0, 2], maxMarks: 4, markingRules: { allowNegativeScore: true, rules } },
    { correctAnswer: '2.50', tolerance: '0.01', numericalMarking: { correct: 4, incorrect: -1, unattempted: 0 } }
  ] });
  const session = {
    examId: 'exam-phase3', examTitle: 'Phase 3 Mixed Test', studentUid, studentName: 'Test Student', studentClass: '10',
    status: 'in_progress', schemaVersion: 2, questionCount: 3, questionOrder: [1, 2, 0],
    questionTypes: ['multiple', 'numerical', 'single'], answers: [-1, -1, 3],
    responses: responses || [null, null, null], visited: [true, true, true], marked: [false, false, false],
    currentQuestionIndex: 2, progressRevision: 4, tabSwitchCount: 1,
    startedAt: MockTimestamp.fromMillis(Date.now() - 10000),
    deadline: MockTimestamp.fromMillis(expired ? Date.now() - 1000 : Date.now() + 600000),
    durationMinutes: 30, markingScheme: { correct: 4, incorrect: -1, unattempted: 0 }
  };
  store.set('examSessions/session-phase3', session);
  store.set(`examParticipation/exam-phase3_${studentUid}`, { studentUid, activeSessionId: 'session-phase3' });
  store.set(`activeExamLocks/${studentUid}`, { activeSessionId: 'session-phase3' });
  return session;
}

const auth = { auth: { uid: studentUid } };

test('getActiveExamSession restores the typed responses array without exposing answer keys', async () => {
  seedMixedSession({ responses: [
    { type: 'multiple', selectedIndices: [0, 2] },
    { type: 'numerical', value: '2.50' }, null
  ] });
  const result = await functions.getActiveExamSession(auth);
  assert.equal(result.active, true);
  assert.deepEqual(result.session.responses, [
    { type: 'multiple', selectedIndices: [0, 2] },
    { type: 'numerical', value: '2.50' }, null
  ]);
  assert.equal('correctIndices' in result.session.questions[0], false);
  assert.equal('correctAnswer' in result.session.questions[1], false);
});

test('getActiveExamSession recovers an active session from the server lock when the participation pointer is missing', async () => {
  seedMixedSession();
  store.delete(`examParticipation/exam-phase3_${studentUid}`);

  const result = await functions.getActiveExamSession(auth);
  assert.equal(result.active, true);
  assert.equal(result.examId, 'exam-phase3');
  assert.equal(result.session.sessionId, 'session-phase3');
});

test('getActiveExamSession recovers an active session from examSessions when both pointer documents are missing', async () => {
  seedMixedSession();
  store.delete(`examParticipation/exam-phase3_${studentUid}`);
  store.delete('activeExamLocks/' + studentUid);

  const result = await functions.getActiveExamSession(auth);
  assert.equal(result.active, true);
  assert.equal(result.session.sessionId, 'session-phase3');
});

test('getAvailableSecureExams returns a versioned contract and counts legacy attempts by linked candidate identity', async () => {
  store.clear();
  store.set(`students/${studentUid}`, student);
  store.set('exams/legacy-one-left', {
    title: 'Legacy One Attempt Used', targetClass: '10', status: 'published',
    accessType: 'pmc', attemptsAllowed: 2, durationMinutes: 30, questions: []
  });
  store.set('exams/legacy-exhausted', {
    title: 'Legacy Limit Reached', targetClass: '10', status: 'published',
    accessType: 'pmc', attemptsAllowed: 1, durationMinutes: 30, questions: []
  });
  store.set('exams/commercial-attempt-is-independent', {
    title: 'Commercial Attempt Is Independent', targetClass: '10', status: 'published',
    accessType: 'both', attemptsAllowed: 1, durationMinutes: 30, questions: []
  });

  store.set('examSessions/legacy-pmc-one-left', { studentUid, candidateType: 'pmc' });
  store.set('examSessions/legacy-pmc-exhausted', { studentUid, candidateType: 'pmc' });
  store.set('examSessions/legacy-commercial', { studentUid, candidateType: 'commercial' });
  store.set('examAttempts/legacy-attempt-one-left', {
    studentUid, examId: 'legacy-one-left', sessionId: 'legacy-pmc-one-left'
  });
  store.set('examAttempts/legacy-attempt-exhausted', {
    studentUid, examId: 'legacy-exhausted', sessionId: 'legacy-pmc-exhausted'
  });
  store.set('examAttempts/legacy-commercial-attempt', {
    studentUid, examId: 'commercial-attempt-is-independent', sessionId: 'legacy-commercial'
  });

  const result = await functions.getAvailableSecureExams(auth);
  assert.equal(result.contractVersion, 2);
  const byId = new Map(result.exams.map(exam => [exam.id, exam]));
  assert.deepEqual([...byId.keys()].sort(), ['commercial-attempt-is-independent', 'legacy-one-left']);
  assert.equal(byId.get('legacy-one-left').attemptsUsed, 1);
  assert.equal(byId.get('legacy-one-left').attemptsAllowed, 2);
  assert.equal(byId.get('commercial-attempt-is-independent').attemptsUsed, 0);
});

test('startExam resumes an active session even when both denormalized pointer documents are missing', async () => {
  seedMixedSession();
  store.get('exams/exam-phase3').status = 'published';
  store.delete(`examParticipation/exam-phase3_${studentUid}`);
  store.delete('activeExamLocks/' + studentUid);

  const result = await functions.startExam({ ...auth, data: { examId: 'exam-phase3' } });
  assert.equal(result.resumed, true);
  assert.equal(result.sessionId, 'session-phase3');
});

test('startExam rejects duplicate active sessions for the same exam instead of silently choosing one', async () => {
  seedMixedSession();
  store.get('exams/exam-phase3').status = 'published';
  store.set('examSessions/session-phase3-duplicate', {
    ...store.get('examSessions/session-phase3'),
    startedAt: MockTimestamp.fromMillis(Date.now() - 5000)
  });
  store.set('examParticipation/exam-phase3-duplicate_' + studentUid, {
    studentUid, activeSessionId: 'session-phase3-duplicate'
  });

  await assert.rejects(
    functions.startExam({ ...auth, data: { examId: 'exam-phase3' } }),
    error => error.code === 'failed-precondition' && /more than one active Secure CBT session/i.test(error.message)
  );
});

test('saveExamProgress persists typed responses, increments revision and preserves legacy answers', async () => {
  seedMixedSession();
  const result = await functions.saveExamProgress({
    ...auth, data: {
      sessionId: 'session-phase3', answers: [-1, -1, 2],
      responses: [
        { type: 'multiple', selectedIndices: [2, 0] },
        { type: 'numerical', value: '2.51' }, null
      ], visited: [true, true, true], marked: [false, true, false],
      currentQuestionIndex: 1, expectedRevision: 4, tabSwitchCount: 2
    }
  });
  assert.deepEqual(result, { saved: true, progressRevision: 5 });
  const saved = store.get('examSessions/session-phase3');
  assert.deepEqual(saved.answers, [-1, -1, 2]);
  assert.deepEqual(saved.responses, [
    { type: 'multiple', selectedIndices: [0, 2] },
    { type: 'numerical', value: '2.51' }, null
  ]);
  assert.equal(saved.progressRevision, 5);
  assert.equal(saved.currentQuestionIndex, 1);
});


test('saveExamProgress preserves a monotonic screen-leaving count and flags the attempt at three events', async () => {
  seedMixedSession();

  await functions.saveExamProgress({
    ...auth, data: {
      sessionId: 'session-phase3', answers: [-1, -1, 3],
      responses: [null, null, null], currentQuestionIndex: 0,
      expectedRevision: 4, tabSwitchCount: 0
    }
  });
  let saved = store.get('examSessions/session-phase3');
  assert.equal(saved.tabSwitchCount, 1, 'a stale/lower client count must not reduce the saved count');
  assert.equal(saved.tabSwitchReviewFlag, false);

  await functions.saveExamProgress({
    ...auth, data: {
      sessionId: 'session-phase3', answers: [-1, -1, 3],
      responses: [null, null, null], currentQuestionIndex: 0,
      expectedRevision: 5, tabSwitchCount: 3
    }
  });
  saved = store.get('examSessions/session-phase3');
  assert.equal(saved.tabSwitchCount, 3);
  assert.equal(saved.tabSwitchReviewFlag, true);
});

test('submission persists the screen-leaving count and review flag without changing exam scoring or submission mode', async () => {
  seedMixedSession();
  const result = await functions.submitExam({
    ...auth, data: {
      sessionId: 'session-phase3', answers: [-1, -1, 3],
      responses: [
        { type: 'multiple', selectedIndices: [0, 2] },
        { type: 'numerical', value: '2.50' }, null
      ],
      visited: [true, true, true], marked: [false, false, false],
      tabSwitchCount: 3
    }
  });
  const savedAttempt = store.get('examAttempts/' + result.attemptId);
  const savedSession = store.get('examSessions/session-phase3');
  assert.equal(result.score, 12);
  assert.equal(result.autoSubmitted, false);
  assert.equal(savedAttempt.tabSwitchCount, 3);
  assert.equal(savedAttempt.tabSwitchReviewFlag, true);
  assert.equal(savedSession.tabSwitchReviewFlag, true);
  assert.equal(savedSession.status, 'submitted');
});

test('saveExamProgress rejects a typed response in the legacy answers array and stale revisions', async () => {
  seedMixedSession();
  await assert.rejects(functions.saveExamProgress({
    ...auth, data: { sessionId: 'session-phase3', answers: [1, -1, 3], currentQuestionIndex: 0, expectedRevision: 4 }
  }), error => error.code === 'invalid-argument');
  await assert.rejects(functions.saveExamProgress({
    ...auth, data: { sessionId: 'session-phase3', answers: [-1, -1, 3], responses: [null, null, null], currentQuestionIndex: 0, expectedRevision: 3 }
  }), error => error.code === 'failed-precondition');
});

test('manual submission grades multiple, numerical and legacy single responses on the server', async () => {
  seedMixedSession();
  const result = await functions.submitExam({
    ...auth, data: {
      sessionId: 'session-phase3', answers: [-1, -1, 3],
      responses: [
        { type: 'multiple', selectedIndices: [0, 2] },
        { type: 'numerical', value: '2.51' }, null
      ], visited: [true, true, true], marked: [false, false, false], tabSwitchCount: 1
    }
  });
  assert.equal(result.score, 12);
  assert.equal(result.maxScore, 12);
  assert.equal(result.correctCount, 3);
  assert.equal(result.partialCount, 0);
  assert.equal(result.chapterBreakdown['Algebra'].total, 1);
  assert.equal(result.chapterBreakdown['Number Theory'].total, 1);
  assert.equal(result.questionTypeBreakdown.multiple.correct, 1);
  assert.equal(result.questionTypeBreakdown.numerical.correct, 1);
  assert.equal(result.questionTypeBreakdown.single.correct, 1);
  assert.equal(result.questionTypeBreakdown.multiple.score, 4);
  assert.equal(result.questionTypeBreakdown.numerical.score, 4);
  assert.equal(result.questionTypeBreakdown.single.score, 4);
  assert.ok(result.elapsedSeconds >= 0);
  assert.ok(result.averageSecondsPerQuestion >= 0);
  assert.deepEqual(result.questionSnapshot.map(q => q.questionType), ['multiple', 'numerical', undefined]);
  assert.equal(result.questionSnapshot[0].marksAwarded, 4);
  assert.equal(result.questionSnapshot[1].response, '2.51');
  assert.equal(result.questionSnapshot[1].correctAnswer, '2.50');
  assert.equal(store.get('examSessions/session-phase3').status, 'submitted');
  assert.deepEqual(store.get('examAttempts/' + result.attemptId).responses, [
    { type: 'multiple', selectedIndices: [0, 2] },
    { type: 'numerical', value: '2.51' }, null
  ]);
});

test('deadline submission grades only server-saved typed responses and ignores late client changes', async () => {
  seedMixedSession({ expired: true, responses: [
    { type: 'multiple', selectedIndices: [0, 1] },
    { type: 'numerical', value: '2.60' }, null
  ] });
  const result = await functions.submitExam({
    ...auth, data: {
      sessionId: 'session-phase3',
      // These unsaved client values must be ignored after the deadline.
      answers: [-1, -1, 3],
      responses: [
        { type: 'multiple', selectedIndices: [0, 2] },
        { type: 'numerical', value: '2.50' }, null
      ]
    }
  });
  assert.equal(result.autoSubmitted, true);
  assert.equal(result.score, 2); // -1 multiple + -1 numerical + 4 single
  assert.deepEqual(result.responses, [
    { type: 'multiple', selectedIndices: [0, 1] },
    { type: 'numerical', value: '2.60' }, null
  ]);
});

test('duplicate submission returns the already-created attempt instead of grading twice', async () => {
  seedMixedSession();
  const payload = {
    ...auth, data: { sessionId: 'session-phase3', answers: [-1, -1, 3],
      responses: [ { type: 'multiple', selectedIndices: [0, 2] }, { type: 'numerical', value: '2.5' }, null ],
      visited: [true, true, true], marked: [false, false, false] }
  };
  const first = await functions.submitExam(payload);
  const second = await functions.submitExam(payload);
  assert.equal(second.alreadySubmitted, true);
  assert.equal(second.attemptId, first.attemptId);
  assert.equal([...store.keys()].filter(path => path.startsWith('examAttempts/')).length, 1);
});

test('startExam initializes aligned typed-response storage while retaining the legacy answer array', async () => {
  store.clear();
  store.set(`students/${studentUid}`, student);
  store.set('exams/exam-start-v2-single', {
    schemaVersion: 2, title: 'V2 Single MCQ', targetClass: '10', durationMinutes: 20,
    totalQuestions: 1, status: 'published', attemptsAllowed: 1, questionOrder: 'fixed',
    markingScheme: { correct: 4, incorrect: -1, unattempted: 0 },
    questions: [{ questionType: 'single', text: '1+1?', options: ['1', '2', '3', '4'], subject: 'Maths' }]
  });
  store.set('examAnswerKeys/exam-start-v2-single', { questions: [{ correctIndex: 1 }] });
  const result = await functions.startExam({ ...auth, data: { examId: 'exam-start-v2-single' } });
  assert.deepEqual(result.answers, [-1]);
  assert.deepEqual(result.responses, [null]);
  const savedSession = store.get(`examSessions/${result.sessionId}`);
  assert.deepEqual(savedSession.questionTypes, ['single']);
  assert.deepEqual(savedSession.responses, [null]);
  assert.deepEqual(savedSession.answers, [-1]);
});

test('startExam permits single, multiple and numerical questions in production without pilot flags', async () => {
  store.clear();
  store.set(`students/${studentUid}`, student);
  store.set('exams/exam-typed-production', {
    schemaVersion: 2, title: 'Mixed Production Test', targetClass: '10', durationMinutes: 20,
    status: 'published', attemptsAllowed: 1, questionOrder: 'fixed',
    questions: [
      { questionType: 'single', text: '2+2?', options: ['1', '2', '3', '4'], subject: 'Maths' },
      { questionType: 'multiple', text: 'Select primes', options: ['2', '4', '5', '9'], subject: 'Maths' },
      { questionType: 'numerical', text: '2+2?', subject: 'Maths' }
    ]
  });
  store.set('examAnswerKeys/exam-typed-production', { questions: [
    { correctIndex: 3 }, { correctIndices: [0, 2], markingRules: { rules: [] } }, { correctAnswer: '4', tolerance: '0' }
  ] });
  const previousEmulator = process.env.FUNCTIONS_EMULATOR;
  delete process.env.FUNCTIONS_EMULATOR;
  delete process.env.PMC_ENABLE_TYPED_EXAMS;
  delete process.env.PMC_TYPED_EXAM_TEST_UIDS;
  try {
    const result = await functions.startExam({ ...auth, data: { examId: 'exam-typed-production' } });
    assert.deepEqual(result.questions.map(question => question.questionType), ['single', 'multiple', 'numerical']);
    assert.deepEqual(result.responses, [null, null, null]);
  } finally {
    if (previousEmulator === undefined) delete process.env.FUNCTIONS_EMULATOR; else process.env.FUNCTIONS_EMULATOR = previousEmulator;
  }
});

function seedScheduledExam(examId, scheduledStart, scheduledEnd) {
  store.clear();
  store.set(`students/${studentUid}`, student);
  store.set(`exams/${examId}`, {
    schemaVersion: 2, title: 'Scheduled Window Test', targetClass: '10', durationMinutes: 20,
    totalQuestions: 1, status: 'published', scheduledStart, scheduledEnd,
    attemptsAllowed: 1, questionOrder: 'fixed',
    markingScheme: { correct: 4, incorrect: -1, unattempted: 0 },
    questions: [{ questionType: 'single', text: '1 + 1?', options: ['1', '2', '3', '4'], subject: 'Maths' }]
  });
  store.set(`examAnswerKeys/${examId}`, { questions: [{ correctIndex: 1, explanation: 'Two.' }] });
}

test('startExam blocks a new attempt before the scheduled opening time', async () => {
  const examId = 'exam-schedule-before-open';
  seedScheduledExam(examId,
    MockTimestamp.fromMillis(Date.now() + 60000),
    MockTimestamp.fromMillis(Date.now() + 120000));
  await assert.rejects(
    functions.startExam({ ...auth, data: { examId } }),
    error => error.code === 'failed-precondition' && /not started yet/i.test(error.message)
  );
  assert.equal([...store.keys()].filter(path => path.startsWith('examSessions/')).length, 0);
});

test('startExam blocks a new attempt at or after the scheduled closing time', async () => {
  const examId = 'exam-schedule-after-close';
  seedScheduledExam(examId,
    MockTimestamp.fromMillis(Date.now() - 120000),
    MockTimestamp.fromMillis(Date.now() - 60000));
  await assert.rejects(
    functions.startExam({ ...auth, data: { examId } }),
    error => error.code === 'failed-precondition' && /availability window has ended/i.test(error.message)
  );
  assert.equal([...store.keys()].filter(path => path.startsWith('examSessions/')).length, 0);
});

test('startExam allows a new attempt inside the scheduled opening and closing window', async () => {
  const examId = 'exam-schedule-open-window';
  seedScheduledExam(examId,
    MockTimestamp.fromMillis(Date.now() - 60000),
    MockTimestamp.fromMillis(Date.now() + 60000));
  const result = await functions.startExam({ ...auth, data: { examId } });
  assert.equal(result.resumed, false);
  assert.equal(result.questions.length, 1);
  assert.ok(store.has(`examSessions/${result.sessionId}`));
});

test('an active examination can still be resumed after its scheduled window closes', async () => {
  const examId = 'exam-schedule-resume-after-close';
  seedScheduledExam(examId,
    MockTimestamp.fromMillis(Date.now() - 120000),
    MockTimestamp.fromMillis(Date.now() - 60000));
  const sessionId = 'session-scheduled-resume';
  store.set(`examSessions/${sessionId}`, {
    examId, examTitle: 'Scheduled Window Test', studentUid, studentName: student.name, studentClass: student.class,
    status: 'in_progress', schemaVersion: 2, questionCount: 1, questionOrder: [0], questionTypes: ['single'],
    answers: [-1], responses: [null], visited: [true], marked: [false], currentQuestionIndex: 0,
    progressRevision: 1, tabSwitchCount: 0,
    startedAt: MockTimestamp.fromMillis(Date.now() - 120000),
    deadline: MockTimestamp.fromMillis(Date.now() + 600000),
    durationMinutes: 20, markingScheme: { correct: 4, incorrect: -1, unattempted: 0 }
  });
  store.set(`examParticipation/${examId}_${studentUid}`, { studentUid, activeSessionId: sessionId });
  store.set(`activeExamLocks/${studentUid}`, { studentUid, examId, activeSessionId: sessionId });

  const result = await functions.startExam({ ...auth, data: { examId } });
  assert.equal(result.resumed, true);
  assert.equal(result.sessionId, sessionId);
  assert.deepEqual(result.answers, [-1]);
  assert.deepEqual(result.responses, [null]);
});

test('startExam permits typed-question launch only inside the Firebase Emulator test environment', async () => {
  store.clear();
  store.set(`students/${studentUid}`, student);
  store.set('exams/exam-typed-emulator', {
    schemaVersion: 2, title: 'Typed Emulator Test', targetClass: '10', durationMinutes: 20,
    status: 'published', attemptsAllowed: 1, questionOrder: 'fixed',
    questions: [{ questionType: 'numerical', text: '2+2?', subject: 'Maths' }]
  });
  store.set('examAnswerKeys/exam-typed-emulator', { questions: [{ correctAnswer: '4', tolerance: '0' }] });
  const previous = process.env.FUNCTIONS_EMULATOR;
  process.env.FUNCTIONS_EMULATOR = 'true';
  try {
    const result = await functions.startExam({ ...auth, data: { examId: 'exam-typed-emulator' } });
    assert.deepEqual(result.responses, [null]);
    assert.equal(result.questions[0].questionType, 'numerical');
  } finally {
    if (previous === undefined) delete process.env.FUNCTIONS_EMULATOR;
    else process.env.FUNCTIONS_EMULATOR = previous;
  }
});

test('legacy schema-v1 sessions keep their original response payload and storage shape', async () => {
  store.clear();
  store.set(`students/${studentUid}`, student);
  store.set('exams/exam-v1-session', {
    schemaVersion: 1, title: 'Legacy MCQ', targetClass: '10', durationMinutes: 20,
    questions: [{ text: '1+1?', options: ['1', '2', '3', '4'], subject: 'Maths' }]
  });
  const legacySession = {
    examId: 'exam-v1-session', examTitle: 'Legacy MCQ', studentUid, studentName: 'Test Student', studentClass: '10',
    status: 'in_progress', questionCount: 1, questionOrder: [0], answers: [-1], visited: [false], marked: [false],
    currentQuestionIndex: 0, progressRevision: 0, startedAt: MockTimestamp.fromMillis(Date.now() - 1000),
    deadline: MockTimestamp.fromMillis(Date.now() + 600000), durationMinutes: 20,
    markingScheme: { correct: 4, incorrect: -1, unattempted: 0 }
  };
  store.set('examSessions/session-v1', legacySession);
  store.set('examParticipation/exam-v1-session_student-phase3', { studentUid, activeSessionId: 'session-v1' });
  const active = await functions.getActiveExamSession(auth);
  assert.equal(active.active, true);
  assert.equal('responses' in active.session, false);
  await functions.saveExamProgress({
    ...auth, data: { sessionId: 'session-v1', answers: [1], currentQuestionIndex: 0, expectedRevision: 0 }
  });
  const saved = store.get('examSessions/session-v1');
  assert.deepEqual(saved.answers, [1]);
  assert.equal('responses' in saved, false);
  assert.equal('questionTypes' in saved, false);
  assert.equal('schemaVersion' in saved, false);
});


function adminRequest(data, uid = admin.uid) {
  return { auth: { uid, token: { email: 'admin@pmc.test' } }, data };
}

async function createSubmittedMixedAttempt() {
  seedMixedSession();
  const result = await functions.submitExam({
    ...auth,
    data: {
      sessionId: 'session-phase3',
      answers: [-1, -1, 3],
      responses: [
        { type: 'multiple', selectedIndices: [0, 2] },
        { type: 'numerical', value: '2.51' },
        null
      ],
      visited: [true, true, true],
      marked: [false, false, false],
      tabSwitchCount: 1
    }
  });
  return result;
}

test('Admin individual re-evaluation updates only the selected submitted attempt and records an audit', async () => {
  const submitted = await createSubmittedMixedAttempt();
  const originalScore = store.get('examAttempts/' + submitted.attemptId).score;
  assert.equal(originalScore, 12);

  await assert.rejects(
    functions.adminRegradeExamAttempt({
      auth: { uid: studentUid },
      data: { attemptId: submitted.attemptId, reason: 'Unauthorized edit', questionResults: [] }
    }),
    error => error.code === 'permission-denied'
  );

  const result = await functions.adminRegradeExamAttempt(adminRequest({
    attemptId: submitted.attemptId,
    reason: 'Correct a manual marking error',
    questionResults: [
      { marksAwarded: 4, status: 'correct' },
      { marksAwarded: 4, status: 'correct' },
      { marksAwarded: 3, status: 'partial' }
    ]
  }));

  assert.equal(result.score, 11);
  assert.equal(result.percentage, 91.67);
  const saved = store.get('examAttempts/' + submitted.attemptId);
  assert.equal(saved.score, 11);
  assert.equal(saved.regradeCount, 1);
  assert.equal(saved.lastRegradeType, 'individual');
  assert.equal(store.get('examSessions/session-phase3').status, 'submitted');

  const audit = store.get('examRegradeAuditLogs/' + result.auditId);
  assert.equal(audit.reason, 'Correct a manual marking error');
  assert.equal(audit.actorUid, admin.uid);
  assert.equal(audit.before.score, 12);
  assert.equal(audit.after.score, 11);
  assert.equal(audit.changedQuestionCount, 1);
});

test('Answer-key preview is read-only and reports the score impact', async () => {
  const submitted = await createSubmittedMixedAttempt();
  const preview = await functions.adminPreviewExamAnswerKeyCorrection(adminRequest({
    examId: 'exam-phase3',
    reason: 'Correct the published single answer',
    corrections: [{ questionIndex: 0, correctIndex: 2 }]
  }));

  assert.equal(preview.affectedAttemptCount, 1);
  assert.equal(preview.scoreChangedCount, 1);
  assert.equal(preview.scoreChanges.length, 1);
  assert.equal(preview.scoreChanges[0].attemptId, submitted.attemptId);
  assert.equal(preview.scoreChanges[0].previousScore, 12);
  assert.equal(preview.scoreChanges[0].revisedScore, 7);

  assert.equal(store.get('examAnswerKeys/exam-phase3').questions[0].correctIndex, 3);
  assert.equal(store.get('examAttempts/' + submitted.attemptId).score, 12);
  assert.equal([...store.keys()].some(path => path.startsWith('examAnswerKeyAuditLogs/')), false);
});

test('Answer-key apply updates the private key and matching submitted attempts, then writes an audit', async () => {
  const submitted = await createSubmittedMixedAttempt();
  const unrelatedAttempt = {
    examId: 'another-exam',
    score: 99,
    studentUid: 'other-student'
  };
  store.set('examAttempts/unrelated-attempt', unrelatedAttempt);

  const preview = await functions.adminPreviewExamAnswerKeyCorrection(adminRequest({
    examId: 'exam-phase3',
    reason: 'Correct the published single answer',
    corrections: [{ questionIndex: 0, correctIndex: 2 }]
  }));

  const applied = await functions.adminApplyExamAnswerKeyCorrection(adminRequest({
    examId: 'exam-phase3',
    reason: 'Correct the published single answer',
    corrections: [{ questionIndex: 0, correctIndex: 2 }],
    expectedKeyUpdatedAtMillis: preview.keyUpdatedAtMillis
  }));

  assert.equal(applied.affectedAttemptCount, 1);
  assert.equal(applied.scoreChangedCount, 1);
  assert.equal(store.get('examAnswerKeys/exam-phase3').questions[0].correctIndex, 2);
  assert.equal(store.get('examAttempts/' + submitted.attemptId).score, 7);
  assert.equal(store.get('examAttempts/' + submitted.attemptId).regradeCount, 1);
  assert.equal(store.get('examAttempts/unrelated-attempt').score, 99);

  const audit = store.get('examAnswerKeyAuditLogs/' + applied.auditId);
  assert.equal(audit.reason, 'Correct the published single answer');
  assert.equal(audit.actorUid, admin.uid);
  assert.equal(audit.affectedAttemptCount, 1);
  assert.equal(audit.scoreChangedCount, 1);
  assert.equal(audit.affectedAttemptResults[0].attemptId, submitted.attemptId);

  const history = await functions.adminGetExamAttemptAudit(adminRequest({ attemptId: submitted.attemptId }));
  assert.equal(history.events.length, 1);
  assert.equal(history.events[0].type, 'answer-key-correction');
  assert.equal(history.events[0].before.score, 12);
  assert.equal(history.events[0].after.score, 7);
  assert.equal(history.events[0].correctedQuestions[0].questionNumber, 1);
});

test('Answer-key apply rejects a preview when the answer key changes after preview', async () => {
  const submitted = await createSubmittedMixedAttempt();
  const preview = await functions.adminPreviewExamAnswerKeyCorrection(adminRequest({
    examId: 'exam-phase3',
    reason: 'Correct the published single answer',
    corrections: [{ questionIndex: 0, correctIndex: 2 }]
  }));

  store.get('examAnswerKeys/exam-phase3').updatedAt = MockTimestamp.fromMillis(5000);
  await assert.rejects(
    functions.adminApplyExamAnswerKeyCorrection(adminRequest({
      examId: 'exam-phase3',
      reason: 'Correct the published single answer',
      corrections: [{ questionIndex: 0, correctIndex: 2 }],
      expectedKeyUpdatedAtMillis: preview.keyUpdatedAtMillis
    })),
    error => error.code === 'failed-precondition' && /answer key changed after your preview/i.test(error.message)
  );

  assert.equal(store.get('examAnswerKeys/exam-phase3').questions[0].correctIndex, 3);
  assert.equal(store.get('examAttempts/' + submitted.attemptId).score, 12);
  assert.equal([...store.keys()].some(path => path.startsWith('examAnswerKeyAuditLogs/')), false);
});

test('Answer-key preview refuses an exam with more than 200 submitted attempts without writes', async () => {
  store.clear();
  store.set('exams/exam-over-limit', {
    title: 'Over-limit test',
    subjects: ['Maths'],
    questions: [{ questionType: 'single', text: '1+1?', options: ['1', '2', '3', '4'], subject: 'Maths' }]
  });
  store.set('examAnswerKeys/exam-over-limit', { questions: [{ correctIndex: 1, explanation: '' }] });
  for (let index = 0; index < 201; index += 1) {
    store.set('examAttempts/over-limit-' + index, { examId: 'exam-over-limit' });
  }

  await assert.rejects(
    functions.adminPreviewExamAnswerKeyCorrection(adminRequest({
      examId: 'exam-over-limit',
      reason: 'Correct an answer for the exam',
      corrections: [{ questionIndex: 0, correctIndex: 2 }]
    })),
    error => error.code === 'resource-exhausted' && /more than 200 submitted attempts/i.test(error.message)
  );
  assert.equal(store.get('examAnswerKeys/exam-over-limit').questions[0].correctIndex, 1);
  assert.equal([...store.keys()].some(path => path.startsWith('examAnswerKeyAuditLogs/')), false);
});

test('All four re-evaluation callables reject non-admin callers', async () => {
  const request = { auth: { uid: studentUid }, data: {} };
  for (const name of [
    'adminRegradeExamAttempt',
    'adminPreviewExamAnswerKeyCorrection',
    'adminApplyExamAnswerKeyCorrection',
    'adminGetExamAttemptAudit'
  ]) {
    await assert.rejects(functions[name](request), error => error.code === 'permission-denied', name);
  }
});


test('Admin can hide and restore a published examination with an audit record for each action', async () => {
  store.clear();
  store.set('exams/availability-one', {
    title: 'Class 11 Availability Test', targetClass: '11', status: 'published', active: true
  });

  const hidden = await functions.adminSetExamAvailability(adminRequest({
    examIds: ['availability-one'], action: 'hide'
  }));
  assert.equal(hidden.action, 'hide');
  assert.equal(hidden.changedCount, 1);
  const hiddenExam = store.get('exams/availability-one');
  assert.equal(hiddenExam.status, 'inactive');
  assert.equal(hiddenExam.active, false);
  assert.equal(hiddenExam.studentHidden, true);
  assert.equal(hiddenExam.studentHiddenPreviousStatus, 'published');
  const hideAudit = store.get('examAvailabilityAuditLogs/' + hidden.auditId);
  assert.equal(hideAudit.action, 'hide');
  assert.equal(hideAudit.actorUid, admin.uid);
  assert.equal(hideAudit.examCount, 1);
  assert.equal(hideAudit.exams[0].examId, 'availability-one');
  assert.equal(hideAudit.exams[0].fromStatus, 'published');
  assert.equal(hideAudit.exams[0].toStatus, 'inactive');

  const restored = await functions.adminSetExamAvailability(adminRequest({
    examIds: ['availability-one'], action: 'restore'
  }));
  assert.equal(restored.action, 'restore');
  assert.equal(restored.changedCount, 1);
  const restoredExam = store.get('exams/availability-one');
  assert.equal(restoredExam.status, 'published');
  assert.equal(restoredExam.active, true);
  assert.equal(restoredExam.studentHidden, false);
  assert.equal(restoredExam.studentHiddenPreviousStatus, 'published');
  const restoreAudit = store.get('examAvailabilityAuditLogs/' + restored.auditId);
  assert.equal(restoreAudit.action, 'restore');
  assert.equal(restoreAudit.exams[0].fromStatus, 'inactive');
  assert.equal(restoreAudit.exams[0].toStatus, 'published');
});

test('Admin bulk hide and restore applies to all selected examinations', async () => {
  store.clear();
  store.set('exams/availability-a', { title: 'Test A', targetClass: '10', status: 'published', active: true });
  store.set('exams/availability-b', { title: 'Test B', targetClass: '11', status: 'published', active: true });

  const hidden = await functions.adminSetExamAvailability(adminRequest({
    examIds: ['availability-a', 'availability-b'], action: 'hide'
  }));
  assert.equal(hidden.changedCount, 2);
  assert.equal(store.get('exams/availability-a').studentHidden, true);
  assert.equal(store.get('exams/availability-b').studentHidden, true);
  assert.equal(store.get('examAvailabilityAuditLogs/' + hidden.auditId).examCount, 2);

  const restored = await functions.adminSetExamAvailability(adminRequest({
    examIds: ['availability-a', 'availability-b'], action: 'restore'
  }));
  assert.equal(restored.changedCount, 2);
  assert.equal(store.get('exams/availability-a').status, 'published');
  assert.equal(store.get('exams/availability-b').status, 'published');
});

test('Bulk availability change is all-or-nothing when one selected exam is not eligible', async () => {
  store.clear();
  store.set('exams/availability-published', {
    title: 'Published Test', targetClass: '10', status: 'published', active: true
  });
  store.set('exams/availability-draft', {
    title: 'Draft Test', targetClass: '10', status: 'draft', active: false
  });

  await assert.rejects(
    functions.adminSetExamAvailability(adminRequest({
      examIds: ['availability-published', 'availability-draft'], action: 'hide'
    })),
    error => error.code === 'failed-precondition'
  );
  assert.equal(store.get('exams/availability-published').status, 'published');
  assert.equal(store.get('exams/availability-published').studentHidden, undefined);
  assert.equal(store.get('exams/availability-draft').status, 'draft');
  assert.equal([...store.keys()].some(path => path.startsWith('examAvailabilityAuditLogs/')), false);
});

test('Availability control rejects invalid, duplicate, oversized and non-admin requests', async () => {
  store.clear();
  const studentRequest = { auth: { uid: studentUid }, data: { examIds: ['some-exam'], action: 'hide' } };
  await assert.rejects(functions.adminSetExamAvailability(studentRequest),
    error => error.code === 'permission-denied');
  await assert.rejects(functions.adminSetExamAvailability(adminRequest({ examIds: [], action: 'hide' })),
    error => error.code === 'invalid-argument');
  await assert.rejects(functions.adminSetExamAvailability(adminRequest({ examIds: ['same', 'same'], action: 'hide' })),
    error => error.code === 'invalid-argument');
  await assert.rejects(functions.adminSetExamAvailability(adminRequest({
    examIds: Array.from({ length: 201 }, (_, index) => 'exam-' + index), action: 'hide'
  })), error => error.code === 'invalid-argument');
  assert.equal([...store.keys()].some(path => path.startsWith('examAvailabilityAuditLogs/')), false);
});

test('An examination hidden by this control can be restored, but an unrelated inactive exam cannot', async () => {
  store.clear();
  store.set('exams/unrelated-inactive', { title: 'Old Draft', status: 'inactive', active: false });
  await assert.rejects(
    functions.adminSetExamAvailability(adminRequest({ examIds: ['unrelated-inactive'], action: 'restore' })),
    error => error.code === 'failed-precondition'
  );
  assert.equal(store.get('exams/unrelated-inactive').status, 'inactive');
});

test('Hiding an examination blocks new starts but allows an already-started student to resume and submit', async () => {
  seedMixedSession();
  store.get('exams/exam-phase3').status = 'published';

  await functions.adminSetExamAvailability(adminRequest({
    examIds: ['exam-phase3'], action: 'hide'
  }));

  const resumed = await functions.getActiveExamSession(auth);
  assert.equal(resumed.active, true);
  assert.equal(resumed.examId, 'exam-phase3');
  assert.equal(resumed.session.sessionId, 'session-phase3');

  const resumedThroughStart = await functions.startExam({ ...auth, data: { examId: 'exam-phase3' } });
  assert.equal(resumedThroughStart.resumed, true);
  assert.equal(resumedThroughStart.sessionId, 'session-phase3');

  const submitted = await functions.submitExam({
    ...auth,
    data: {
      sessionId: 'session-phase3', answers: [-1, -1, 3],
      responses: [
        { type: 'multiple', selectedIndices: [0, 2] },
        { type: 'numerical', value: '2.51' },
        null
      ],
      visited: [true, true, true], marked: [false, false, false], tabSwitchCount: 1
    }
  });
  assert.equal(submitted.alreadySubmitted, false);
  assert.equal(store.get('examSessions/session-phase3').status, 'submitted');
  assert.equal(store.get('examAttempts/' + submitted.attemptId).examId, 'exam-phase3');
});

test('A hidden examination cannot create a new student attempt', async () => {
  seedMixedSession();
  store.get('exams/exam-phase3').status = 'published';
  store.get('examSessions/session-phase3').status = 'submitted';
  store.get('examParticipation/exam-phase3_' + studentUid).activeSessionId = null;
  store.get('activeExamLocks/' + studentUid).activeSessionId = null;

  await functions.adminSetExamAvailability(adminRequest({
    examIds: ['exam-phase3'], action: 'hide'
  }));

  await assert.rejects(
    functions.startExam({ ...auth, data: { examId: 'exam-phase3' } }),
    error => error.code === 'permission-denied'
  );
  assert.equal(store.get('examSessions/session-phase3').status, 'submitted');
  assert.equal([...store.keys()].filter(path => path.startsWith('examSessions/')).length, 1);
});


test('Student lifecycle deactivation, archive and deletion request are audited without erasing history', async () => {
  store.clear();
  store.set(`students/${studentUid}`, { ...student, email: 'student@pmc.test' });

  const deactivated = await functions.adminSetStudentLifecycle(adminRequest({
    studentUid, action: 'deactivate', reason: 'Student left the institute'
  }));
  assert.equal(deactivated.lifecycleStatus, 'inactive');
  assert.equal(store.get(`students/${studentUid}`).status, 'approved');
  assert.equal(store.get(`students/${studentUid}`).lifecycleStatus, 'inactive');
  assert.ok(store.has('studentLifecycleAuditLogs/' + deactivated.auditId));
  assert.deepEqual(await functions.getActiveExamSession(auth), { active: false });

  const archived = await functions.adminSetStudentLifecycle(adminRequest({
    studentUid, action: 'archive', reason: 'Course completed and record archived'
  }));
  assert.equal(archived.lifecycleStatus, 'archived');

  const deletion = await functions.adminSetStudentLifecycle(adminRequest({
    studentUid, action: 'request_permanent_delete',
    reason: 'Verified request received from parent',
    confirmEmail: 'student@pmc.test'
  }));
  assert.equal(deletion.lifecycleStatus, 'deletion_requested');
  assert.equal(store.get(`students/${studentUid}`).lifecycleStatus, 'deletion_requested');
  assert.equal(store.get(`students/${studentUid}`).email, 'student@pmc.test');
  assert.equal([...store.keys()].filter(path => path.startsWith('examAttempts/')).length, 0);
});

test('Student lifecycle deactivation is blocked while a Secure CBT session is in progress', async () => {
  seedMixedSession();
  await assert.rejects(functions.adminSetStudentLifecycle(adminRequest({
    studentUid, action: 'deactivate', reason: 'Requested account deactivation'
  })), error => error.code === 'failed-precondition' && /examination in progress/i.test(error.message));
  assert.equal(store.get(`students/${studentUid}`).lifecycleStatus, undefined);
  assert.equal(store.get('examSessions/session-phase3').status, 'in_progress');
});

test('Admin manual close blocks new attempts and reopen restores scheduled availability', async () => {
  store.clear();
  store.set(`students/${studentUid}`, student);
  store.set('exams/manual-close-test', {
    title: 'Manual Close Test', targetClass: '10', status: 'published',
    scheduledStart: null, scheduledEnd: null, manuallyClosed: false,
    attemptsAllowed: 1, durationMinutes: 20, questionOrder: 'fixed',
    markingScheme: { correct: 4, incorrect: -1, unattempted: 0 },
    questions: [{ text: '2 + 2?', options: ['1', '2', '3', '4'], subject: 'Mathematics' }]
  });
  store.set('examAnswerKeys/manual-close-test', { questions: [{ correctIndex: 3, explanation: 'Four.' }] });

  await functions.adminSetExamAvailability(adminRequest({
    examIds: ['manual-close-test'], action: 'close'
  }));
  assert.equal(store.get('exams/manual-close-test').manuallyClosed, true);
  await assert.rejects(
    functions.startExam({ ...auth, data: { examId: 'manual-close-test' } }),
    error => error.code === 'failed-precondition' && /closed by the institute/i.test(error.message)
  );

  await functions.adminSetExamAvailability(adminRequest({
    examIds: ['manual-close-test'], action: 'reopen'
  }));
  assert.equal(store.get('exams/manual-close-test').manuallyClosed, false);
});


test('A single-correct MCQ incorrect answer receives the configured negative mark', async () => {
  seedMixedSession();
  const result = await functions.submitExam({
    ...auth,
    data: {
      sessionId: 'session-phase3',
      // Display order: multiple-correct, numerical, then single-correct.
      answers: [-1, -1, 2],
      responses: [
        { type: 'multiple', selectedIndices: [0, 2] },
        { type: 'numerical', value: '2.50' },
        null
      ],
      visited: [true, true, true], marked: [false, false, false], tabSwitchCount: 0
    }
  });
  assert.equal(result.score, 7);
  assert.equal(result.maxScore, 12);
  assert.equal(result.correctCount, 2);
  assert.equal(result.incorrectCount, 1);
  assert.equal(result.questionSnapshot[2].status, 'incorrect');
  assert.equal(result.questionSnapshot[2].marksAwarded, -1);
});

test('Student reactivation restores access and clears a pending deletion request', async () => {
  store.clear();
  store.set('students/' + studentUid, {
    ...student, email: 'student@pmc.test', lifecycleStatus: 'deletion_requested',
    deletionRequestedAt: MockTimestamp.now(), deletionRequestedBy: admin.uid,
    deletionRequestReason: 'Verified parent request'
  });
  const result = await functions.adminSetStudentLifecycle(adminRequest({
    studentUid, action: 'reactivate', reason: 'Student rejoined the institute'
  }));
  const saved = store.get('students/' + studentUid);
  assert.equal(result.lifecycleStatus, 'active');
  assert.equal(saved.lifecycleStatus, 'active');
  assert.equal('deletionRequestedAt' in saved, false);
  assert.equal('deletionRequestedBy' in saved, false);
  assert.equal('deletionRequestReason' in saved, false);
  const access = await functions.getActiveExamSession(auth);
  assert.equal(access.active, false);
});

const commercialAuth = {
  auth: { uid: studentUid, token: { email: 'buyer@example.com', email_verified: true } }
};

function seedCommercialExam({ audience = 'commercial', pmcStatus = 'inactive', withEntitlement = true, snapshot = true } = {}) {
  store.clear();
  store.set(`students/${studentUid}`, {
    uid: studentUid, fullName: 'PMC Student', class: '10', status: pmcStatus
  });
  store.set(`commercialStudents/${studentUid}`, {
    uid: studentUid, fullName: 'Commercial Buyer', class: 'Dropper',
    email: 'buyer@example.com', accountStatus: 'active'
  });
  store.set('exams/commercial-exam', {
    title: 'Commercial Mathematics Test', targetClass: '12', accessType: audience,
    status: 'published', subjects: ['Mathematics'], totalQuestions: 1,
    questions: [{ text: '2 + 2?', options: ['1', '2', '3', '4'], subject: 'Mathematics' }],
    durationMinutes: 30, attemptsAllowed: 2, questionOrder: 'fixed',
    markingScheme: { correct: 4, incorrect: -1, unattempted: 0 }
  });
  store.set('examAnswerKeys/commercial-exam', {
    questions: [{ correctIndex: 3, explanation: 'Four.' }]
  });
  store.set('testSeries/series-commercial', {
    title: 'JEE Mathematics Series',
    description: 'Commercial Mathematics tests',
    subject: 'Mathematics',
    tests: [{ examId: 'commercial-exam', category: 'JEE Main', order: 1 }]
  });
  if (withEntitlement) {
    store.set('commercialEntitlements/entitlement-commercial', {
      uid: studentUid, seriesId: 'series-commercial', status: 'active',
      ...(snapshot ? { testsSnapshot: [{ examId: 'commercial-exam', category: 'JEE Main', order: 1 }] } : {})
    });
  }
}

test('A commercial purchaser can start a commercial-only exam despite inactive PMC status and a different academic level', async () => {
  seedCommercialExam({ audience: 'commercial', pmcStatus: 'inactive' });
  const started = await functions.startExam({ ...commercialAuth, data: { examId: 'commercial-exam' } });
  assert.equal(started.candidateType, 'commercial');
  assert.equal(started.studentClass, 'Dropper');
  assert.equal(store.get('examSessions/' + started.sessionId).candidateType, 'commercial');
});

test('A Both-audience exam uses the purchased commercial entitlement when both profiles exist', async () => {
  seedCommercialExam({ audience: 'both', pmcStatus: 'approved' });
  const started = await functions.startExam({ ...commercialAuth, data: { examId: 'commercial-exam' } });
  assert.equal(started.candidateType, 'commercial');
});

test('A purchased commercial session can resume, save and submit after PMC deactivation and entitlement revocation', async () => {
  seedCommercialExam({ audience: 'both', pmcStatus: 'approved' });
  const started = await functions.startExam({ ...commercialAuth, data: { examId: 'commercial-exam' } });
  // The mock transaction deep-clones Firestore Timestamp instances; restore their methods for this session read.
  const storedSession = store.get('examSessions/' + started.sessionId);
  storedSession.startedAt = MockTimestamp.fromMillis(storedSession.startedAt.ms);
  storedSession.deadline = MockTimestamp.fromMillis(storedSession.deadline.ms);
  store.get(`students/${studentUid}`).lifecycleStatus = 'inactive';
  store.get('commercialEntitlements/entitlement-commercial').status = 'revoked';

  const active = await functions.getActiveExamSession(commercialAuth);
  assert.equal(active.active, true);
  assert.equal(active.candidateType, 'commercial');

  const saved = await functions.saveExamProgress({
    ...commercialAuth,
    data: {
      sessionId: started.sessionId, answers: [-1], currentQuestionIndex: 0,
      expectedRevision: 0, visited: [true], marked: [false]
    }
  });
  assert.equal(saved.saved, true);

  const submitted = await functions.submitExam({
    ...commercialAuth,
    data: { sessionId: started.sessionId, answers: [3], visited: [true], marked: [false] }
  });
  assert.equal(submitted.score, 4);
  assert.equal(store.get('examSessions/' + started.sessionId).status, 'submitted');
});

test('A commercial entitlement keeps its purchased exam mapping when the current catalogue mapping changes', async () => {
  seedCommercialExam({ audience: 'commercial', pmcStatus: 'inactive', snapshot: true });
  store.get('testSeries/series-commercial').tests = [];
  const started = await functions.startExam({ ...commercialAuth, data: { examId: 'commercial-exam' } });
  assert.equal(started.candidateType, 'commercial');
});

test('Legacy commercial entitlements without a snapshot continue to use the existing series mapping', async () => {
  seedCommercialExam({ audience: 'commercial', pmcStatus: 'inactive', snapshot: false });
  const started = await functions.startExam({ ...commercialAuth, data: { examId: 'commercial-exam' } });
  assert.equal(started.candidateType, 'commercial');
});

test('A suspended commercial profile remains an explicit administrator restriction', async () => {
  seedCommercialExam({ audience: 'commercial', pmcStatus: 'inactive' });
  const started = await functions.startExam({ ...commercialAuth, data: { examId: 'commercial-exam' } });
  store.get(`commercialStudents/${studentUid}`).accountStatus = 'suspended';
  await assert.rejects(
    functions.getActiveExamSession(commercialAuth),
    error => error.code === 'permission-denied'
  );
});

test('A purchased exam remains commercially accessible if its audience metadata is later changed', async () => {
  seedCommercialExam({ audience: 'commercial', pmcStatus: 'inactive' });
  store.get('exams/commercial-exam').accessType = 'pmc';
  const started = await functions.startExam({ ...commercialAuth, data: { examId: 'commercial-exam' } });
  assert.equal(started.candidateType, 'commercial');
  const owned = await functions.getMyCommercialTestSeries(commercialAuth);
  assert.equal(owned.series.length, 1);
  assert.equal(owned.series[0].tests.length, 1);
});

test('Admin-controlled answer release hides keys until an administrator releases them', async () => {
  seedMixedSession();
  const exam = store.get('exams/exam-phase3');
  exam.status = 'published';
  exam.answerReleasePolicy = 'admin_manual';
  const payload = {
    ...auth,
    data: {
      sessionId: 'session-phase3', answers: [-1, -1, 3],
      responses: [
        { type: 'multiple', selectedIndices: [0, 2] },
        { type: 'numerical', value: '2.50' }, null
      ],
      visited: [true, true, true], marked: [false, false, false]
    }
  };
  const submitted = await functions.submitExam(payload);
  assert.equal(submitted.answersReleased, false);
  assert.equal('correctIndices' in submitted.questionSnapshot[0], false);
  assert.equal('correctAnswer' in submitted.questionSnapshot[1], false);
  assert.equal('explanation' in submitted.questionSnapshot[0], false);
  assert.deepEqual(store.get('examAttempts/' + submitted.attemptId).questionSnapshot[0].correctIndices, [0, 2]);

  const repeatedBeforeRelease = await functions.submitExam(payload);
  assert.equal(repeatedBeforeRelease.answersReleased, false);
  assert.equal('correctIndices' in repeatedBeforeRelease.questionSnapshot[0], false);

  const released = await functions.adminReleaseExamAnswers({
    auth: { uid: admin.uid, token: { email: 'admin@example.com' } },
    data: { examId: 'exam-phase3' }
  });
  assert.equal(released.released, true);
  const studentResult = await functions.getMyExamAttemptResult({
    ...auth, data: { attemptId: submitted.attemptId }
  });
  assert.equal(studentResult.answersReleased, true);
  assert.deepEqual(studentResult.questionSnapshot[0].correctIndices, [0, 2]);
  assert.equal(studentResult.questionSnapshot[1].correctAnswer, '2.50');
  const repeatedAfterRelease = await functions.submitExam(payload);
  assert.equal(repeatedAfterRelease.answersReleased, true);
});

test('Scheduled answer release keeps review locked until the configured closing time', async () => {
  seedMixedSession();
  const exam = store.get('exams/exam-phase3');
  exam.answerReleasePolicy = 'after_scheduled_end';
  exam.scheduledEnd = MockTimestamp.fromMillis(Date.now() + 600000);
  const submitted = await functions.submitExam({
    ...auth,
    data: {
      sessionId: 'session-phase3', answers: [-1, -1, 3],
      responses: [
        { type: 'multiple', selectedIndices: [0, 2] },
        { type: 'numerical', value: '2.50' }, null
      ],
      visited: [true, true, true], marked: [false, false, false]
    }
  });
  assert.equal(submitted.answersReleased, false);
  assert.equal('correctIndex' in submitted.questionSnapshot[2], false);
  // Release time is snapshotted into the submitted attempt; simulate the clock passing that snapshot.
  store.get('examAttempts/' + submitted.attemptId).answerReleaseAt = MockTimestamp.fromMillis(Date.now() - 1000);
  const released = await functions.getMyExamAttemptResult({
    ...auth, data: { attemptId: submitted.attemptId }
  });
  assert.equal(released.answersReleased, true);
  assert.equal(released.questionSnapshot[2].correctIndex, 3);
});

test('Immediate answer release remains the backward-compatible default', async () => {
  seedMixedSession();
  const submitted = await functions.submitExam({
    ...auth,
    data: {
      sessionId: 'session-phase3', answers: [-1, -1, 3],
      responses: [
        { type: 'multiple', selectedIndices: [0, 2] },
        { type: 'numerical', value: '2.50' }, null
      ],
      visited: [true, true, true], marked: [false, false, false]
    }
  });
  assert.equal(submitted.answersReleased, true);
  assert.equal(submitted.answerReleasePolicy, 'immediate');
  assert.equal(submitted.questionSnapshot[2].correctIndex, 3);
});



test('getMyExamAttemptResult verifies active account identity and session-to-attempt linkage', async () => {
  seedMixedSession();
  const attemptId = 'attempt-result-ownership';
  const submittedAt = MockTimestamp.now();
  store.set('examSessions/session-phase3', {
    ...store.get('examSessions/session-phase3'),
    candidateType: 'pmc',
    status: 'submitted',
    attemptId
  });
  store.set('examAttempts/' + attemptId, {
    attemptId, studentUid, sessionId: 'session-phase3', examId: 'exam-phase3',
    candidateType: 'pmc', examTitle: 'Phase 3 Mixed Test', score: 12,
    maxScore: 12, questionSnapshot: [{ correctIndex: 3, text: '2+2?' }],
    submittedAt, answerReleasePolicy: 'immediate'
  });
  const result = await functions.getMyExamAttemptResult({ ...auth, data: { attemptId } });
  assert.equal(result.score, 12);
  assert.equal(result.answersReleased, true);
  assert.equal(result.questionSnapshot[0].correctIndex, 3);

  await assert.rejects(
    functions.getMyExamAttemptResult({ auth: { uid: 'another-student' }, data: { attemptId } }),
    error => error.code === 'permission-denied'
  );

  store.set('examSessions/session-phase3', {
    ...store.get('examSessions/session-phase3'), examId: 'different-exam'
  });
  await assert.rejects(
    functions.getMyExamAttemptResult({ ...auth, data: { attemptId } }),
    error => error.code === 'failed-precondition'
  );
});

test('getMyExamAttemptResult rejects a deactivated PMC account', async () => {
  seedMixedSession();
  const attemptId = 'attempt-result-lifecycle';
  store.set('examSessions/session-phase3', {
    ...store.get('examSessions/session-phase3'),
    status: 'submitted', attemptId, candidateType: 'pmc'
  });
  store.set('examAttempts/' + attemptId, {
    studentUid, sessionId: 'session-phase3', examId: 'exam-phase3',
    candidateType: 'pmc', score: 4, maxScore: 12,
    questionSnapshot: [], answerReleasePolicy: 'immediate'
  });
  store.set('students/' + studentUid, { ...student, lifecycleStatus: 'inactive' });
  await assert.rejects(
    functions.getMyExamAttemptResult({ ...auth, data: { attemptId } }),
    error => error.code === 'permission-denied'
  );
});


test('Legacy PMC history keeps attempts without candidateType and remains reviewable after exam catalogue removal', async () => {
  seedMixedSession();
  const attemptId = 'attempt-legacy-history';
  const submittedAt = MockTimestamp.now();
  store.set('examSessions/session-phase3', {
    ...store.get('examSessions/session-phase3'),
    status: 'submitted',
    attemptId
  });
  store.set('examAttempts/' + attemptId, {
    studentUid,
    sessionId: 'session-phase3',
    examId: 'exam-phase3',
    examTitle: 'Legacy PMC Examination',
    score: 8,
    maxScore: 12,
    percentage: 66.67,
    totalQuestions: 3,
    submittedAt,
    answerReleasePolicy: 'immediate',
    questionSnapshot: [{ text: 'Legacy saved question', correctIndex: 2, explanation: 'Saved explanation' }]
  });

  const history = await functions.getMyPmcExamHistory({ ...auth, data: {} });
  assert.equal(history.attempts.length, 1);
  assert.equal(history.attempts[0].attemptId, attemptId);
  assert.equal(history.attempts[0].examTitle, 'Legacy PMC Examination');

  // The active catalogue entry is no longer present, but the attempt retains
  // its own question snapshot and can still be opened by its owner.
  store.delete('exams/exam-phase3');
  const result = await functions.getMyExamAttemptResult({ ...auth, data: { attemptId } });
  assert.equal(result.attemptId, attemptId);
  assert.equal(result.answersReleased, true);
  assert.equal(result.questionSnapshot[0].correctIndex, 2);
  assert.equal(result.questionSnapshot[0].explanation, 'Saved explanation');
});

test('Legacy PMC history infers candidate type from its linked session and excludes commercial attempts', async () => {
  seedMixedSession();
  const submittedAt = MockTimestamp.now();
  store.set('examSessions/legacy-pmc-session', {
    studentUid, examId: 'exam-phase3', status: 'submitted', attemptId: 'legacy-pmc-attempt'
  });
  store.set('examAttempts/legacy-pmc-attempt', {
    studentUid, sessionId: 'legacy-pmc-session', examId: 'exam-phase3',
    examTitle: 'Legacy PMC', score: 4, submittedAt
  });
  store.set('examSessions/legacy-commercial-session', {
    studentUid, examId: 'exam-phase3', status: 'submitted', attemptId: 'legacy-commercial-attempt',
    candidateType: 'commercial'
  });
  store.set('examAttempts/legacy-commercial-attempt', {
    studentUid, sessionId: 'legacy-commercial-session', examId: 'exam-phase3',
    examTitle: 'Legacy Commercial', score: 12, submittedAt
  });

  const history = await functions.getMyPmcExamHistory({ ...auth, data: {} });
  assert.deepEqual(history.attempts.map(attempt => attempt.attemptId), ['legacy-pmc-attempt']);
});
