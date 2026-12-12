'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

class MockHttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const store = new Map();
let nextExamId = 1;
const serverTimestamp = Object.freeze({ __mockServerTimestamp: true });

class MockDocRef {
  constructor(path) { this.path = path; this.id = path.split('/').pop(); }
  async get() {
    const value = store.get(this.path);
    return { exists: value !== undefined, id: this.id, data: () => value };
  }
}
class MockQuery {
  where() { return this; }
  async get() { return { empty: true, docs: [] }; }
}

const mockDb = {
  doc(path) { return new MockDocRef(path); },
  collection(name) {
    return {
      doc: (id) => new MockDocRef(`${name}/${id || `mock-exam-${nextExamId++}`}`),
      where: () => new MockQuery()
    };
  },
  async runTransaction(callback) {
    const writes = [];
    const tx = {
      get: ref => ref.get(),
      set(ref, value, options = {}) { writes.push({ type: 'set', ref, value, options }); },
      update(ref, value) { writes.push({ type: 'update', ref, value }); }
    };
    const result = await callback(tx);
    for (const write of writes) {
      const previous = store.get(write.ref.path) || {};
      store.set(write.ref.path, write.options?.merge || write.type === 'update'
        ? { ...previous, ...write.value } : write.value);
    }
    return result;
  },
  batch() {
    const writes = [];
    return {
      set(ref, value, options = {}) { writes.push({ ref, value, options }); return this; },
      async commit() {
        for (const { ref, value, options } of writes) {
          const previous = store.get(ref.path) || {};
          store.set(ref.path, options.merge ? { ...previous, ...value } : value);
        }
      }
    };
  }
};

const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'firebase-functions/v2/https') {
    return { onCall: (_options, handler) => handler, onRequest: (_options, handler) => handler, HttpsError: MockHttpsError };
  }
  if (request === 'firebase-admin/app') return { initializeApp() {} };
  if (request === 'firebase-admin/firestore') {
    return {
      getFirestore: () => mockDb,
      Timestamp: { fromDate: (date) => ({ toMillis: () => date.getTime(), toDate: () => date }) },
      FieldValue: { serverTimestamp: () => serverTimestamp }
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const functions = require('../index');
Module._load = originalLoad;

function allRules() {
  return Array.from({ length: 16 }, (_, mask) => ({
    selectedIndices: [0, 1, 2, 3].filter((i) => (mask & (1 << i)) !== 0),
    marks: mask === 0 ? 0 : mask === 5 ? 4 : -1
  }));
}

const admin = { auth: { uid: '6Z7MBdLK3HT4HDlXGiCXmQFron42' } };
const baseData = {
  title: 'V13.3 schema test', targetClass: '10', durationMinutes: 45,
  totalQuestions: 3, subjects: ['Mathematics'], status: 'draft',
  markingScheme: { correct: 4, incorrect: -1, unattempted: 0 },
  attemptsAllowed: 1, questionOrder: 'fixed'
};

function mixedQuestions() {
  return [
    { text: '2+2?', options: ['1', '2', '3', '4'], correctIndex: 3, subject: 'Mathematics' },
    { questionType: 'multiple', text: 'Select primes', options: ['2', '4', '5', '9'], correctIndices: [0, 2], maxMarks: 4, markingRules: { mode: 'custom', allowNegativeScore: true, rules: allRules() }, subject: 'Mathematics' },
    { questionType: 'numerical', text: '5/2?', correctAnswer: '2.5', tolerance: '0.01', numericalMarking: { correct: 4, incorrect: -1, unattempted: 0 }, subject: 'Mathematics' }
  ];
}

test('adminSaveExam stores schema-v2 public questions separately from private answer keys; adminGetExam reloads them', async () => {
  const saved = await functions.adminSaveExam({
    ...admin,
    data: { ...baseData, schemaVersion: 2, questionFormat: 'mixed', questions: mixedQuestions() }
  });
  assert.equal(saved.schemaVersion, 2);
  assert.equal(saved.questionFormat, 'mixed');

  const publicExam = store.get(`exams/${saved.examId}`);
  const privateKey = store.get(`examAnswerKeys/${saved.examId}`);
  assert.equal(publicExam.schemaVersion, 2);
  assert.deepEqual(publicExam.questions.map((q) => q.questionType), ['single', 'multiple', 'numerical']);
  for (const question of publicExam.questions) {
    assert.equal('correctIndex' in question, false);
    assert.equal('correctIndices' in question, false);
    assert.equal('correctAnswer' in question, false);
    assert.equal('tolerance' in question, false);
    assert.equal('markingRules' in question, false);
    assert.equal('explanation' in question, false);
  }
  assert.deepEqual(privateKey.questions[0].correctIndex, 3);
  assert.deepEqual(privateKey.questions[1].correctIndices, [0, 2]);
  assert.equal(privateKey.questions[1].markingRules.rules.length, 16);
  assert.equal(privateKey.questions[2].correctAnswer, '2.5');
  assert.equal(privateKey.questions[2].tolerance, '0.01');

  const loaded = await functions.adminGetExam({ ...admin, data: { examId: saved.examId } });
  assert.equal(loaded.exam.schemaVersion, 2);
  assert.equal(loaded.exam.questions[0].correctIndex, 3);
  assert.deepEqual(loaded.exam.questions[1].correctIndices, [0, 2]);
  assert.equal(loaded.exam.questions[2].tolerance, '0.01');
});

test('schema-v2 mixed single/multiple/numerical examination can be published without pilot flags', async () => {
  const previous = process.env.FUNCTIONS_EMULATOR;
  delete process.env.FUNCTIONS_EMULATOR;
  delete process.env.PMC_ENABLE_TYPED_EXAMS;
  delete process.env.PMC_TYPED_EXAM_TEST_UIDS;
  try {
    const saved = await functions.adminSaveExam({ ...admin, data: { ...baseData, schemaVersion: 2, questionFormat: 'mixed', status: 'published', questions: mixedQuestions() } });
    assert.equal(saved.status, 'published');
    assert.deepEqual(store.get(`exams/${saved.examId}`).questions.map(q => q.questionType), ['single', 'multiple', 'numerical']);
  } finally {
    if (previous !== undefined) process.env.FUNCTIONS_EMULATOR = previous;
  }
});

test('schema-v1 save path remains functional and retains its original public/private shape', async () => {
  const saved = await functions.adminSaveExam({
    ...admin,
    data: {
      ...baseData, schemaVersion: 1, questionFormat: 'mcq', totalQuestions: 1,
      questions: [{ text: '3+3?', options: ['4', '5', '6', '7'], correctIndex: 2 }]
    }
  });
  const publicExam = store.get(`exams/${saved.examId}`);
  const privateKey = store.get(`examAnswerKeys/${saved.examId}`);
  assert.equal(publicExam.schemaVersion, 1);
  assert.equal(publicExam.questions[0].questionType, undefined);
  assert.equal(publicExam.questions[0].correctIndex, undefined);
  assert.equal(privateKey.questions[0].correctIndex, 2);
});

test('adminGetExam remains restricted to the main administrator', async () => {
  await assert.rejects(
    functions.adminGetExam({ auth: { uid: 'not-the-admin' }, data: { examId: 'anything' } }),
    (error) => error.code === 'permission-denied'
  );
});

test('published schema-v2 exam can be edited before the first attempt, then becomes immutable', async () => {
  const question = { text: '1+1?', options: ['1', '2', '3', '4'], correctIndex: 1 };
  const saved = await functions.adminSaveExam({
    ...admin,
    data: { ...baseData, schemaVersion: 2, questionFormat: 'mcq', totalQuestions: 1, status: 'published', questions: [question] }
  });
  await functions.adminSaveExam({
    ...admin,
    data: { ...baseData, title: 'Updated before first attempt', schemaVersion: 2, questionFormat: 'mcq',
      totalQuestions: 1, status: 'published', examId: saved.examId,
      questions: [{ ...question, text: '1+2?' }] }
  });
  assert.equal(store.get(`exams/${saved.examId}`).questions[0].text, '1+2?');
  assert.equal(store.get(`exams/${saved.examId}`).title, 'Updated before first attempt');
  store.set(`exams/${saved.examId}`, { ...store.get(`exams/${saved.examId}`), firstAttemptStartedAt: serverTimestamp });
  await assert.rejects(
    functions.adminSaveExam({
      ...admin,
      data: { ...baseData, schemaVersion: 2, questionFormat: 'mcq', totalQuestions: 1, status: 'published', examId: saved.examId,
        questions: [{ ...question, text: 'Changed after attempt start' }] }
    }),
    (error) => error.code === 'failed-precondition' && /already started or attempted/.test(error.message)
  );
  assert.equal(store.get(`exams/${saved.examId}`).questions[0].text, '1+2?');
});
