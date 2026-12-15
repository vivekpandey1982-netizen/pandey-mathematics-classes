const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const crypto = require('node:crypto');
const { verifyCheckoutSignature, verifyWebhookSignature, razorpayRequest } = require('./razorpay');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp, FieldValue } = require('firebase-admin/firestore');
const { prepareV2ExamQuestions, assertV2PublishCompatibility } = require('./cbt-exam-publisher');
const { requireVerifiedCommercialIdentity } = require('./commercial-identity');
const {
  QuestionValidationError,
  normalizeTypedResponses,
  validateLegacyAnswersForQuestions,
  validateAndNormalizeQuestion,
  gradeQuestionResponse
} = require('./cbt-question-engine');

initializeApp();
const db = getFirestore();
const ADMIN_UID = '6Z7MBdLK3HT4HDlXGiCXmQFron42';
const REGION = 'asia-south2';
const RAZORPAY_KEY_ID = defineSecret('RAZORPAY_KEY_ID');
const RAZORPAY_KEY_SECRET = defineSecret('RAZORPAY_KEY_SECRET');
const RAZORPAY_WEBHOOK_SECRET = defineSecret('RAZORPAY_WEBHOOK_SECRET');
const MAX_SERIES_PRICE_PAISE = 10000000; // INR 100,000

function requireAuth(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Please sign in first.');
  return request.auth.uid;
}
function requireAdmin(request) {
  const uid = requireAuth(request);
  if (uid !== ADMIN_UID) throw new HttpsError('permission-denied', 'Administrator access required.');
  return uid;
}
function isStudentLifecycleActive(student) {
  return !student?.lifecycleStatus || student.lifecycleStatus === 'active';
}
async function requireApprovedStudent(uid) {
  const snap = await db.doc('students/' + uid).get();
  if (!snap.exists || snap.data().status !== 'approved' || !isStudentLifecycleActive(snap.data())) {
    throw new HttpsError('permission-denied', 'Your student account is not active. Please contact the institute.');
  }
  return snap.data();
}

async function resolveExamCandidate(request) {
  // Resolve authentication only. The requested exam and stored session decide
  // which independently valid profile is used for authorization.
  return { uid: requireAuth(request) };
}

function isPmcExamIdentity(profile) {
  return Boolean(profile && profile.status === 'approved' && isStudentLifecycleActive(profile));
}

function isCommercialExamIdentity(request, uid, profile) {
  if (!profile || profile.accountStatus !== 'active') return false;
  try {
    const identity = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, profile.email || undefined);
    return identity.uid === uid;
  } catch (_) {
    return false;
  }
}

async function assertSessionIdentity(request, uid, session, tx) {
  const type = session.candidateType || 'pmc';
  if (type === 'commercial') {
    const ref = db.doc('commercialStudents/' + uid);
    const snap = tx ? await tx.get(ref) : await ref.get();
    if (!snap.exists || !isCommercialExamIdentity(request, uid, snap.data())) {
      throw new HttpsError('permission-denied', 'This commercial examination session is not active for your account.');
    }
    return { candidateType: 'commercial', profile: snap.data() };
  }
  if (type === 'pmc') {
    const ref = db.doc('students/' + uid);
    const snap = tx ? await tx.get(ref) : await ref.get();
    if (!snap.exists || !isPmcExamIdentity(snap.data())) {
      throw new HttpsError('permission-denied', 'Your student account is not active.');
    }
    if (session.studentClass != null && String(snap.data().class) !== String(session.studentClass)) {
      throw new HttpsError('permission-denied', 'This session does not belong to your account class.');
    }
    return { candidateType: 'pmc', profile: snap.data() };
  }
  throw new HttpsError('permission-denied', 'This examination session has an invalid account type.');
}

function normalizeAnswerReleasePolicy(value) {
  const policy = value == null || value === '' ? 'immediate' : String(value);
  if (!['immediate', 'after_scheduled_end', 'admin_manual'].includes(policy)) {
    throw new HttpsError('invalid-argument', 'Choose a valid answer and explanation release policy.');
  }
  return policy;
}

function isAttemptAnswerReviewReleased(attempt, exam, now = Timestamp.now()) {
  if (exam?.answersReleased === true) return true;
  const policy = ['immediate', 'after_scheduled_end', 'admin_manual'].includes(attempt?.answerReleasePolicy)
    ? attempt.answerReleasePolicy
    : (['immediate', 'after_scheduled_end', 'admin_manual'].includes(exam?.answerReleasePolicy)
      ? exam.answerReleasePolicy : 'immediate');
  if (policy === 'immediate') return true;
  if (policy === 'admin_manual') return false;
  const releaseAt = attempt?.answerReleaseAt || exam?.scheduledEnd;
  const releaseMillis = releaseAt?.toMillis?.()
    ?? (releaseAt instanceof Date ? releaseAt.getTime()
      : (Number.isFinite(Number(releaseAt?.ms)) ? Number(releaseAt.ms) : Number(releaseAt)));
  return Number.isFinite(releaseMillis) && now.toMillis() >= releaseMillis;
}

function studentFacingAttempt(attempt, exam, now = Timestamp.now()) {
  const policy = ['immediate', 'after_scheduled_end', 'admin_manual'].includes(attempt?.answerReleasePolicy)
    ? attempt.answerReleasePolicy
    : (['immediate', 'after_scheduled_end', 'admin_manual'].includes(exam?.answerReleasePolicy)
      ? exam.answerReleasePolicy : 'immediate');
  const answersReleased = isAttemptAnswerReviewReleased(attempt, exam, now);
  const response = { ...attempt, answerReleasePolicy: policy, answersReleased };
  if (answersReleased) return response;
  response.questionSnapshot = (Array.isArray(attempt.questionSnapshot) ? attempt.questionSnapshot : []).map(question => {
    const { correctIndex, correctIndices, correctAnswer, tolerance, explanation, ...studentQuestion } = question || {};
    return studentQuestion;
  });
  return response;
}

async function hasCommercialExamEntitlementInTransaction(tx, uid, examId) {
  const entitlementQuery = db.collection('commercialEntitlements')
    .where('uid', '==', uid).where('status', '==', 'active');
  const entitlementSnap = await tx.get(entitlementQuery);
  const legacySeriesIds = new Set();
  for (const doc of entitlementSnap.docs) {
    const entitlement = doc.data();
    // New purchases retain the exact mapped tests included at purchase time.
    if (Array.isArray(entitlement.testsSnapshot)) {
      if (entitlement.testsSnapshot.some(item => String(item.examId || '') === String(examId))) return true;
      continue;
    }
    // Backward compatibility for entitlements created before purchase snapshots.
    const seriesId = String(entitlement.seriesId || '');
    if (seriesId) legacySeriesIds.add(seriesId);
  }
  const seriesSnaps = await Promise.all([...legacySeriesIds].map(seriesId => tx.get(db.doc('testSeries/' + seriesId))));
  return seriesSnaps.some(snapshot => snapshot.exists
    && Array.isArray(snapshot.data().tests)
    && snapshot.data().tests.some(item => String(item.examId || '') === String(examId)));
}

function asDate(value, fieldName) {
  if (value == null || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new HttpsError('invalid-argument', `Invalid ${fieldName}.`);
  return Timestamp.fromDate(d);
}
function shuffleOrder(length) {
  const order = Array.from({ length }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}
function validateQuestions(questions, totalQuestions, subjects) {
  if (!Array.isArray(questions) || questions.length !== totalQuestions || questions.length < 1 || questions.length > 300) {
    throw new HttpsError('invalid-argument', 'Add exactly the configured number of questions (maximum 300).');
  }
  questions.forEach((q, i) => {
    if (!q || typeof q.text !== 'string' || !q.text.trim()) throw new HttpsError('invalid-argument', `Question ${i + 1} has no question text.`);
    if (!Array.isArray(q.options) || q.options.length !== 4 || q.options.some(x => typeof x !== 'string' || !x.trim())) {
      throw new HttpsError('invalid-argument', `Question ${i + 1} must have four non-empty MCQ options.`);
    }
    if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex > 3) {
      throw new HttpsError('invalid-argument', `Question ${i + 1} has an invalid correct option.`);
    }
    if (q.subject && !subjects.includes(String(q.subject))) {
      throw new HttpsError('invalid-argument', `Question ${i + 1} uses a subject that was not selected for this exam.`);
    }
  });
}

// Admin-only roster lookup for the Secure CBT assignment picker. Returns only
// the minimum student fields required by the exam administrator.
exports.adminListExamStudents = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const targetClass = String(request.data?.targetClass || '').trim();
  if (!/^(6|7|8|9|10|11|12)$/.test(targetClass)) {
    throw new HttpsError('invalid-argument', 'Choose a valid class from 6 to 12.');
  }
  const snapshot = await db.collection('students')
    .where('class', '==', targetClass)
    .where('status', '==', 'approved')
    .get();
  const students = snapshot.docs
    .map(doc => ({ uid: doc.id, name: String(doc.data().name || 'Student'),
      email: String(doc.data().email || ''), class: targetClass,
      lifecycleStatus: String(doc.data().lifecycleStatus || 'active') }))
    .filter(student => student.lifecycleStatus === 'active')
    .sort((a, b) => a.name.localeCompare(b.name));
  return { students };
});

function normalizeExamAssignment(data, targetClass) {
  const mode = data.assignmentMode === 'selected' ? 'selected' : 'class';
  if (mode === 'class') return { assignmentMode: 'class', assignedStudentUids: [] };
  const ids = [...new Set(Array.isArray(data.assignedStudentUids)
    ? data.assignedStudentUids.map(value => String(value).trim()).filter(Boolean) : [])];
  if (!ids.length || ids.length > 500) {
    throw new HttpsError('invalid-argument', 'Select between 1 and 500 students for this examination.');
  }
  return { assignmentMode: 'selected', assignedStudentUids: ids };
}

async function validateExamAssignment(assignment, targetClass) {
  if (assignment.assignmentMode !== 'selected') return;
  const docs = await Promise.all(assignment.assignedStudentUids.map(uid => db.doc(`students/${uid}`).get()));
  const invalid = docs.some(doc => !doc.exists || doc.data().status !== 'approved'
    || !isStudentLifecycleActive(doc.data()) || String(doc.data().class) !== targetClass);
  if (invalid) throw new HttpsError('failed-precondition',
    'Every selected student must be approved, active and enrolled in the examination class.');
}

// Admin-only callable: saves public questions separately from the private answer key.
exports.adminSaveExam = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const d = request.data || {};
  const title = String(d.title || '').trim();
  const targetClass = String(d.targetClass || '').trim();
  const durationMinutes = Number(d.durationMinutes);
  const totalQuestions = Number(d.totalQuestions);
  const subjects = Array.isArray(d.subjects) ? d.subjects.map(String) : [];
  const marking = d.markingScheme || {};
  const accessType = ['pmc', 'commercial', 'both'].includes(d.accessType) ? d.accessType : 'pmc';
  if (!title || !targetClass || !Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 600) {
    throw new HttpsError('invalid-argument', 'Exam title, target class and valid duration are required.');
  }
  if (!Number.isInteger(totalQuestions) || totalQuestions < 1 || totalQuestions > 300 || !subjects.length) {
    throw new HttpsError('invalid-argument', 'Select subjects and a valid question count.');
  }
  if (d.schemaVersion !== undefined && d.schemaVersion !== 1 && d.schemaVersion !== 2) {
    throw new HttpsError('invalid-argument', 'Unsupported examination schema version.');
  }

  // Schema V2 publishing is additive. Schema V1 continues through the original
  // code path below without changing its validation or stored representation.
  if (d.schemaVersion === 2) {
    let prepared;
    try {
      prepared = prepareV2ExamQuestions({
        questions: d.questions,
        totalQuestions,
        subjects,
        questionFormat: d.questionFormat
      });
    } catch (error) {
      if (error instanceof QuestionValidationError) {
        throw new HttpsError('invalid-argument', error.message);
      }
      throw error;
    }

    const correct = Number(marking.correct ?? 4);
    const incorrect = Number(marking.incorrect ?? -1);
    const unattempted = Number(marking.unattempted ?? 0);
    if (![correct, incorrect, unattempted].every(Number.isFinite) || correct <= 0 || incorrect > 0 || unattempted !== 0) {
      throw new HttpsError('invalid-argument', 'The general marking scheme must award positive marks for correct single-MCQ answers, zero or negative marks for incorrect answers, and zero for unattempted answers.');
    }

    const status = ['draft', 'published', 'inactive'].includes(d.status) ? d.status : 'draft';
    try {
      assertV2PublishCompatibility(prepared, status, {
        allowTypedInEmulator: process.env.FUNCTIONS_EMULATOR === 'true',
        allowTypedInProduction: true
      });
    } catch (error) {
      if (error instanceof QuestionValidationError) {
        throw new HttpsError('failed-precondition', error.message);
      }
      throw error;
    }
    const startAt = asDate(d.scheduledStart, 'scheduled start');
    const endAt = asDate(d.scheduledEnd, 'scheduled end');
    const answerReleasePolicy = normalizeAnswerReleasePolicy(d.answerReleasePolicy);
    if (d.status === 'published' && answerReleasePolicy === 'after_scheduled_end' && !endAt) {
      throw new HttpsError('invalid-argument', 'A scheduled closing time is required for delayed answer release.');
    }
    if (startAt && endAt && endAt.toMillis() <= startAt.toMillis()) {
      throw new HttpsError('invalid-argument', 'Exam end must be later than exam start.');
    }
    const attemptsAllowed = d.attemptsAllowed === 'unlimited' ? 'unlimited' : Number(d.attemptsAllowed || 1);
    if (attemptsAllowed !== 'unlimited' && (!Number.isInteger(attemptsAllowed) || attemptsAllowed < 1 || attemptsAllowed > 20)) {
      throw new HttpsError('invalid-argument', 'Attempts allowed must be between 1 and 20, or unlimited.');
    }

    const examRef = d.examId ? db.doc(`exams/${String(d.examId)}`) : db.collection('exams').doc();
    const assignment = accessType === 'commercial'
      ? { assignmentMode: 'class', assignedStudentUids: [] }
      : normalizeExamAssignment(d, targetClass);
    await validateExamAssignment(assignment, targetClass);
    const publicData = {
      ...assignment,
      schemaVersion: 2,
      quizMode: 'exam',
      title,
      targetClass,
      accessType,
      examType: String(d.examType || 'coaching-test'),
      questionFormat: prepared.questionFormat,
      subjects,
      durationMinutes,
      totalQuestions,
      markingScheme: { correct, incorrect, unattempted },
      attemptsAllowed,
      questionOrder: d.questionOrder === 'shuffle' ? 'shuffle' : 'fixed',
      answerReleasePolicy,
      instructions: String(d.instructions || ''),
      status,
      active: status === 'published',
      scheduledStart: startAt,
      scheduledEnd: endAt,
      questions: prepared.publicQuestions,
      updatedAt: FieldValue.serverTimestamp(),
      ...(d.examId ? {} : { createdAt: FieldValue.serverTimestamp() })
    };

    const keyRef = db.doc(`examAnswerKeys/${examRef.id}`);
    await db.runTransaction(async tx => {
      const attemptsQuery = db.collection('examAttempts').where('examId', '==', examRef.id);
      const sessionsQuery = db.collection('examSessions').where('examId', '==', examRef.id);
      const [existingSnap, existingKeySnap, attemptsSnap, sessionsSnap] = await Promise.all([
        tx.get(examRef), tx.get(keyRef), tx.get(attemptsQuery), tx.get(sessionsQuery)
      ]);
      if (existingSnap.exists) {
        const existing = existingSnap.data();
        const wasPublished = Boolean(existing.publishedAt) || existing.status === 'published';
        const hasStarted = Boolean(existing.firstAttemptStartedAt)
          || !attemptsSnap.empty || !sessionsSnap.empty;
        if (wasPublished && hasStarted) {
          const sameDate = (a, b) => (a?.toMillis?.() ?? null) === (b?.toMillis?.() ?? null);
          const immutableUnchanged =
            existing.schemaVersion === 2 &&
            existing.title === publicData.title &&
            existing.targetClass === publicData.targetClass &&
            (['pmc','commercial','both'].includes(existing.accessType) ? existing.accessType : 'pmc') === publicData.accessType &&
            (existing.assignmentMode || 'class') === publicData.assignmentMode &&
            JSON.stringify(existing.assignedStudentUids || []) === JSON.stringify(publicData.assignedStudentUids) &&
            existing.examType === publicData.examType &&
            existing.questionFormat === publicData.questionFormat &&
            JSON.stringify(existing.subjects || []) === JSON.stringify(publicData.subjects) &&
            existing.durationMinutes === publicData.durationMinutes &&
            existing.totalQuestions === publicData.totalQuestions &&
            JSON.stringify(existing.markingScheme || {}) === JSON.stringify(publicData.markingScheme) &&
            existing.attemptsAllowed === publicData.attemptsAllowed &&
            existing.questionOrder === publicData.questionOrder &&
            (existing.answerReleasePolicy || 'immediate') === publicData.answerReleasePolicy &&
            existing.instructions === publicData.instructions &&
            sameDate(existing.scheduledStart, publicData.scheduledStart) &&
            sameDate(existing.scheduledEnd, publicData.scheduledEnd) &&
            JSON.stringify(existing.questions || []) === JSON.stringify(publicData.questions) &&
            JSON.stringify(existingKeySnap.data()?.questions || []) === JSON.stringify(prepared.privateQuestions);
          if (!immutableUnchanged) {
            throw new HttpsError('failed-precondition', 'A student has already started or attempted this examination. Its paper, timing, assignment and marking scheme are locked.');
          }
        }
        if (existing.publishedAt) publicData.publishedAt = existing.publishedAt;
      }
      if (status === 'published' && !publicData.publishedAt) {
        publicData.publishedAt = FieldValue.serverTimestamp();
      }
      tx.set(examRef, publicData, { merge: true });
      tx.set(keyRef, {
        examId: examRef.id, schemaVersion: 2,
        questions: prepared.privateQuestions,
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
    });
    return { examId: examRef.id, status, schemaVersion: 2, questionFormat: prepared.questionFormat };
  }

  if (d.questionFormat && d.questionFormat !== 'mcq') {
    throw new HttpsError('failed-precondition', 'This CBT release supports single-correct MCQs only. Numerical and mixed formats are not enabled yet.');
  }
  validateQuestions(d.questions, totalQuestions, subjects);
  const correct = Number(marking.correct);
  const incorrect = Number(marking.incorrect);
  const unattempted = Number(marking.unattempted ?? 0);
  if (![correct, incorrect, unattempted].every(Number.isFinite) || correct <= 0 || incorrect > 0 || unattempted > 0) {
    throw new HttpsError('invalid-argument', 'Marking scheme must award positive marks for a correct answer and zero or negative marks for incorrect or unattempted answers.');
  }
  const status = ['draft', 'published', 'inactive'].includes(d.status) ? d.status : 'draft';
  const startAt = asDate(d.scheduledStart, 'scheduled start');
  const endAt = asDate(d.scheduledEnd, 'scheduled end');
  const answerReleasePolicy = normalizeAnswerReleasePolicy(d.answerReleasePolicy);
  if (d.status === 'published' && answerReleasePolicy === 'after_scheduled_end' && !endAt) {
    throw new HttpsError('invalid-argument', 'A scheduled closing time is required for delayed answer release.');
  }
  if (startAt && endAt && endAt.toMillis() <= startAt.toMillis()) {
    throw new HttpsError('invalid-argument', 'Exam end must be later than exam start.');
  }
  const attemptsAllowed = d.attemptsAllowed === 'unlimited' ? 'unlimited' : Number(d.attemptsAllowed || 1);
  if (attemptsAllowed !== 'unlimited' && (!Number.isInteger(attemptsAllowed) || attemptsAllowed < 1 || attemptsAllowed > 20)) {
    throw new HttpsError('invalid-argument', 'Attempts allowed must be between 1 and 20, or unlimited.');
  }

  const examRef = d.examId ? db.doc(`exams/${String(d.examId)}`) : db.collection('exams').doc();
  const publicQuestions = d.questions.map((q, index) => ({
    questionId: `q${index + 1}`,
    text: q.text.trim(),
    options: q.options.map(x => x.trim()),
    subject: String(q.subject || subjects[0] || 'Mathematics')
  }));
  const privateQuestions = d.questions.map(q => ({
    correctIndex: Number(q.correctIndex),
    explanation: String(q.explanation || '')
  }));
  const assignment = accessType === 'commercial'
    ? { assignmentMode: 'class', assignedStudentUids: [] }
    : normalizeExamAssignment(d, targetClass);
  await validateExamAssignment(assignment, targetClass);
  const publicData = {
    ...assignment,
    schemaVersion: 1,
    quizMode: 'exam',
    title,
    targetClass,
    accessType,
    examType: String(d.examType || 'coaching-test'),
    questionFormat: 'mcq',
    subjects,
    durationMinutes,
    totalQuestions,
    markingScheme: { correct, incorrect, unattempted },
    attemptsAllowed,
    questionOrder: d.questionOrder === 'shuffle' ? 'shuffle' : 'fixed',
    answerReleasePolicy,
    instructions: String(d.instructions || ''),
    status,
    active: status === 'published',
    scheduledStart: startAt,
    scheduledEnd: endAt,
    questions: publicQuestions,
    updatedAt: FieldValue.serverTimestamp(),
    ...(d.examId ? {} : { createdAt: FieldValue.serverTimestamp() })
  };
  // Once an exam has been published, freeze its question/answer structure.
  // Admins may change its status (for example, deactivate it), but must create
  // a new exam rather than silently changing an exam that students may have started.
  const existingExamSnap = await examRef.get();
  if (existingExamSnap.exists) {
    const existing = existingExamSnap.data();
    const wasPublished = Boolean(existing.publishedAt) || existing.status === 'published';
    if (wasPublished) {
      const sameDate = (a, b) => (a?.toMillis?.() ?? null) === (b?.toMillis?.() ?? null);
      const immutableUnchanged =
        existing.title === publicData.title &&
        existing.targetClass === publicData.targetClass &&
        (['pmc','commercial','both'].includes(existing.accessType) ? existing.accessType : 'pmc') === publicData.accessType &&
        (existing.assignmentMode || 'class') === publicData.assignmentMode &&
        JSON.stringify(existing.assignedStudentUids || []) === JSON.stringify(publicData.assignedStudentUids) &&
        existing.examType === publicData.examType &&
        existing.questionFormat === publicData.questionFormat &&
        JSON.stringify(existing.subjects || []) === JSON.stringify(publicData.subjects) &&
        existing.durationMinutes === publicData.durationMinutes &&
        existing.totalQuestions === publicData.totalQuestions &&
        JSON.stringify(existing.markingScheme || {}) === JSON.stringify(publicData.markingScheme) &&
        existing.attemptsAllowed === publicData.attemptsAllowed &&
        existing.questionOrder === publicData.questionOrder &&
        (existing.answerReleasePolicy || 'immediate') === publicData.answerReleasePolicy &&
        existing.instructions === publicData.instructions &&
        sameDate(existing.scheduledStart, publicData.scheduledStart) &&
        sameDate(existing.scheduledEnd, publicData.scheduledEnd) &&
        JSON.stringify(existing.questions || []) === JSON.stringify(publicData.questions) &&
        JSON.stringify((await db.doc(`examAnswerKeys/${examRef.id}`).get()).data()?.questions || []) === JSON.stringify(privateQuestions);
      if (!immutableUnchanged) {
        throw new HttpsError('failed-precondition', 'A published examination is locked. Create a new examination to change its questions, answers, timing or marking scheme.');
      }
    }
  }
  if (status === 'published' && !d.examId) publicData.publishedAt = FieldValue.serverTimestamp();
  if (status === 'published' && d.examId) {
    const oldExam = existingExamSnap.exists ? existingExamSnap.data() : {};
    if (!oldExam.publishedAt) publicData.publishedAt = FieldValue.serverTimestamp();
  }

  const batch = db.batch();
  batch.set(examRef, publicData, { merge: true });
  batch.set(db.doc(`examAnswerKeys/${examRef.id}`), {
    examId: examRef.id,
    questions: privateQuestions,
    updatedAt: FieldValue.serverTimestamp()
  });
  await batch.commit();
  return { examId: examRef.id, status };
});

exports.adminGetExam = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const examId = String(request.data?.examId || '');
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  const [examSnap, keySnap] = await Promise.all([
    db.doc(`exams/${examId}`).get(), db.doc(`examAnswerKeys/${examId}`).get()
  ]);
  if (!examSnap.exists || !keySnap.exists) throw new HttpsError('not-found', 'Exam or answer key not found.');
  const exam = examSnap.data();
  const keyQuestions = keySnap.data().questions || [];
  const isV2 = exam.schemaVersion === 2;
  return {
    exam: {
      schemaVersion: Number(exam.schemaVersion) || 1,
      title: exam.title, targetClass: exam.targetClass, accessType: ['pmc','commercial','both'].includes(exam.accessType) ? exam.accessType : 'pmc', examType: exam.examType,
      questionFormat: exam.questionFormat, subjects: exam.subjects, durationMinutes: exam.durationMinutes,
      totalQuestions: exam.totalQuestions, markingScheme: exam.markingScheme,
      attemptsAllowed: exam.attemptsAllowed, questionOrder: exam.questionOrder,
      answerReleasePolicy: ['immediate','after_scheduled_end','admin_manual'].includes(exam.answerReleasePolicy) ? exam.answerReleasePolicy : 'immediate',
      answersReleased: exam.answersReleased === true,
      instructions: exam.instructions, status: exam.status,
      scheduledStart: exam.scheduledStart?.toDate?.()?.toISOString?.() || null,
      scheduledEnd: exam.scheduledEnd?.toDate?.()?.toISOString?.() || null,
      questions: (exam.questions || []).map((q, index) => {
        const privateQuestion = keyQuestions[index] || {};
        if (isV2) return { ...q, ...privateQuestion };
        return {
          ...q, correctIndex: Number(privateQuestion.correctIndex ?? 0),
          explanation: String(privateQuestion.explanation || '')
        };
      })
    }
  };
});

// Admin-only, atomic and audited student-availability control for one or more published Secure CBTs.
// Hiding changes only availability metadata; exam questions, answer keys, sessions and attempts are preserved.
exports.adminSetExamAvailability = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const examIdsInput = request.data?.examIds;
  const action = String(request.data?.action || '').trim();
  if (!Array.isArray(examIdsInput) || examIdsInput.length < 1 || examIdsInput.length > 200) {
    throw new HttpsError('invalid-argument', 'Select between 1 and 200 examinations.');
  }
  if (examIdsInput.some((id) => typeof id !== 'string' || !id.trim() || id.trim().length > 128)) {
    throw new HttpsError('invalid-argument', 'Every examination ID must be a valid string.');
  }
  const examIds = examIdsInput.map((id) => id.trim());
  if (new Set(examIds).size !== examIds.length) {
    throw new HttpsError('invalid-argument', 'An examination may be selected only once.');
  }
  if (!['hide', 'restore', 'close', 'reopen'].includes(action)) {
    throw new HttpsError('invalid-argument', 'Choose hide, restore, close or reopen.');
  }
  const suppliedReason = String(request.data?.reason || '').trim();
  if (suppliedReason.length > 250) {
    throw new HttpsError('invalid-argument', 'The reason must not exceed 250 characters.');
  }
  const reason = suppliedReason || ({
    hide: 'Hidden from student access by administrator',
    restore: 'Restored for student access by administrator',
    close: 'Closed to new attempts by administrator',
    reopen: 'Reopened for new attempts by administrator'
  }[action]);
  const refs = examIds.map((id) => db.doc(`exams/${id}`));
  const auditRef = db.collection('examAvailabilityAuditLogs').doc();
  const now = Timestamp.now();

  return db.runTransaction(async (tx) => {
    const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
    const changes = snapshots.map((snapshot, index) => {
      if (!snapshot.exists) {
        throw new HttpsError('not-found', `Examination ${examIds[index]} was not found. No examinations were changed.`);
      }
      const exam = snapshot.data();
      if (action === 'hide') {
        if (exam.status !== 'published' || exam.studentHidden === true) {
          throw new HttpsError('failed-precondition',
            `"${String(exam.title || examIds[index])}" is not currently available to students. No examinations were changed.`);
        }
        return {
          ref: refs[index], examId: examIds[index], title: String(exam.title || 'Secure Examination'),
          targetClass: String(exam.targetClass || ''), fromStatus: exam.status, toStatus: 'inactive',
          update: {
            status: 'inactive', active: false, studentHidden: true,
            studentHiddenPreviousStatus: 'published', studentHiddenAt: now, studentHiddenBy: adminUid,
            studentAvailabilityUpdatedAt: now, studentAvailabilityUpdatedBy: adminUid,
            updatedAt: now
          }
        };
      }

      if (action === 'close') {
        if (exam.status !== 'published' || exam.studentHidden === true || exam.manuallyClosed === true) {
          throw new HttpsError('failed-precondition',
            '"' + String(exam.title || examIds[index]) + '" is not an open published examination. No examinations were changed.');
        }
        return {
          ref: refs[index], examId: examIds[index], title: String(exam.title || 'Secure Examination'),
          targetClass: String(exam.targetClass || ''), fromStatus: 'published', toStatus: 'closed',
          update: { manuallyClosed: true, manuallyClosedAt: now, manuallyClosedBy: adminUid,
            studentAvailabilityUpdatedAt: now, studentAvailabilityUpdatedBy: adminUid, updatedAt: now }
        };
      }

      if (action === 'reopen') {
        if (exam.status !== 'published' || exam.studentHidden === true || exam.manuallyClosed !== true) {
          throw new HttpsError('failed-precondition',
            '"' + String(exam.title || examIds[index]) + '" is not a manually closed published examination. No examinations were changed.');
        }
        return {
          ref: refs[index], examId: examIds[index], title: String(exam.title || 'Secure Examination'),
          targetClass: String(exam.targetClass || ''), fromStatus: 'closed', toStatus: 'published',
          update: { manuallyClosed: false, manuallyReopenedAt: now, manuallyReopenedBy: adminUid,
            studentAvailabilityUpdatedAt: now, studentAvailabilityUpdatedBy: adminUid, updatedAt: now }
        };
      }

      if (exam.status !== 'inactive' || exam.studentHidden !== true ||
          exam.studentHiddenPreviousStatus !== 'published') {
        throw new HttpsError('failed-precondition',
          `"${String(exam.title || examIds[index])}" was not hidden by this availability control. No examinations were changed.`);
      }
      return {
        ref: refs[index], examId: examIds[index], title: String(exam.title || 'Secure Examination'),
        targetClass: String(exam.targetClass || ''), fromStatus: exam.status, toStatus: 'published',
        update: {
          status: 'published', active: true, studentHidden: false,
          studentRestoredAt: now, studentRestoredBy: adminUid,
          studentAvailabilityUpdatedAt: now, studentAvailabilityUpdatedBy: adminUid,
          updatedAt: now
        }
      };
    });

    changes.forEach((change) => tx.update(change.ref, change.update));
    tx.create(auditRef, {
      action, reason, actorUid: adminUid, actorEmail: request.auth?.token?.email || null,
      changedAt: now, examCount: changes.length,
      exams: changes.map(({ examId, title, targetClass, fromStatus, toStatus }) => ({
        examId, title, targetClass, fromStatus, toStatus
      }))
    });
    return { auditId: auditRef.id, action, changedCount: changes.length };
  });
});


// Admin-only, audited student lifecycle management. This never erases academic records.
exports.adminSetStudentLifecycle = onCall({ region: REGION }, async (request) => {
  const actorUid = requireAdmin(request);
  const studentUid = String(request.data?.studentUid || '').trim();
  const action = String(request.data?.action || '').trim();
  const reason = String(request.data?.reason || '').trim();
  const confirmEmail = String(request.data?.confirmEmail || '').trim().toLowerCase();
  if (!studentUid || studentUid.length > 128) throw new HttpsError('invalid-argument', 'A valid student account is required.');
  if (!['deactivate', 'reactivate', 'archive', 'request_permanent_delete'].includes(action)) {
    throw new HttpsError('invalid-argument', 'Choose deactivate, reactivate, archive or request_permanent_delete.');
  }
  if (reason.length < 5 || reason.length > 500) throw new HttpsError('invalid-argument', 'Provide a reason between 5 and 500 characters.');
  const studentRef = db.doc('students/' + studentUid);
  const auditRef = db.collection('studentLifecycleAuditLogs').doc();
  const now = Timestamp.now();
  return db.runTransaction(async tx => {
    const studentSnap = await tx.get(studentRef);
    if (!studentSnap.exists) throw new HttpsError('not-found', 'Student profile not found.');
    const student = studentSnap.data();
    if (student.status !== 'approved') throw new HttpsError('failed-precondition', 'Only approved student profiles can use lifecycle actions.');
    const current = student.lifecycleStatus || 'active';
    if (action === 'deactivate' && current !== 'active') throw new HttpsError('failed-precondition', 'Only an active student can be deactivated.');
    if (action === 'archive' && current !== 'inactive') throw new HttpsError('failed-precondition', 'Deactivate the student before archiving the profile.');
    if (action === 'request_permanent_delete') {
      if (!['inactive', 'archived'].includes(current)) throw new HttpsError('failed-precondition', 'Deactivate or archive the student before requesting permanent deletion.');
      if (confirmEmail !== String(student.email || '').trim().toLowerCase()) throw new HttpsError('failed-precondition', 'The student email confirmation did not match.');
    }
    if (action === 'reactivate' && current === 'active') throw new HttpsError('failed-precondition', 'This student is already active.');
    if (action !== 'reactivate') {
      const sessions = await tx.get(db.collection('examSessions').where('studentUid', '==', studentUid));
      if (sessions.docs.some(doc => doc.data()?.status === 'in_progress')) {
        throw new HttpsError('failed-precondition', 'This student has an examination in progress. Let the student finish or submit it before changing account access.');
      }
    }
    const nextLifecycle = ({ deactivate: 'inactive', reactivate: 'active', archive: 'archived', request_permanent_delete: 'deletion_requested' })[action];
    const update = {
      lifecycleStatus: nextLifecycle, lifecycleUpdatedAt: now, lifecycleUpdatedBy: actorUid,
      lifecycleReason: reason, updatedAt: FieldValue.serverTimestamp()
    };
    if (action === 'request_permanent_delete') {
      update.deletionRequestedAt = now; update.deletionRequestedBy = actorUid; update.deletionRequestReason = reason;
    }
    if (action === 'reactivate') {
      update.deletionRequestedAt = FieldValue.delete(); update.deletionRequestedBy = FieldValue.delete(); update.deletionRequestReason = FieldValue.delete();
    }
    tx.update(studentRef, update);
    tx.create(auditRef, {
      action, studentUid, studentName: String(student.name || ''), studentEmail: String(student.email || ''),
      reason, actorUid, actorEmail: request.auth?.token?.email || null, occurredAt: now
    });
    const messages = {
      deactivate: 'Student deactivated. Login and learning access are blocked; academic history is preserved.',
      reactivate: 'Student reactivated. Existing academic history is preserved.',
      archive: 'Student archived. Login is blocked and academic history remains available to Admin.',
      request_permanent_delete: 'Permanent-deletion request recorded. Access is blocked, but no records have been erased; retention review is required before final deletion.'
    };
    return { studentUid, lifecycleStatus: nextLifecycle, auditId: auditRef.id, message: messages[action] };
  });
});

// Student resume endpoint: finds the student's existing active session without creating a new attempt.
exports.getActiveExamSession = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const participationSnap = await db.collection('examParticipation').where('studentUid', '==', uid).get();
  const activeIds = [...new Set(participationSnap.docs.map(d => d.data().activeSessionId).filter(Boolean).map(String))];
  if (!activeIds.length) return { active: false };
  const sessionSnaps = await Promise.all(activeIds.map(id => db.doc('examSessions/' + id).get()));
  const candidates = sessionSnaps.filter(s => s.exists && s.data().studentUid === uid && s.data().status === 'in_progress')
    .sort((a, b) => b.data().startedAt.toMillis() - a.data().startedAt.toMillis());
  if (!candidates.length) return { active: false };
  if (candidates.length > 1) throw new HttpsError('failed-precondition', 'More than one active Secure CBT session was found. Contact the institute before continuing.');
  const sessionSnap = candidates[0];
  const session = sessionSnap.data();
  const identity = await assertSessionIdentity(request, uid, session);
  const examSnap = await db.doc('exams/' + session.examId).get();
  if (!examSnap.exists) throw new HttpsError('not-found', 'The examination for your active session is unavailable. Contact the institute.');
  const exam = examSnap.data();
  const questions = (session.questionOrder || []).map(i => exam.questions[i]);
  if (!questions.length || questions.some(q => !q)) throw new HttpsError('failed-precondition', 'The saved examination questions are incomplete. Contact the institute.');
  const profile = identity.profile;
  return {
    active: true, examId: session.examId, examTitle: session.examTitle,
    studentName: String(session.studentName || profile.fullName || profile.name || 'Student'),
    studentClass: String(session.studentClass || ''), candidateType: identity.candidateType,
    serverNowMillis: Timestamp.now().toMillis(),
    session: {
      sessionId: sessionSnap.id, deadlineMillis: session.deadline.toMillis(),
      startedAtMillis: session.startedAt.toMillis(), durationMinutes: session.durationMinutes,
      markingScheme: session.markingScheme, questions,
      answers: session.answers || Array(questions.length).fill(-1),
      ...(session.schemaVersion === 2 ? {
        responses: Array.isArray(session.responses) ? session.responses : Array(questions.length).fill(null)
      } : {}),
      currentQuestionIndex: Number(session.currentQuestionIndex) || 0,
      visited: Array.isArray(session.visited) ? session.visited : Array(questions.length).fill(false),
      marked: Array.isArray(session.marked) ? session.marked : Array(questions.length).fill(false),
      lastSavedAtMillis: session.lastSavedAt?.toMillis?.() || 0,
      progressRevision: Number(session.progressRevision) || 0,
      tabSwitchCount: Number(session.tabSwitchCount) || 0, resumed: true
    }
  };
});

// Student-facing exam discovery is server-filtered so selected-student exams
// are never exposed through a broad class-level Firestore query.
exports.getAvailableSecureExams = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const student = await requireApprovedStudent(uid);
  const targetClass = String(student.class || '');
  const snapshot = await db.collection('exams')
    .where('targetClass', '==', targetClass)
    .where('status', '==', 'published')
    .get();
  const eligibleExams = snapshot.docs.filter(doc => {
    const exam = doc.data();
    const audience = ['pmc', 'commercial', 'both'].includes(exam.accessType) ? exam.accessType : 'pmc';
    return (audience === 'pmc' || audience === 'both') && (exam.assignmentMode !== 'selected'
      || (Array.isArray(exam.assignedStudentUids) && exam.assignedStudentUids.includes(uid)));
  });

  // Started attempts are authoritative. Submitted legacy attempts are included
  // as a floor so records created before examParticipation remain enforceable.
  const [attemptsSnap, participationSnap] = await Promise.all([
    db.collection('examAttempts').where('studentUid', '==', uid).get(),
    db.collection('examParticipation').where('studentUid', '==', uid).get()
  ]);
  const submittedByExam = new Map();
  attemptsSnap.docs.forEach(attemptDoc => {
    const attempt = attemptDoc.data();
    if (!attempt.examId || (attempt.candidateType && attempt.candidateType !== 'pmc')) return;
    submittedByExam.set(String(attempt.examId), (submittedByExam.get(String(attempt.examId)) || 0) + 1);
  });
  const startedByExam = new Map();
  participationSnap.docs.forEach(participationDoc => {
    const participation = participationDoc.data();
    const examId = String(participation.examId || participationDoc.id.replace(new RegExp('_' + uid + 'exports.startExam = onCall({ region: REGION }, async (request) => {
  const identity = await resolveExamCandidate(request);
  const { uid } = identity;
  const examId = String(request.data?.examId || '');
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  const examRef = db.doc('exams/' + examId);
  const keyRef = db.doc('examAnswerKeys/' + examId);
  const participationRef = db.doc('examParticipation/' + examId + '_' + uid);
  const lockRef = db.doc('activeExamLocks/' + uid);
  const allParticipationQuery = db.collection('examParticipation').where('studentUid', '==', uid);
  const sessionRef = db.collection('examSessions').doc();
  const now = Timestamp.now();

  return db.runTransaction(async tx => {
    const [examSnap, pmcSnap, commercialSnap, participationSnap, keySnap, lockSnap, allParticipationSnap, submittedAttemptsSnap] = await Promise.all([
      tx.get(examRef), tx.get(db.doc('students/' + uid)), tx.get(db.doc('commercialStudents/' + uid)),
      tx.get(participationRef), tx.get(keyRef), tx.get(lockRef), tx.get(allParticipationQuery),
      tx.get(db.collection('examAttempts').where('studentUid', '==', uid).where('examId', '==', examId))
    ]);
    if (!examSnap.exists) throw new HttpsError('permission-denied', 'Student or exam is unavailable.');
    const exam = examSnap.data();
    if (exam.status !== 'published') throw new HttpsError('permission-denied', 'This examination is not currently available.');
    if (!keySnap.exists) throw new HttpsError('internal', 'The exam answer key is missing. Contact the institute.');

    const candidateIds = new Set();
    const lockSessionId = lockSnap.exists ? lockSnap.data().activeSessionId : null;
    if (lockSessionId) candidateIds.add(String(lockSessionId));
    allParticipationSnap.docs.forEach(part => { const id = part.data().activeSessionId; if (id) candidateIds.add(String(id)); });
    const activeSnaps = await Promise.all([...candidateIds].map(id => tx.get(db.doc('examSessions/' + id))));
    const activeSessions = activeSnaps.filter(x => x.exists && x.data().studentUid === uid && x.data().status === 'in_progress')
      .sort((a, b) => b.data().startedAt.toMillis() - a.data().startedAt.toMillis());

    let candidateType, studentRecord;
    if (activeSessions.length) {
      const other = activeSessions.find(x => x.data().examId !== examId);
      if (other) throw new HttpsError('failed-precondition', 'You already have another Secure CBT in progress. Resume or submit that examination before starting a new one.');
      const existingSnap = activeSessions[0];
      const existing = existingSnap.data();
      const sessionIdentity = await assertSessionIdentity(request, uid, existing, tx);
      candidateType = sessionIdentity.candidateType;
      studentRecord = sessionIdentity.profile;
      const questions = (existing.questionOrder || []).map(i => exam.questions[i]);
      if (!questions.length || questions.some(q => !q)) throw new HttpsError('failed-precondition', 'The active examination questions are unavailable. Contact the institute.');
      tx.set(lockRef, { studentUid: uid, activeSessionId: existingSnap.id, examId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return {
        sessionId: existingSnap.id, serverNowMillis: Timestamp.now().toMillis(), deadlineMillis: existing.deadline.toMillis(),
        studentName: String(existing.studentName || studentRecord.fullName || studentRecord.name || 'Student'),
        studentClass: String(existing.studentClass || ''), candidateType,
        startedAtMillis: existing.startedAt.toMillis(), durationMinutes: existing.durationMinutes, markingScheme: existing.markingScheme,
        questions, answers: existing.answers || Array(questions.length).fill(-1),
        ...(existing.schemaVersion === 2 ? { responses: Array.isArray(existing.responses) ? existing.responses : Array(questions.length).fill(null) } : {}),
        currentQuestionIndex: Number(existing.currentQuestionIndex) || 0,
        visited: Array.isArray(existing.visited) ? existing.visited : Array(questions.length).fill(false),
        marked: Array.isArray(existing.marked) ? existing.marked : Array(questions.length).fill(false),
        progressRevision: Number(existing.progressRevision) || 0,
        tabSwitchCount: Number(existing.tabSwitchCount) || 0, resumed: true
      };
    }

    const audience = ['pmc', 'commercial', 'both'].includes(exam.accessType) ? exam.accessType : 'pmc';
    const pmc = pmcSnap.exists ? pmcSnap.data() : null;
    const commercial = commercialSnap.exists ? commercialSnap.data() : null;
    const assignmentAllowed = exam.assignmentMode !== 'selected'
      || (exam.assignmentMode === 'selected' && (exam.assignedStudentUids || []).includes(uid));
    const pmcEligible = audience !== 'commercial' && isPmcExamIdentity(pmc)
      && String(exam.targetClass) === String(pmc.class) && assignmentAllowed;
    const commercialEligible = isCommercialExamIdentity(request, uid, commercial);
    // A purchased commercial path takes precedence for Both-audience exams.
    // This keeps a buyer's independent entitlement independent of PMC enrolment.
    const commercialEntitled = commercialEligible
      ? await hasCommercialExamEntitlementInTransaction(tx, uid, examId)
      : false;
    if (audience === 'commercial') {
      if (!commercialEligible) throw new HttpsError('permission-denied', 'An active verified commercial account is required.');
      if (!commercialEntitled) throw new HttpsError('permission-denied', 'This examination is not included in your active purchased test series.');
      candidateType = 'commercial'; studentRecord = commercial;
    } else if (commercialEntitled) {
      candidateType = 'commercial'; studentRecord = commercial;
    } else if (pmcEligible) {
      candidateType = 'pmc'; studentRecord = pmc;
    } else if (commercialEligible) {
      throw new HttpsError('permission-denied', 'This examination is not included in your active purchased test series.');
    } else {
      throw new HttpsError('permission-denied', 'This examination is not available to your account.');
    }
    const participation = participationSnap.exists ? participationSnap.data() : { attemptCount: 0, activeSessionId: null };
    if (exam.manuallyClosed === true) throw new HttpsError('failed-precondition', 'This examination has been closed by the institute.');
    if (exam.scheduledStart && now.toMillis() < exam.scheduledStart.toMillis()) throw new HttpsError('failed-precondition', 'This exam has not started yet.');
    if (exam.scheduledEnd && now.toMillis() >= exam.scheduledEnd.toMillis()) throw new HttpsError('failed-precondition', 'The exam availability window has ended.');
    const legacySubmittedAttempts = submittedAttemptsSnap.docs.filter(attemptDoc => {
      const attempt = attemptDoc.data();
      return !attempt.candidateType || attempt.candidateType === 'pmc';
    }).length;
    const attemptsUsed = Math.max(Number(participation.attemptCount || 0), legacySubmittedAttempts);
    if (exam.attemptsAllowed !== 'unlimited' && attemptsUsed >= Number(exam.attemptsAllowed || 1)) {
      throw new HttpsError('resource-exhausted', 'You have used all allowed attempts for this exam.');
    }
    const order = exam.questionOrder === 'shuffle' ? shuffleOrder(exam.questions.length) : exam.questions.map((_, i) => i);
    const durationMs = Number(exam.durationMinutes) * 60 * 1000;
    const deadlineMillis = exam.scheduledEnd ? Math.min(now.toMillis() + durationMs, exam.scheduledEnd.toMillis()) : now.toMillis() + durationMs;
    const deadline = Timestamp.fromMillis(deadlineMillis);
    const questions = order.map(i => exam.questions[i]);
    const studentName = String(studentRecord.fullName || studentRecord.name || 'Student');
    const studentClass = String(studentRecord.class || '');
    tx.update(examRef, { firstAttemptStartedAt: exam.firstAttemptStartedAt || FieldValue.serverTimestamp() });
    tx.create(sessionRef, {
      examId, examTitle: exam.title, studentUid: uid, studentName, studentClass, candidateType,
      status: 'in_progress', answers: Array(questions.length).fill(-1),
      ...(exam.schemaVersion === 2 ? { responses: Array(questions.length).fill(null), questionTypes: questions.map(q => q.questionType || 'single'), schemaVersion: 2 } : {}),
      questionOrder: order, questionCount: questions.length, durationMinutes: exam.durationMinutes,
      startedAt: now, deadline, tabSwitchCount: 0, tabSwitchReviewFlag: false, visited: Array(questions.length).fill(false),
      marked: Array(questions.length).fill(false), currentQuestionIndex: 0, progressRevision: 0,
      createdAt: FieldValue.serverTimestamp(), markingScheme: exam.markingScheme
    });
    tx.set(participationRef, { studentUid: uid, examId, attemptCount: Number(participation.attemptCount || 0) + 1,
      activeSessionId: sessionRef.id, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(lockRef, { studentUid: uid, activeSessionId: sessionRef.id, examId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { sessionId: sessionRef.id, serverNowMillis: Timestamp.now().toMillis(), deadlineMillis,
      studentName, studentClass, candidateType, startedAtMillis: now.toMillis(), durationMinutes: exam.durationMinutes,
      markingScheme: exam.markingScheme, questions, answers: Array(questions.length).fill(-1),
      ...(exam.schemaVersion === 2 ? { responses: Array(questions.length).fill(null) } : {}),
      visited: Array(questions.length).fill(false), marked: Array(questions.length).fill(false),
      currentQuestionIndex: 0, progressRevision: 0, tabSwitchCount: 0, resumed: false };
  });
});

exports.saveExamProgress = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const sessionId = String(request.data?.sessionId || '');
  const answers = request.data?.answers;
  const submittedResponses = request.data?.responses;
  const visited = request.data?.visited;
  const marked = request.data?.marked;
  const tabSwitchCount = Math.max(0, Math.min(10000, Number(request.data?.tabSwitchCount) || 0));
  const currentQuestionIndex = Number(request.data?.currentQuestionIndex);
  const expectedRevision = request.data?.expectedRevision;
  if (expectedRevision !== undefined && (!Number.isInteger(expectedRevision) || expectedRevision < 0)) {
    throw new HttpsError('invalid-argument', 'Exam progress revision is invalid.');
  }
  if (!sessionId || !Number.isInteger(currentQuestionIndex) || currentQuestionIndex < 0 || !Array.isArray(answers) || answers.length > 300 || answers.some(a => !Number.isInteger(a) || a < -1 || a > 3)) {
    throw new HttpsError('invalid-argument', 'Invalid exam progress data.');
  }
  if (visited !== undefined && (!Array.isArray(visited) || visited.some(v => typeof v !== 'boolean'))) throw new HttpsError('invalid-argument', 'Visited-question data must be a boolean array.');
  if (marked !== undefined && (!Array.isArray(marked) || marked.some(v => typeof v !== 'boolean'))) throw new HttpsError('invalid-argument', 'Review-marker data must be a boolean array.');
  const ref = db.doc(`examSessions/${sessionId}`);
  const revision = await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().studentUid !== uid || snap.data().status !== 'in_progress') {
      throw new HttpsError('permission-denied', 'This exam session is not active for your account.');
    }
    const session = snap.data();
    await assertSessionIdentity(request, uid, session, tx);
    if (Timestamp.now().toMillis() >= session.deadline.toMillis()) throw new HttpsError('deadline-exceeded', 'The exam deadline has passed.');
    if (answers.length !== session.questionCount || currentQuestionIndex >= session.questionCount) throw new HttpsError('invalid-argument', 'Exam progress does not match the configured questions.');
    const questionTypes = Array.isArray(session.questionTypes)
      ? session.questionTypes
      : Array(session.questionCount).fill('single');
    if (questionTypes.length !== session.questionCount) throw new HttpsError('failed-precondition', 'Saved question-type metadata is invalid.');
    try {
      validateLegacyAnswersForQuestions(questionTypes.map(questionType => ({ questionType })), answers);
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    let responses;
    try {
      const typedQuestions = questionTypes.map(questionType => ({ questionType }));
      responses = normalizeTypedResponses(typedQuestions, submittedResponses, session.responses);
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    if (visited !== undefined && visited.length !== session.questionCount) throw new HttpsError('invalid-argument', 'Visited-question count does not match this exam.');
    if (marked !== undefined && marked.length !== session.questionCount) throw new HttpsError('invalid-argument', 'Review-marker count does not match this exam.');
    const current = Number(session.progressRevision) || 0;
    if (expectedRevision !== undefined && expectedRevision !== current) throw new HttpsError('failed-precondition', 'This examination was updated in another tab or session. Reload to restore the latest saved state.');
    const next = current + 1;
    // Keep the counter monotonic across retries, reconnects and stale local snapshots.
    const savedTabSwitchCount = Math.max(tabSwitchCount, Math.max(0, Number(session.tabSwitchCount) || 0));
    const tabSwitchReviewFlag = Boolean(session.tabSwitchReviewFlag) || savedTabSwitchCount >= 3;
    const update = { answers, currentQuestionIndex, tabSwitchCount: savedTabSwitchCount, tabSwitchReviewFlag, progressRevision: next, lastSavedAt: FieldValue.serverTimestamp() };
    if (session.schemaVersion === 2 || Array.isArray(session.responses)) update.responses = responses;
    if (visited !== undefined) update.visited = visited;
    if (marked !== undefined) update.marked = marked;
    tx.update(ref, update);
    return next;
  });
  return { saved: true, progressRevision: revision };
});

exports.submitExam = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const sessionId = String(request.data?.sessionId || '');
  const finalAnswers = request.data?.answers;
  const finalResponses = request.data?.responses;
  const finalVisited = request.data?.visited;
  const finalMarked = request.data?.marked;
  const tabSwitchCount = Math.max(0, Math.min(10000, Number(request.data?.tabSwitchCount) || 0));
  if (!sessionId) throw new HttpsError('invalid-argument', 'Session ID is required.');
  const sessionRef = db.doc(`examSessions/${sessionId}`);
  const attemptRef = db.collection('examAttempts').doc();
  const result = await db.runTransaction(async tx => {
    const sessionSnap = await tx.get(sessionRef);
    if (!sessionSnap.exists || sessionSnap.data().studentUid !== uid) {
      throw new HttpsError('permission-denied', 'Exam session not found.');
    }
    const session = sessionSnap.data();
    await assertSessionIdentity(request, uid, session, tx);
    const lockRef = db.doc(`activeExamLocks/${uid}`);
    const lockSnap = await tx.get(lockRef);
    if (session.status === 'submitted' && session.attemptId) {
      const [previous, previousExam] = await Promise.all([
        tx.get(db.doc(`examAttempts/${session.attemptId}`)),
        tx.get(db.doc(`exams/${session.examId}`))
      ]);
      if (lockSnap.exists && lockSnap.data().activeSessionId === sessionId) tx.set(lockRef, { activeSessionId: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return previous.exists
        ? studentFacingAttempt({ ...previous.data(), attemptId: previous.id, alreadySubmitted: true },
          previousExam.exists ? previousExam.data() : {}, Timestamp.now())
        : { alreadySubmitted: true };
    }
    if (session.status !== 'in_progress') throw new HttpsError('failed-precondition', 'This exam session is not active.');
    const examRef = db.doc(`exams/${session.examId}`);
    const keyRef = db.doc(`examAnswerKeys/${session.examId}`);
    const [examSnap, keySnap] = await Promise.all([tx.get(examRef), tx.get(keyRef)]);
    if (!examSnap.exists || !keySnap.exists) throw new HttpsError('internal', 'Exam data is unavailable.');
    const now = Timestamp.now();
    const expired = now.toMillis() >= session.deadline.toMillis();
    const savedTabSwitchCount = Math.max(
      Math.max(0, Math.min(10000, Number(tabSwitchCount) || 0)),
      Math.max(0, Number(session.tabSwitchCount) || 0)
    );
    const tabSwitchReviewFlag = Boolean(session.tabSwitchReviewFlag) || savedTabSwitchCount >= 3;
    const answers = expired ? session.answers : (Array.isArray(finalAnswers) ? finalAnswers : session.answers);
    const oldVisited = Array.isArray(session.visited) ? session.visited : Array(session.questionCount).fill(false);
    const oldMarked = Array.isArray(session.marked) ? session.marked : Array(session.questionCount).fill(false);
    const visited = !expired && Array.isArray(finalVisited) ? finalVisited : oldVisited;
    const marked = !expired && Array.isArray(finalMarked) ? finalMarked : oldMarked;
    if (!Array.isArray(answers) || answers.length !== session.questionCount || answers.some(a => !Number.isInteger(a) || a < -1 || a > 3)) {
      throw new HttpsError('invalid-argument', 'Answer data is invalid.');
    }
    if (!expired && !Array.isArray(finalAnswers)) throw new HttpsError('invalid-argument', 'Submit your final answers.');
    const exam = examSnap.data();
    const key = keySnap.data().questions;
    const questionsInDisplayOrder = (session.questionOrder || []).map(originalIndex => exam.questions[originalIndex]);
    if (questionsInDisplayOrder.length !== session.questionCount || questionsInDisplayOrder.some(question => !question)) {
      throw new HttpsError('failed-precondition', 'The saved examination questions are incomplete.');
    }
    try {
      validateLegacyAnswersForQuestions(questionsInDisplayOrder, answers);
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    const hasTypedQuestions = questionsInDisplayOrder.some(question => ['multiple', 'numerical'].includes(question.questionType));
    if (!expired && hasTypedQuestions && !Array.isArray(finalResponses)) {
      throw new HttpsError('invalid-argument', 'Submit your final typed responses.');
    }
    let responses;
    try {
      responses = normalizeTypedResponses(
        questionsInDisplayOrder,
        expired ? undefined : finalResponses,
        session.responses
      );
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    if (!Array.isArray(visited) || visited.length !== session.questionCount || visited.some(v => typeof v !== 'boolean')) throw new HttpsError('invalid-argument', 'Visited-question data is invalid.');
    if (!Array.isArray(marked) || marked.length !== session.questionCount || marked.some(v => typeof v !== 'boolean')) throw new HttpsError('invalid-argument', 'Review-marker data is invalid.') ;
    let score = 0, correctCount = 0, incorrectCount = 0, unattemptedCount = 0, partialCount = 0;
    const isSchemaV2 = exam.schemaVersion === 2;
    const subjectBreakdown = {};
    const chapterBreakdown = {};
    const questionTypeBreakdown = {};
    const review = session.questionOrder.map((originalIndex, displayIndex) => {
      const q = exam.questions[originalIndex];
      const k = key[originalIndex];
      const selected = answers[displayIndex];
      const response = responses[displayIndex];
      const subject = q.subject || 'Other';
      const chapter = String(q.chapter || '').trim();
      const questionType = q.questionType || 'single';
      let grade;
      try {
        grade = gradeQuestionResponse(q, k, selected, response, session.markingScheme);
      } catch (error) {
        if (error instanceof QuestionValidationError) throw new HttpsError('failed-precondition', error.message);
        throw error;
      }
      const earned = Number(grade.marksAwarded);
      const status = grade.status;
      if (status === 'correct') correctCount++;
      else if (status === 'incorrect') incorrectCount++;
      else if (status === 'unattempted') unattemptedCount++;
      else if (status === 'partial') partialCount++;
      score += earned;
      if (!subjectBreakdown[subject]) {
        subjectBreakdown[subject] = isSchemaV2
          ? { score: 0, correct: 0, incorrect: 0, partial: 0, unattempted: 0, total: 0 }
          : { score: 0, correct: 0, incorrect: 0, unattempted: 0, total: 0 };
      }
      subjectBreakdown[subject].score += earned;
      subjectBreakdown[subject].total++;
      subjectBreakdown[subject][status]++;
      if (chapter) {
        if (!chapterBreakdown[chapter]) chapterBreakdown[chapter] = { score: 0, correct: 0, incorrect: 0, partial: 0, unattempted: 0, total: 0 };
        chapterBreakdown[chapter].score += earned;
        chapterBreakdown[chapter].total++;
        chapterBreakdown[chapter][status]++;
      }
      if (!questionTypeBreakdown[questionType]) questionTypeBreakdown[questionType] = { score: 0, correct: 0, incorrect: 0, partial: 0, unattempted: 0, total: 0 };
      questionTypeBreakdown[questionType].score += earned;
      questionTypeBreakdown[questionType].total++;
      questionTypeBreakdown[questionType][status]++;
      if (!isSchemaV2 || (q.questionType || 'single') === 'single') {
        return { text: q.text, options: q.options, subject, ...(chapter ? { chapter } : {}), selectedIndex: selected,
          correctIndex: Number(k.correctIndex), explanation: String(k.explanation || ''),
          status, marksAwarded: earned };
      }
      if (q.questionType === 'multiple') {
        return { questionType: 'multiple', text: q.text, options: q.options, subject, ...(chapter ? { chapter } : {}),
          selectedIndices: response?.selectedIndices || [], correctIndices: k.correctIndices,
          explanation: String(k.explanation || ''), status, marksAwarded: earned };
      }
      return { questionType: 'numerical', text: q.text, subject, ...(chapter ? { chapter } : {}),
        response: response?.value || '', correctAnswer: k.correctAnswer, tolerance: k.tolerance,
        explanation: String(k.explanation || ''), status, marksAwarded: earned };
    });
    const maxScore = exam.questions.reduce((sum, q, index) => {
      const k = key[index] || {};
      if (q.questionType === 'multiple') return sum + Number(k.maxMarks || 0);
      if (q.questionType === 'numerical') return sum + Number(k.numericalMarking?.correct || 0);
      return sum + Number(session.markingScheme.correct);
    }, 0);
    const percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
    const attempt = {
      candidateType: session.candidateType || 'pmc',
      studentUid: uid, studentName: session.studentName, studentClass: session.studentClass,
      examId: session.examId, examTitle: session.examTitle, sessionId,
      score: Math.round(score * 100) / 100, maxScore: Math.round(maxScore * 100) / 100, percentage,
      elapsedSeconds: Math.max(0, Math.round((now.toMillis() - session.startedAt.toMillis()) / 1000)),
      averageSecondsPerQuestion: session.questionCount > 0 ? Math.round((now.toMillis() - session.startedAt.toMillis()) / 1000 / session.questionCount) : 0,
      totalQuestions: session.questionCount, correctCount, incorrectCount, unattemptedCount,
      ...(isSchemaV2 ? { partialCount, responses } : {}),
      answerReleasePolicy: normalizeAnswerReleasePolicy(exam.answerReleasePolicy),
      ...(normalizeAnswerReleasePolicy(exam.answerReleasePolicy) === 'after_scheduled_end'
        ? { answerReleaseAt: exam.scheduledEnd } : {}),
      answers, visited, marked, questionSnapshot: review, subjectBreakdown, chapterBreakdown, questionTypeBreakdown,
      durationMinutes: session.durationMinutes, startedAt: session.startedAt, submittedAt: now,
      tabSwitchCount: savedTabSwitchCount, tabSwitchReviewFlag, autoSubmitted: expired
    };
    tx.create(attemptRef, attempt);
    tx.update(sessionRef, { status: 'submitted', submittedAt: now, attemptId: attemptRef.id,
      answers, ...(isSchemaV2 ? { responses } : {}), visited, marked,
      tabSwitchCount: attempt.tabSwitchCount, tabSwitchReviewFlag: attempt.tabSwitchReviewFlag, autoSubmitted: expired });
    const participationRef = db.doc(`examParticipation/${session.examId}_${uid}`);
    tx.set(participationRef, { activeSessionId: null, lastSubmittedAt: now, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    if (lockSnap.exists && lockSnap.data().activeSessionId === sessionId) tx.set(lockRef, { activeSessionId: null, lastSubmittedAt: now, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return studentFacingAttempt({ ...attempt, attemptId: attemptRef.id, alreadySubmitted: false }, exam, now);
  });
  return result;
});

// Student-owned result retrieval. Answer keys remain server-filtered until the exam release policy permits review.
exports.getMyExamAttemptResult = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const attemptId = String(request.data?.attemptId || '').trim();
  if (!attemptId) throw new HttpsError('invalid-argument', 'Attempt ID is required.');
  const attemptSnap = await db.doc('examAttempts/' + attemptId).get();
  if (!attemptSnap.exists || attemptSnap.data().studentUid !== uid) {
    throw new HttpsError('permission-denied', 'This examination result is not available to your account.');
  }
  const attempt = attemptSnap.data();
  const [sessionSnap, examSnap] = await Promise.all([
    db.doc('examSessions/' + String(attempt.sessionId || '')).get(),
    db.doc('exams/' + String(attempt.examId || '')).get()
  ]);
  if (!sessionSnap.exists || sessionSnap.data().studentUid !== uid
      || sessionSnap.data().status !== 'submitted' || sessionSnap.data().attemptId !== attemptId) {
    throw new HttpsError('failed-precondition', 'The submitted examination session could not be verified.');
  }
  if (!examSnap.exists) throw new HttpsError('not-found', 'The examination is no longer available.');
  return studentFacingAttempt({ ...attempt, attemptId }, examSnap.data(), Timestamp.now());
});

// PMC-owned attempt history. Return summaries only; detailed review is loaded
// through getMyExamAttemptResult so answer-release filtering is always enforced.
exports.getMyPmcExamHistory = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  await requireApprovedStudent(uid);
  const snapshot = await db.collection('examAttempts').where('studentUid', '==', uid).get();
  const now = Timestamp.now();
  const rows = await Promise.all(snapshot.docs.map(async attemptDoc => {
    const attempt = attemptDoc.data();
    let candidateType = attempt.candidateType;
    if (!candidateType && attempt.sessionId) {
      const sessionSnap = await db.doc('examSessions/' + String(attempt.sessionId)).get();
      candidateType = sessionSnap.exists ? (sessionSnap.data().candidateType || 'pmc') : 'pmc';
    }
    if ((candidateType || 'pmc') !== 'pmc') return null;
    const examSnap = attempt.examId ? await db.doc('exams/' + String(attempt.examId)).get() : null;
    const exam = examSnap?.exists ? examSnap.data() : {};
    const answersReleased = isAttemptAnswerReviewReleased(attempt, exam, now);
    return {
      attemptId: attemptDoc.id,
      examId: String(attempt.examId || ''),
      examTitle: String(attempt.examTitle || 'Secure examination'),
      score: Number(attempt.score || 0),
      maxScore: Number(attempt.maxScore || 0),
      percentage: Number(attempt.percentage || 0),
      totalQuestions: Number(attempt.totalQuestions || 0),
      correctCount: Number(attempt.correctCount || 0),
      incorrectCount: Number(attempt.incorrectCount || 0),
      unattemptedCount: Number(attempt.unattemptedCount || 0),
      partialCount: Number(attempt.partialCount || 0),
      elapsedSeconds: Number(attempt.elapsedSeconds || 0),
      averageSecondsPerQuestion: Number(attempt.averageSecondsPerQuestion || 0),
      subjectBreakdown: attempt.subjectBreakdown || null,
      chapterBreakdown: attempt.chapterBreakdown || null,
      questionTypeBreakdown: attempt.questionTypeBreakdown || null,
      submittedAt: attempt.submittedAt?.toDate?.()?.toISOString?.() || null,
      autoSubmitted: attempt.autoSubmitted === true,
      answersReleased,
      answerReleasePolicy: String(attempt.answerReleasePolicy || exam.answerReleasePolicy || 'immediate')
    };
  }));
  return {
    attempts: rows.filter(Boolean).sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')))
  };
});

// Commercial-owned attempt history. Return summaries only; detailed answers remain behind
// getMyExamAttemptResult, which verifies ownership and applies the answer-release policy.
exports.getMyCommercialExamHistory = onCall({ region: REGION }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const profileSnap = await db.doc('commercialStudents/' + uid).get();
  if (!profileSnap.exists || profileSnap.data().accountStatus !== 'active') {
    throw new HttpsError('permission-denied', 'Your active commercial student profile is required.');
  }
  requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, profileSnap.data().email || email);

  const snapshot = await db.collection('examAttempts').where('studentUid', '==', uid).get();
  const rows = await Promise.all(snapshot.docs.map(async attemptDoc => {
    const attempt = attemptDoc.data();
    let candidateType = attempt.candidateType;
    // Older attempts predate the candidateType snapshot on the attempt record.
    if (!candidateType && attempt.sessionId) {
      const sessionSnap = await db.doc('examSessions/' + String(attempt.sessionId)).get();
      candidateType = sessionSnap.exists ? (sessionSnap.data().candidateType || 'pmc') : 'pmc';
    }
    if (candidateType !== 'commercial') return null;
    const submittedAt = attempt.submittedAt?.toDate?.()?.toISOString?.() || null;
    return {
      attemptId: attemptDoc.id,
      examId: String(attempt.examId || ''),
      examTitle: String(attempt.examTitle || 'Secure examination'),
      score: Number(attempt.score || 0),
      maxScore: Number(attempt.maxScore || 0),
      percentage: Number(attempt.percentage || 0),
      totalQuestions: Number(attempt.totalQuestions || 0),
      correctCount: Number(attempt.correctCount || 0),
      incorrectCount: Number(attempt.incorrectCount || 0),
      unattemptedCount: Number(attempt.unattemptedCount || 0),
      partialCount: Number(attempt.partialCount || 0),
      elapsedSeconds: Number(attempt.elapsedSeconds || 0),
      durationMinutes: Number(attempt.durationMinutes || 0),
      submittedAt,
      autoSubmitted: attempt.autoSubmitted === true
    };
  }));
  return {
    attempts: rows.filter(Boolean).sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')))
  };
});

// Admin-only, audited re-evaluation of an individual submitted attempt.
// This does not change the published answer key or any other student's result.
exports.adminRegradeExamAttempt = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const attemptId = String(request.data?.attemptId || '').trim();
  const reason = String(request.data?.reason || '').trim();
  const questionResults = request.data?.questionResults;

  if (!attemptId) throw new HttpsError('invalid-argument', 'Attempt ID is required.');
  if (reason.length < 5 || reason.length > 500) {
    throw new HttpsError('invalid-argument', 'Enter a re-evaluation reason (5 to 500 characters).');
  }
  if (!Array.isArray(questionResults) || questionResults.length < 1 || questionResults.length > 300) {
    throw new HttpsError('invalid-argument', 'Question-level re-evaluation data is invalid.');
  }

  const attemptRef = db.doc(`examAttempts/${attemptId}`);
  const auditRef = db.collection('examRegradeAuditLogs').doc();
  const now = Timestamp.now();

  const result = await db.runTransaction(async (tx) => {
    const attemptSnap = await tx.get(attemptRef);
    if (!attemptSnap.exists) throw new HttpsError('not-found', 'Submitted examination attempt not found.');
    const attempt = attemptSnap.data();
    if (!attempt.sessionId || !attempt.examId) {
      throw new HttpsError('failed-precondition', 'This attempt does not contain the secure examination records needed for re-evaluation.');
    }

    const sessionRef = db.doc(`examSessions/${attempt.sessionId}`);
    const examRef = db.doc(`exams/${attempt.examId}`);
    const answerKeyRef = db.doc(`examAnswerKeys/${attempt.examId}`);
    const [sessionSnap, examSnap, answerKeySnap] = await Promise.all([
      tx.get(sessionRef), tx.get(examRef), tx.get(answerKeyRef)
    ]);
    if (!sessionSnap.exists || !examSnap.exists || !answerKeySnap.exists) {
      throw new HttpsError('failed-precondition', 'The original session, examination or private answer key is unavailable.');
    }

    const session = sessionSnap.data();
    const exam = examSnap.data();
    const answerKey = answerKeySnap.data().questions || [];
    const snapshot = Array.isArray(attempt.questionSnapshot) ? attempt.questionSnapshot : [];
    const order = Array.isArray(session.questionOrder)
      ? session.questionOrder
      : exam.questions.map((_, index) => index);

    if (session.status !== 'submitted' || session.attemptId !== attemptId) {
      throw new HttpsError('failed-precondition', 'Only the matching, submitted examination attempt can be re-evaluated.');
    }
    if (snapshot.length !== questionResults.length || order.length !== snapshot.length) {
      throw new HttpsError('invalid-argument', 'The supplied question results do not match the saved attempt.');
    }

    const previousSummary = {
      score: Number(attempt.score) || 0,
      maxScore: Number(attempt.maxScore) || 0,
      percentage: Number(attempt.percentage) || 0,
      correctCount: Number(attempt.correctCount) || 0,
      partialCount: Number(attempt.partialCount) || 0,
      incorrectCount: Number(attempt.incorrectCount) || 0,
      unattemptedCount: Number(attempt.unattemptedCount) || 0
    };

    const allowedStatuses = new Set(['correct', 'partial', 'incorrect', 'unattempted']);
    const nextSnapshot = [];
    const changes = [];
    const subjectBreakdown = {};
    const chapterBreakdown = {};
    const questionTypeBreakdown = {};
    let score = 0;
    let correctCount = 0;
    let partialCount = 0;
    let incorrectCount = 0;
    let unattemptedCount = 0;

    questionResults.forEach((submitted, displayIndex) => {
      if (!submitted || typeof submitted !== 'object' || Array.isArray(submitted)) {
        throw new HttpsError('invalid-argument', `Question ${displayIndex + 1} re-evaluation is invalid.`);
      }
      const marksAwarded = Number(submitted.marksAwarded);
      const status = String(submitted.status || '');
      if (!Number.isFinite(marksAwarded) || !allowedStatuses.has(status)) {
        throw new HttpsError('invalid-argument', `Question ${displayIndex + 1} needs valid marks and a valid evaluation status.`);
      }

      const originalIndex = order[displayIndex];
      const question = exam.questions?.[originalIndex];
      const key = answerKey[originalIndex];
      if (!question || !key) {
        throw new HttpsError('failed-precondition', `Question ${displayIndex + 1} or its answer key is unavailable.`);
      }

      const type = question.questionType || 'single';
      let maximum;
      let minimum;
      if (type === 'multiple') {
        maximum = Number(key.maxMarks);
        const rules = key.markingRules?.rules || [];
        minimum = key.markingRules?.allowNegativeScore
          ? Math.min(0, ...rules.map(rule => Number(rule.marks)).filter(Number.isFinite))
          : 0;
      } else if (type === 'numerical') {
        maximum = Number(key.numericalMarking?.correct);
        minimum = Number(key.numericalMarking?.incorrect ?? 0);
      } else {
        maximum = Number(session.markingScheme?.correct);
        minimum = Number(session.markingScheme?.incorrect ?? 0);
      }
      if (!Number.isFinite(maximum) || !Number.isFinite(minimum) ||
          marksAwarded > maximum || marksAwarded < minimum) {
        throw new HttpsError('invalid-argument', `Question ${displayIndex + 1} marks must be between ${minimum} and ${maximum} under the original marking scheme.`);
      }

      const oldQuestion = snapshot[displayIndex];
      const nextQuestion = { ...oldQuestion, status, marksAwarded };
      nextSnapshot.push(nextQuestion);
      const subject = String(oldQuestion.subject || question.subject || 'Other');
      const chapter = String(oldQuestion.chapter || question.chapter || '').trim();
      const questionType = question.questionType || 'single';
      if (!subjectBreakdown[subject]) {
        subjectBreakdown[subject] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
      }
      subjectBreakdown[subject].score += marksAwarded;
      subjectBreakdown[subject].total += 1;
      subjectBreakdown[subject][status] += 1;
      if (chapter) {
        if (!chapterBreakdown[chapter]) chapterBreakdown[chapter] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
        chapterBreakdown[chapter].score += marksAwarded;
        chapterBreakdown[chapter].total += 1;
        chapterBreakdown[chapter][status] += 1;
      }
      if (!questionTypeBreakdown[questionType]) questionTypeBreakdown[questionType] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
      questionTypeBreakdown[questionType].score += marksAwarded;
      questionTypeBreakdown[questionType].total += 1;
      questionTypeBreakdown[questionType][status] += 1;
      score += marksAwarded;

      if (oldQuestion.status !== status || Number(oldQuestion.marksAwarded || 0) !== marksAwarded) {
        changes.push({
          questionNumber: displayIndex + 1,
          previousStatus: String(oldQuestion.status || 'unknown'),
          previousMarks: Number(oldQuestion.marksAwarded) || 0,
          newStatus: status,
          newMarks: marksAwarded
        });
      }
      if (status === 'correct') correctCount += 1;
      else if (status === 'partial') partialCount += 1;
      else if (status === 'incorrect') incorrectCount += 1;
      else unattemptedCount += 1;
    });

    if (!changes.length) {
      throw new HttpsError('failed-precondition', 'No changes were made to this attempt.');
    }

    const roundedScore = Math.round(score * 100) / 100;
    const maxScore = Number(attempt.maxScore) || 0;
    const percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
    const nextSummary = {
      score: roundedScore,
      maxScore,
      percentage,
      correctCount,
      partialCount,
      incorrectCount,
      unattemptedCount
    };
    const regradeCount = Number(attempt.regradeCount) || 0;

    tx.update(attemptRef, {
      ...nextSummary,
      questionSnapshot: nextSnapshot,
      subjectBreakdown,
      chapterBreakdown,
      questionTypeBreakdown,
      regradeCount: regradeCount + 1,
      lastRegradedAt: now,
      lastRegradedBy: adminUid,
      lastRegradeType: 'individual',
      latestRegradeAuditId: auditRef.id
    });
    tx.create(auditRef, {
      attemptId,
      examId: attempt.examId,
      sessionId: attempt.sessionId,
      studentUid: attempt.studentUid,
      studentName: attempt.studentName || 'Student',
      studentClass: String(attempt.studentClass || ''),
      reason,
      actorUid: adminUid,
      actorEmail: request.auth?.token?.email || null,
      regradedAt: now,
      changedQuestionCount: changes.length,
      changes,
      before: previousSummary,
      after: nextSummary
    });

    return { attemptId, auditId: auditRef.id, changedQuestionCount: changes.length, ...nextSummary };
  });

  return result;
});

// Build a validated replacement answer key without accepting public-question edits.
function buildCorrectedAnswerKey(exam, currentKeys, corrections) {
  if (!Array.isArray(corrections) || corrections.length < 1 || corrections.length > 300) {
    throw new HttpsError('invalid-argument', 'Provide at least one valid question-level answer-key correction.');
  }
  if (!Array.isArray(exam.questions) || !Array.isArray(currentKeys) || exam.questions.length !== currentKeys.length) {
    throw new HttpsError('failed-precondition', 'The published question set and private answer key do not match.');
  }

  const nextKeys = currentKeys.map((key) => ({ ...key }));
  const seen = new Set();
  const normalizedChanges = [];

  for (const correction of corrections) {
    if (!correction || typeof correction !== 'object' || Array.isArray(correction)) {
      throw new HttpsError('invalid-argument', 'Each answer-key correction must be an object.');
    }
    const questionIndex = Number(correction.questionIndex);
    if (!Number.isInteger(questionIndex) || questionIndex < 0 || questionIndex >= exam.questions.length) {
      throw new HttpsError('invalid-argument', 'A correction contains an invalid question number.');
    }
    if (seen.has(questionIndex)) {
      throw new HttpsError('invalid-argument', 'A question can appear only once in a correction.');
    }
    seen.add(questionIndex);

    const question = exam.questions[questionIndex];
    const currentKey = currentKeys[questionIndex] || {};
    const type = question.questionType || 'single';
    const submittedKeys = Object.keys(correction).filter((key) => key !== 'questionIndex');
    const allowed = type === 'single'
      ? ['correctIndex']
      : type === 'multiple'
        ? ['correctIndices', 'maxMarks', 'markingRules']
        : type === 'numerical'
          ? ['correctAnswer', 'tolerance']
          : [];
    if (!allowed.length || !submittedKeys.length || submittedKeys.some((key) => !allowed.includes(key))) {
      throw new HttpsError('invalid-argument', 'Question ' + (questionIndex + 1) + ' contains unsupported answer-key fields.');
    }

    const subject = String(question.subject || exam.subjects?.[0] || 'Mathematics');
    const candidate = {
      questionType: type,
      text: String(question.text || ''),
      subject,
      ...(Array.isArray(question.options) ? { options: question.options } : {}),
      ...currentKey
    };
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(correction, key)) candidate[key] = correction[key];
    }

    let normalized;
    try {
      normalized = validateAndNormalizeQuestion(candidate, questionIndex, [subject]);
    } catch (error) {
      if (error instanceof QuestionValidationError) {
        throw new HttpsError('invalid-argument', 'Question ' + (questionIndex + 1) + ': ' + error.message);
      }
      throw error;
    }

    nextKeys[questionIndex] = normalized.privateQuestion;
    const beforeChangedFields = {};
    const afterChangedFields = {};
    submittedKeys.forEach((key) => {
      beforeChangedFields[key] = currentKey[key];
      afterChangedFields[key] = normalized.privateQuestion[key];
    });
    normalizedChanges.push({
      questionIndex,
      questionNumber: questionIndex + 1,
      questionType: type,
      before: beforeChangedFields,
      after: afterChangedFields
    });
  }

  return { questions: nextKeys, changes: normalizedChanges };
}

function calculateSubmittedAttemptResult(exam, answerKey, session, attempt) {
  const order = Array.isArray(session.questionOrder) ? session.questionOrder : [];
  const answers = attempt.answers;
  if (!Array.isArray(answers) || answers.length !== order.length || order.length !== session.questionCount) {
    throw new HttpsError('failed-precondition', 'A submitted attempt has incomplete saved answers.');
  }
  const displayQuestions = order.map((originalIndex) => exam.questions?.[originalIndex]);
  if (!displayQuestions.length || displayQuestions.some((question) => !question)) {
    throw new HttpsError('failed-precondition', 'A submitted attempt does not match the published question set.');
  }
  try {
    validateLegacyAnswersForQuestions(displayQuestions, answers);
  } catch (error) {
    if (error instanceof QuestionValidationError) throw new HttpsError('failed-precondition', error.message);
    throw error;
  }

  let responses;
  try {
    responses = normalizeTypedResponses(displayQuestions, attempt.responses, session.responses);
  } catch (error) {
    if (error instanceof QuestionValidationError) throw new HttpsError('failed-precondition', error.message);
    throw error;
  }

  const markingScheme = session.markingScheme || exam.markingScheme || { correct: 4, incorrect: -1, unattempted: 0 };
  const isSchemaV2 = exam.schemaVersion === 2 || session.schemaVersion === 2;
  let score = 0;
  let correctCount = 0;
  let partialCount = 0;
  let incorrectCount = 0;
  let unattemptedCount = 0;
  const subjectBreakdown = {};
  const chapterBreakdown = {};
  const questionTypeBreakdown = {};

  const questionSnapshot = order.map((originalIndex, displayIndex) => {
    const question = exam.questions[originalIndex];
    const key = answerKey[originalIndex];
    if (!key) throw new HttpsError('failed-precondition', 'The private answer key is incomplete.');
    const selected = answers[displayIndex];
    const response = responses[displayIndex];
    const subject = question.subject || 'Other';
    const chapter = String(question.chapter || '').trim();
    const questionType = question.questionType || 'single';
    let grade;
    try {
      grade = gradeQuestionResponse(question, key, selected, response, markingScheme);
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('failed-precondition', error.message);
      throw error;
    }

    const earned = Number(grade.marksAwarded);
    const status = grade.status;
    if (!Number.isFinite(earned) || !['correct', 'partial', 'incorrect', 'unattempted'].includes(status)) {
      throw new HttpsError('failed-precondition', 'The grading engine returned an invalid result.');
    }
    score += earned;
    if (status === 'correct') correctCount += 1;
    else if (status === 'partial') partialCount += 1;
    else if (status === 'incorrect') incorrectCount += 1;
    else unattemptedCount += 1;

    if (!subjectBreakdown[subject]) {
      subjectBreakdown[subject] = isSchemaV2
        ? { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 }
        : { score: 0, correct: 0, incorrect: 0, unattempted: 0, total: 0 };
    }
    subjectBreakdown[subject].score += earned;
    subjectBreakdown[subject].total += 1;
    subjectBreakdown[subject][status] += 1;
    if (chapter) {
      if (!chapterBreakdown[chapter]) chapterBreakdown[chapter] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
      chapterBreakdown[chapter].score += earned;
      chapterBreakdown[chapter].total += 1;
      chapterBreakdown[chapter][status] += 1;
    }
    if (!questionTypeBreakdown[questionType]) questionTypeBreakdown[questionType] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
    questionTypeBreakdown[questionType].score += earned;
    questionTypeBreakdown[questionType].total += 1;
    questionTypeBreakdown[questionType][status] += 1;

    if (!isSchemaV2 || (question.questionType || 'single') === 'single') {
      return {
        text: question.text, options: question.options, subject, ...(chapter ? { chapter } : {}), selectedIndex: selected,
        correctIndex: Number(key.correctIndex), explanation: String(key.explanation || ''),
        status, marksAwarded: earned
      };
    }
    if (question.questionType === 'multiple') {
      return {
        questionType: 'multiple', text: question.text, options: question.options, subject, ...(chapter ? { chapter } : {}),
        selectedIndices: response?.selectedIndices || [], correctIndices: key.correctIndices,
        explanation: String(key.explanation || ''), status, marksAwarded: earned
      };
    }
    return {
      questionType: 'numerical', text: question.text, subject, ...(chapter ? { chapter } : {}),
      response: response?.value || '', correctAnswer: key.correctAnswer, tolerance: key.tolerance,
      explanation: String(key.explanation || ''), status, marksAwarded: earned
    };
  });

  const maxScore = exam.questions.reduce((sum, question, index) => {
    const key = answerKey[index] || {};
    if (question.questionType === 'multiple') return sum + Number(key.maxMarks || 0);
    if (question.questionType === 'numerical') return sum + Number(key.numericalMarking?.correct || 0);
    return sum + Number(markingScheme.correct);
  }, 0);
  const roundedScore = Math.round(score * 100) / 100;
  const roundedMaxScore = Math.round(maxScore * 100) / 100;
  const percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;

  return {
    score: roundedScore,
    maxScore: roundedMaxScore,
    percentage,
    correctCount,
    incorrectCount,
    unattemptedCount,
    ...(isSchemaV2 ? { partialCount, responses } : {}),
    answers,
    questionSnapshot,
    subjectBreakdown,
    chapterBreakdown,
    questionTypeBreakdown
  };
}

async function prepareAnswerKeyCorrectionPlan(examId, corrections, get) {
  const examRef = db.doc('exams/' + examId);
  const keyRef = db.doc('examAnswerKeys/' + examId);
  const attemptQuery = db.collection('examAttempts').where('examId', '==', examId);
  const [examSnap, keySnap, attemptsSnap] = await Promise.all([
    get(examRef), get(keyRef), get(attemptQuery)
  ]);
  if (!examSnap.exists || !keySnap.exists) {
    throw new HttpsError('not-found', 'The examination or its private answer key was not found.');
  }
  if (attemptsSnap.size > 200) {
    throw new HttpsError('resource-exhausted', 'This examination has more than 200 submitted attempts. No changes were made. A larger batch re-evaluation workflow is required.');
  }

  const exam = examSnap.data();
  const currentKeys = keySnap.data().questions || [];
  const updated = buildCorrectedAnswerKey(exam, currentKeys, corrections);
  const attemptDocs = attemptsSnap.docs;
  const sessionSnaps = await Promise.all(attemptDocs.map((attemptDoc) => {
    const sessionId = String(attemptDoc.data().sessionId || '');
    if (!sessionId) throw new HttpsError('failed-precondition', 'A submitted attempt is missing its original session ID.');
    return get(db.doc('examSessions/' + sessionId));
  }));

  const attempts = [];
  let scoreChangedCount = 0;
  const scoreChanges = [];
  for (let index = 0; index < attemptDocs.length; index += 1) {
    const attemptDoc = attemptDocs[index];
    const attempt = attemptDoc.data();
    const sessionSnap = sessionSnaps[index];
    if (!sessionSnap.exists) throw new HttpsError('failed-precondition', 'The original session for attempt ' + attemptDoc.id + ' is unavailable.');
    const session = sessionSnap.data();
    if (session.status !== 'submitted' || session.attemptId !== attemptDoc.id || session.examId !== examId) {
      throw new HttpsError('failed-precondition', 'Attempt ' + attemptDoc.id + ' is not linked to a completed session.');
    }
    const next = calculateSubmittedAttemptResult(exam, updated.questions, session, attempt);
    const oldScore = Number(attempt.score) || 0;
    const scoreChanged = Math.abs(oldScore - next.score) > 0.000001;
    if (scoreChanged) scoreChangedCount += 1;
    scoreChanges.push({
      attemptId: attemptDoc.id,
      studentName: String(attempt.studentName || 'Student'),
      studentClass: String(attempt.studentClass || ''),
      previousScore: oldScore,
      revisedScore: next.score,
      scoreChanged
    });
    attempts.push({ ref: attemptDoc.ref, id: attemptDoc.id, data: attempt, next });
  }

  return {
    examRef, keyRef, exam, currentKeys, updatedKeys: updated.questions,
    changes: updated.changes, attempts, scoreChangedCount, scoreChanges,
    keyUpdatedAtMillis: keySnap.data().updatedAt?.toMillis?.() || 0
  };
}

// Admin-only dry run. It calculates the impact but does not write any data.
exports.adminPreviewExamAnswerKeyCorrection = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const examId = String(request.data?.examId || '').trim();
  const reason = String(request.data?.reason || '').trim();
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  if (reason.length < 5 || reason.length > 500) {
    throw new HttpsError('invalid-argument', 'Enter a reason for the answer-key correction (5 to 500 characters).');
  }
  const plan = await prepareAnswerKeyCorrectionPlan(
    examId, request.data?.corrections, (ref) => ref.get()
  );
  return {
    examId,
    keyUpdatedAtMillis: plan.keyUpdatedAtMillis,
    correctedQuestionCount: plan.changes.length,
    affectedAttemptCount: plan.attempts.length,
    scoreChangedCount: plan.scoreChangedCount,
    scoreChanges: plan.scoreChanges.filter((item) => item.scoreChanged).slice(0, 100)
  };
});

// Admin-only atomic answer-key correction and batch re-evaluation.
// One Firestore transaction updates the private key, every submitted result and its audit record.
exports.adminApplyExamAnswerKeyCorrection = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const examId = String(request.data?.examId || '').trim();
  const reason = String(request.data?.reason || '').trim();
  const expectedKeyUpdatedAtMillis = Number(request.data?.expectedKeyUpdatedAtMillis);
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  if (reason.length < 5 || reason.length > 500) {
    throw new HttpsError('invalid-argument', 'Enter a reason for the answer-key correction (5 to 500 characters).');
  }
  if (!Number.isFinite(expectedKeyUpdatedAtMillis) || expectedKeyUpdatedAtMillis < 0) {
    throw new HttpsError('invalid-argument', 'Preview the correction again before applying it.');
  }

  const auditRef = db.collection('examAnswerKeyAuditLogs').doc();
  const now = Timestamp.now();
  const result = await db.runTransaction(async (tx) => {
    const plan = await prepareAnswerKeyCorrectionPlan(
      examId, request.data?.corrections, (ref) => tx.get(ref)
    );
    if (plan.keyUpdatedAtMillis !== expectedKeyUpdatedAtMillis) {
      throw new HttpsError('failed-precondition', 'The answer key changed after your preview. Preview the correction again before applying it.');
    }

    tx.update(plan.keyRef, { questions: plan.updatedKeys, updatedAt: now });
    const affectedAttemptResults = [];
    for (const item of plan.attempts) {
      const regradeCount = Number(item.data.regradeCount) || 0;
      tx.update(item.ref, {
        ...item.next,
        regradeCount: regradeCount + 1,
        lastRegradedAt: now,
        lastRegradedBy: adminUid,
        lastRegradeType: 'answer-key-correction',
        latestRegradeAuditId: auditRef.id
      });
      affectedAttemptResults.push({
        attemptId: item.id,
        studentUid: String(item.data.studentUid || ''),
        studentName: String(item.data.studentName || 'Student'),
        studentClass: String(item.data.studentClass || ''),
        previousScore: Number(item.data.score) || 0,
        revisedScore: item.next.score,
        previousPercentage: Number(item.data.percentage) || 0,
        revisedPercentage: item.next.percentage
      });
    }

    tx.create(auditRef, {
      examId,
      examTitle: String(plan.exam.title || 'Secure Examination'),
      reason,
      actorUid: adminUid,
      actorEmail: request.auth?.token?.email || null,
      correctedAt: now,
      correctedQuestionCount: plan.changes.length,
      corrections: plan.changes,
      affectedAttemptCount: plan.attempts.length,
      scoreChangedCount: plan.scoreChangedCount,
      affectedAttemptResults
    });

    return {
      auditId: auditRef.id,
      correctedQuestionCount: plan.changes.length,
      affectedAttemptCount: plan.attempts.length,
      scoreChangedCount: plan.scoreChangedCount
    };
  });
  return result;
});

// Admin-only, one-way release of correct answers and explanations for a published examination.
exports.adminReleaseExamAnswers = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const examId = String(request.data?.examId || '').trim();
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  const examRef = db.doc('exams/' + examId);
  const auditRef = db.collection('examAnswerReleaseAuditLogs').doc();
  return db.runTransaction(async tx => {
    const examSnap = await tx.get(examRef);
    if (!examSnap.exists) throw new HttpsError('not-found', 'Examination not found.');
    const exam = examSnap.data();
    const policy = ['immediate','after_scheduled_end','admin_manual'].includes(exam.answerReleasePolicy)
      ? exam.answerReleasePolicy : 'immediate';
    if (policy === 'immediate') return { released: true, alreadyReleased: true, policy };
    if (exam.answersReleased === true) return { released: true, alreadyReleased: true, policy };
    if (exam.status === 'draft') throw new HttpsError('failed-precondition', 'Publish the examination before releasing answers.');
    const now = Timestamp.now();
    tx.update(examRef, {
      answersReleased: true, answersReleasedAt: now, answersReleasedBy: adminUid,
      updatedAt: FieldValue.serverTimestamp()
    });
    tx.create(auditRef, {
      examId, examTitle: String(exam.title || 'Secure Examination'), policy,
      actorUid: adminUid, actorEmail: request.auth?.token?.email || null,
      releasedAt: now, action: 'release_answers'
    });
    return { released: true, alreadyReleased: false, policy, auditId: auditRef.id };
  });
});

// Admin-only retrieval of the full audit trail for one submitted attempt.
exports.adminGetExamAttemptAudit = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const attemptId = String(request.data?.attemptId || '').trim();
  if (!attemptId) throw new HttpsError('invalid-argument', 'Attempt ID is required.');
  const attemptSnap = await db.doc('examAttempts/' + attemptId).get();
  if (!attemptSnap.exists) throw new HttpsError('not-found', 'Submitted examination attempt not found.');
  const attempt = attemptSnap.data();

  const [individualSnap, answerKeySnap] = await Promise.all([
    db.collection('examRegradeAuditLogs').where('attemptId', '==', attemptId).get(),
    db.collection('examAnswerKeyAuditLogs').where('examId', '==', attempt.examId).get()
  ]);

  const events = individualSnap.docs.map((doc) => {
    const audit = doc.data();
    return {
      auditId: doc.id,
      type: 'individual',
      reason: audit.reason || '',
      actorEmail: audit.actorEmail || '',
      actorUid: audit.actorUid || '',
      timestampMillis: audit.regradedAt?.toMillis?.() || 0,
      before: audit.before || {},
      after: audit.after || {},
      changes: audit.changes || []
    };
  });

  answerKeySnap.docs.forEach((doc) => {
    const audit = doc.data();
    const attemptResult = (audit.affectedAttemptResults || []).find((item) => item.attemptId === attemptId);
    if (!attemptResult) return;
    events.push({
      auditId: doc.id,
      type: 'answer-key-correction',
      reason: audit.reason || '',
      actorEmail: audit.actorEmail || '',
      actorUid: audit.actorUid || '',
      timestampMillis: audit.correctedAt?.toMillis?.() || 0,
      before: { score: attemptResult.previousScore, percentage: attemptResult.previousPercentage },
      after: { score: attemptResult.revisedScore, percentage: attemptResult.revisedPercentage },
      correctedQuestions: (audit.corrections || []).map((item) => ({
        questionNumber: item.questionNumber,
        questionType: item.questionType,
        before: item.before,
        after: item.after
      }))
    });
  });

  events.sort((a, b) => b.timestampMillis - a.timestampMillis);
  return { attemptId, events };
});



// Test Series v1: series metadata maps existing Secure CBT exam IDs.
// Client access to these collections remains denied by the default Firestore rule;
// all reads/writes below use trusted callable functions.
function normalizeTestSeriesTests(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 200) {
    throw new HttpsError('invalid-argument', 'Add between 1 and 200 examination mappings.');
  }
  const seen = new Set();
  return input.map((item, index) => {
    const examId = String(item?.examId || '').trim();
    const category = String(item?.category || '').trim();
    const order = Number(item?.order ?? index + 1);
    if (!examId || !category || category.length > 80 || !Number.isInteger(order) || order < 1 || order > 500) {
      throw new HttpsError('invalid-argument', 'Each mapped test needs an examination, category and valid order.');
    }
    if (seen.has(examId)) throw new HttpsError('invalid-argument', 'An examination can appear only once in a test series.');
    seen.add(examId);
    return { examId, category, order };
  }).sort((a, b) => a.category.localeCompare(b.category) || a.order - b.order);
}

exports.adminListTestSeriesExams = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const snapshot = await db.collection('exams').get();
  const exams = snapshot.docs.map(doc => {
    const exam = doc.data();
    return {
      id: doc.id,
      accessType: ['pmc','commercial','both'].includes(exam.accessType) ? exam.accessType : 'pmc',
      title: String(exam.title || 'Untitled examination'),
      targetClass: String(exam.targetClass || ''),
      status: String(exam.status || 'draft'),
      subjects: Array.isArray(exam.subjects) ? exam.subjects : [],
      totalQuestions: Number(exam.totalQuestions || exam.questions?.length || 0),
      durationMinutes: Number(exam.durationMinutes || 0),
      scheduledStart: exam.scheduledStart?.toDate?.()?.toISOString?.() || null,
      scheduledEnd: exam.scheduledEnd?.toDate?.()?.toISOString?.() || null,
      manuallyClosed: exam.manuallyClosed === true
    };
  }).sort((a, b) => a.title.localeCompare(b.title));
  return { exams };
});

exports.adminListTestSeries = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const snapshot = await db.collection('testSeries').get();
  const series = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }))
    .sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  return { series };
});

exports.adminSaveTestSeries = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const data = request.data || {};
  const title = String(data.title || '').trim();
  const description = String(data.description || '').trim();
  const subject = String(data.subject || '').trim();
  const pricePaise = Number(data.pricePaise ?? 0);
  if (!Number.isSafeInteger(pricePaise) || pricePaise < 0 || pricePaise > MAX_SERIES_PRICE_PAISE
    || (pricePaise > 0 && pricePaise < 100)) {
    throw new HttpsError('invalid-argument', 'Set a price of ₹1 to ₹1,00,000, or leave it at zero to keep the series free/non-purchasable.');
  }
  if (!title || title.length > 120 || !subject || subject.length > 50 || description.length > 1000) {
    throw new HttpsError('invalid-argument', 'Enter a title, subject and a description under 1,000 characters.');
  }
  const tests = normalizeTestSeriesTests(data.tests);
  const examSnapshots = await Promise.all(tests.map(test => db.doc('exams/' + test.examId).get()));
  examSnapshots.forEach((snapshot, index) => {
    if (!snapshot.exists) throw new HttpsError('not-found', 'Mapped examination ' + tests[index].examId + ' was not found.');
    const exam = snapshot.data();
    if (exam.status !== 'published') {
      throw new HttpsError('failed-precondition', 'Only published examinations can be mapped into a commercial Test Series. Publish the examination first.');
    }
    if (exam.manuallyClosed === true) {
      throw new HttpsError('failed-precondition', 'A manually closed examination cannot be mapped into a commercial Test Series.');
    }
    const audience = ['pmc', 'commercial', 'both'].includes(exam.accessType) ? exam.accessType : 'pmc';
    if (audience !== 'commercial' && audience !== 'both') {
      throw new HttpsError('failed-precondition', 'Only Commercial or Both-audience examinations can be mapped into a commercial Test Series. Duplicate an internal PMC examination for commercial use.');
    }
    if (!Array.isArray(exam.subjects) || !exam.subjects.includes(subject)) {
      throw new HttpsError('failed-precondition', 'Mapped examination "' + String(exam.title || tests[index].examId) + '" does not include the selected subject.');
    }
  });
  const seriesRef = data.seriesId
    ? db.doc('testSeries/' + String(data.seriesId))
    : db.collection('testSeries').doc();
  const now = FieldValue.serverTimestamp();
  const record = {
    title, description, subject, tests, pricePaise,
    active: data.active === true,
    updatedAt: now,
    updatedBy: adminUid,
    ...(data.seriesId ? {} : { createdAt: now, createdBy: adminUid })
  };
  await seriesRef.set(record, { merge: true });
  return { seriesId: seriesRef.id, active: record.active, mappedTests: tests.length };
});

// Public catalogue returns metadata only; question papers and answer keys remain private.
exports.getPublicTestSeries = onCall({ region: REGION }, async () => {
  const [seriesSnapshot, examSnapshot] = await Promise.all([
    db.collection('testSeries').where('active', '==', true).get(),
    db.collection('exams').where('status', '==', 'published').get()
  ]);
  const exams = new Map(examSnapshot.docs.map(doc => [doc.id, doc.data()]));
  const series = seriesSnapshot.docs.map(doc => {
    const record = doc.data();
    const tests = (Array.isArray(record.tests) ? record.tests : []).map(item => {
      const exam = exams.get(String(item.examId));
      const audience = ['pmc', 'commercial', 'both'].includes(exam?.accessType) ? exam.accessType : 'pmc';
      if (!exam || exam.manuallyClosed === true || (audience !== 'commercial' && audience !== 'both')) return null;
      return { category: String(item.category || 'Other'), order: Number(item.order || 1),
        title: String(exam.title || 'Secure examination'), targetClass: String(exam.targetClass || ''),
        totalQuestions: Number(exam.totalQuestions || exam.questions?.length || 0),
        durationMinutes: Number(exam.durationMinutes || 0) };
    }).filter(Boolean).sort((x,y) => x.category.localeCompare(y.category) || x.order-y.order);
    if (!tests.length) return null;
    return { id: doc.id, title: String(record.title || 'Test Series'),
      description: String(record.description || ''), subject: String(record.subject || ''), pricePaise: Number.isSafeInteger(record.pricePaise) ? record.pricePaise : 0, tests };
  }).filter(Boolean);
  return { series };
});

exports.getMyTestSeries = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const student = await requireApprovedStudent(uid);
  const [seriesSnapshot, examSnapshot] = await Promise.all([
    db.collection('testSeries').where('active', '==', true).get(),
    db.collection('exams').where('targetClass', '==', String(student.class || '')).where('status', '==', 'published').get()
  ]);
  const availableExams = new Map(examSnapshot.docs.map(doc => [doc.id, doc.data()]));
  const series = seriesSnapshot.docs.map(doc => {
    const record = doc.data();
    const tests = (Array.isArray(record.tests) ? record.tests : [])
      .filter(item => {
        const exam = availableExams.get(String(item.examId));
        const audience = ['pmc', 'commercial', 'both'].includes(exam?.accessType) ? exam.accessType : 'pmc';
        return exam && audience === 'both'
          && (exam.assignmentMode !== 'selected'
            || (Array.isArray(exam.assignedStudentUids) && exam.assignedStudentUids.includes(uid)));
      })
      .map(item => {
        const exam = availableExams.get(String(item.examId));
        return {
          examId: String(item.examId),
          category: String(item.category || 'Other'),
          order: Number(item.order || 1),
          title: String(exam.title || 'Secure examination'),
          totalQuestions: Number(exam.totalQuestions || exam.questions?.length || 0),
          durationMinutes: Number(exam.durationMinutes || 0),
          scheduledStart: exam.scheduledStart?.toDate?.()?.toISOString?.() || null,
          scheduledEnd: exam.scheduledEnd?.toDate?.()?.toISOString?.() || null,
          manuallyClosed: exam.manuallyClosed === true
        };
      }).sort((a, b) => a.category.localeCompare(b.category) || a.order - b.order);
    return {
      id: doc.id,
      title: String(record.title || 'Test Series'),
      description: String(record.description || ''),
      subject: String(record.subject || ''),
      tests
    };
  }).filter(item => item.tests.length > 0);
  return { series };
});


// Commercial student identity is deliberately separate from PMC enrolment.
// This profile does not grant access to exams; paid entitlements are a later phase.
function normalizeCommercialStudentProfile(data) {
  const fullName = String(data?.fullName || '').trim().replace(/\s+/g, ' ');
  const studentClass = String(data?.class || '').trim();
  if (fullName.length < 2 || fullName.length > 100) {
    throw new HttpsError('invalid-argument', 'Enter a name between 2 and 100 characters.');
  }
  if (studentClass && !/^(6|7|8|9|10|11|12|Dropper|Other)$/i.test(studentClass)) {
    throw new HttpsError('invalid-argument', 'Choose a valid academic level or leave it blank.');
  }
  return { fullName, class: studentClass };
}

exports.completeCommercialStudentRegistration = onCall({ region: REGION }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const profile = normalizeCommercialStudentProfile(request.data || {});
  const profileRef = db.doc('commercialStudents/' + uid);
  const now = FieldValue.serverTimestamp();
  let result;
  let created = false;
  await db.runTransaction(async tx => {
    const existingSnap = await tx.get(profileRef);
    if (existingSnap.exists) {
      const existing = existingSnap.data();
      if (existing.accountStatus === 'suspended') {
        throw new HttpsError('permission-denied', 'This commercial account is suspended. Please contact PMC.');
      }
      requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, existing.email);
      result = {
        uid,
        fullName: String(existing.fullName || profile.fullName),
        email,
        class: String(existing.class || profile.class),
        accountStatus: 'active'
      };
      return;
    }
    const record = {
      uid,
      fullName: profile.fullName,
      email,
      class: profile.class,
      accountStatus: 'active',
      emailVerified: true,
      profileVersion: 1,
      createdAt: now,
      updatedAt: now
    };
    tx.create(profileRef, record);
    created = true;
    result = { uid, fullName: profile.fullName, email, class: profile.class, accountStatus: 'active' };
  });
  return { profile: result, created };
});

exports.getCommercialStudentProfile = onCall({ region: REGION }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const snapshot = await db.doc('commercialStudents/' + uid).get();
  if (!snapshot.exists) throw new HttpsError('not-found', 'Commercial profile not found. Complete commercial registration first.');
  const profile = snapshot.data();
  if (profile.accountStatus !== 'active') {
    throw new HttpsError('permission-denied', 'This commercial account is not active. Please contact PMC.');
  }
  requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, profile.email);
  return {
    profile: {
      uid,
      fullName: String(profile.fullName || ''),
      email: String(profile.email || ''),
      class: String(profile.class || ''),
      accountStatus: 'active'
    }
  };
});


// Razorpay V1: payment verification records payment only; purchase entitlements are a later phase.

function normalizeEntitlementReason(value, action) {
  const reason = String(value || '').trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new HttpsError('invalid-argument', 'Enter a reason (5 to 500 characters) for this ' + action + ' action.');
  }
  return reason;
}

exports.getMyCommercialTestSeries = onCall({ region: REGION }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const profileSnap = await db.doc('commercialStudents/' + uid).get();
  if (!profileSnap.exists || profileSnap.data().accountStatus !== 'active') {
    throw new HttpsError('permission-denied', 'Your active commercial student profile is required.');
  }
  requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, profileSnap.data().email || email);
  const entitlementSnap = await db.collection('commercialEntitlements').where('uid', '==', uid).where('status', '==', 'active').get();
  const entries = await Promise.all(entitlementSnap.docs.map(async doc => {
    const entitlement = doc.data();
    const seriesSnap = await db.doc('testSeries/' + String(entitlement.seriesId)).get();
    const series = seriesSnap.exists ? seriesSnap.data() : {};
    const mappings = Array.isArray(entitlement.testsSnapshot)
      ? entitlement.testsSnapshot
      : (Array.isArray(series.tests) ? series.tests : []);
    if (!seriesSnap.exists && !Array.isArray(entitlement.testsSnapshot)) return null;
    const exams = await Promise.all(mappings.map(async item => {
      const examSnap = await db.doc('exams/' + String(item.examId || '')).get();
      if (!examSnap.exists) return null;
      const exam = examSnap.data();
      // This list is derived from the buyer's entitlement snapshot. The current
      // exam audience is descriptive for new access, not a retroactive revocation.
      if (exam.status !== 'published') return null;
      return {
        examId: examSnap.id, category: String(item.category || 'Other'), order: Number(item.order || 1),
        title: String(exam.title || 'Secure examination'), targetClass: String(exam.targetClass || ''),
        totalQuestions: Number(exam.totalQuestions || exam.questions?.length || 0),
        durationMinutes: Number(exam.durationMinutes || 0),
        instructions: String(exam.instructions || ''),
        markingScheme: exam.markingScheme || { correct: 4, incorrect: -1, unattempted: 0 },
        scheduledStart: exam.scheduledStart?.toDate?.()?.toISOString?.() || null,
        scheduledEnd: exam.scheduledEnd?.toDate?.()?.toISOString?.() || null,
        manuallyClosed: exam.manuallyClosed === true
      };
    }));
    return {
      id: String(entitlement.seriesId), entitlementId: doc.id,
      title: String(entitlement.seriesTitle || series.title || 'Test Series'),
      description: String(entitlement.seriesDescription || series.description || ''),
      subject: String(entitlement.seriesSubject || series.subject || ''),
      purchasedAt: entitlement.purchasedAt?.toDate?.()?.toISOString?.() || null,
      tests: exams.filter(Boolean).sort((a,b) => a.category.localeCompare(b.category) || a.order-b.order)
    };
  }));
  return { series: entries.filter(Boolean) };
});

exports.adminListCommercialEntitlements = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const uidFilter = String(request.data?.uid || '').trim();
  let query = db.collection('commercialEntitlements');
  if (uidFilter) query = query.where('uid', '==', uidFilter);
  const snapshot = await query.limit(200).get();
  const rows = await Promise.all(snapshot.docs.map(async doc => {
    const item = doc.data();
    const [profileSnap, seriesSnap] = await Promise.all([
      db.doc('commercialStudents/' + String(item.uid || '')).get(),
      db.doc('testSeries/' + String(item.seriesId || '')).get()
    ]);
    return {
      id: doc.id, uid: String(item.uid || ''), studentName: String(profileSnap.data()?.fullName || 'Unknown student'),
      email: String(profileSnap.data()?.email || ''), studentClass: String(profileSnap.data()?.class || ''),
      seriesId: String(item.seriesId || ''), seriesTitle: String(seriesSnap.data()?.title || item.seriesTitle || 'Test Series'),
      status: String(item.status || 'active'), grantSource: String(item.grantSource || ''),
      paymentId: String(item.paymentId || ''), amountPaise: Number(item.amountPaise || 0),
      updatedAt: item.updatedAt?.toDate?.()?.toISOString?.() || null
    };
  }));
  rows.sort((a,b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { entitlements: rows };
});

exports.adminGrantCommercialEntitlement = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const uid = String(request.data?.uid || '').trim();
  const seriesId = String(request.data?.seriesId || '').trim();
  const reason = normalizeEntitlementReason(request.data?.reason, 'grant');
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(uid) || !/^[A-Za-z0-9_-]{1,150}$/.test(seriesId)) {
    throw new HttpsError('invalid-argument', 'Choose a valid commercial student and test series.');
  }
  const profileRef = db.doc('commercialStudents/' + uid);
  const seriesRef = db.doc('testSeries/' + seriesId);
  const entitlementRef = db.doc('commercialEntitlements/' + commercialEntitlementId(uid, seriesId));
  const auditRef = db.collection('commercialEntitlementAuditLogs').doc();
  await db.runTransaction(async tx => {
    const [profileSnap, seriesSnap, entitlementSnap] = await Promise.all([
      tx.get(profileRef), tx.get(seriesRef), tx.get(entitlementRef)
    ]);
    if (!profileSnap.exists || profileSnap.data().accountStatus !== 'active') throw new HttpsError('failed-precondition', 'The target commercial student profile is not active.');
    if (!seriesSnap.exists) throw new HttpsError('not-found', 'Test series not found.');
    const previous = entitlementSnap.exists ? entitlementSnap.data() : null;
    if (previous?.status === 'active') throw new HttpsError('already-exists', 'This student already has active access to this series.');
    const now = FieldValue.serverTimestamp();
    const series = seriesSnap.data();
    const testsSnapshot = Array.isArray(previous?.testsSnapshot)
      ? previous.testsSnapshot
      : (Array.isArray(series.tests) ? series.tests.map(item => ({
        examId: String(item.examId || ''), category: String(item.category || 'Other'), order: Number(item.order || 1)
      })) : []);
    tx.set(entitlementRef, {
      uid, seriesId, seriesTitle: String(previous?.seriesTitle || series.title || 'Test Series'),
      seriesDescription: String(previous?.seriesDescription || series.description || ''),
      seriesSubject: String(previous?.seriesSubject || series.subject || ''),
      testsSnapshot,
      status: 'active', grantSource: 'admin', grantedBy: adminUid, grantReason: reason,
      createdAt: previous?.createdAt || now, updatedAt: now, restoredAt: previous ? now : null
    }, { merge: true });
    tx.create(auditRef, { entitlementId: entitlementRef.id, uid, seriesId, action: previous ? 'admin_restore_grant' : 'admin_grant',
      actorUid: adminUid, reason, previousStatus: previous?.status || null, newStatus: 'active', createdAt: now });
  });
  return { granted: true, entitlementId: entitlementRef.id };
});

exports.adminRevokeCommercialEntitlement = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const entitlementId = String(request.data?.entitlementId || '').trim();
  const reason = normalizeEntitlementReason(request.data?.reason, 'revoke');
  if (!/^[a-f0-9]{64}$/.test(entitlementId)) throw new HttpsError('invalid-argument', 'Choose a valid entitlement.');
  const entitlementRef = db.doc('commercialEntitlements/' + entitlementId);
  const auditRef = db.collection('commercialEntitlementAuditLogs').doc();
  await db.runTransaction(async tx => {
    const snap = await tx.get(entitlementRef);
    if (!snap.exists) throw new HttpsError('not-found', 'Entitlement not found.');
    const item = snap.data();
    if (item.status !== 'active') throw new HttpsError('failed-precondition', 'Only active entitlements can be revoked.');
    const now = FieldValue.serverTimestamp();
    tx.update(entitlementRef, { status: 'revoked', revokedAt: now, revokedBy: adminUid,
      revocationReason: reason, updatedAt: now });
    tx.create(auditRef, { entitlementId, uid: item.uid, seriesId: item.seriesId,
      action: 'admin_revoke', actorUid: adminUid, reason, previousStatus: 'active',
      newStatus: 'revoked', paymentId: item.paymentId || null, createdAt: now });
  });
  return { revoked: true, entitlementId };
});

exports.adminRestoreCommercialEntitlement = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const entitlementId = String(request.data?.entitlementId || '').trim();
  const reason = normalizeEntitlementReason(request.data?.reason, 'restore');
  if (!/^[a-f0-9]{64}$/.test(entitlementId)) throw new HttpsError('invalid-argument', 'Choose a valid entitlement.');
  const entitlementRef = db.doc('commercialEntitlements/' + entitlementId);
  const auditRef = db.collection('commercialEntitlementAuditLogs').doc();
  await db.runTransaction(async tx => {
    const snap = await tx.get(entitlementRef);
    if (!snap.exists) throw new HttpsError('not-found', 'Entitlement not found.');
    const item = snap.data();
    if (item.status !== 'revoked') throw new HttpsError('failed-precondition', 'Only revoked entitlements can be restored.');
    const now = FieldValue.serverTimestamp();
    tx.update(entitlementRef, { status: 'active', restoredAt: now, restoredBy: adminUid,
      restorationReason: reason, updatedAt: now });
    tx.create(auditRef, { entitlementId, uid: item.uid, seriesId: item.seriesId,
      action: 'admin_restore', actorUid: adminUid, reason, previousStatus: 'revoked',
      newStatus: 'active', paymentId: item.paymentId || null, createdAt: now });
  });
  return { restored: true, entitlementId };
});

function razorpayCredentials() {
  const keyId = RAZORPAY_KEY_ID.value();
  const keySecret = RAZORPAY_KEY_SECRET.value();
  if (!keyId || !keySecret || !keyId.startsWith('rzp_test_')) throw new HttpsError('failed-precondition', 'Razorpay Test Mode credentials are not configured for this environment. Live keys are rejected.');
  return { keyId, keySecret };
}
function razorpayAuthHeader(keyId, keySecret) {
  return 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64');
}
function paymentAmountMatches(payment, record) {
  return Number(payment.amount) === Number(record.amountPaise)
    && String(payment.currency) === 'INR'
    && String(payment.order_id) === String(record.razorpayOrderId);
}

function commercialEntitlementId(uid, seriesId) {
  return crypto.createHash('sha256').update(String(uid) + ':' + String(seriesId)).digest('hex');
}

// Called only inside a Firestore transaction after trusted payment validation.
// Reads are completed before the caller performs any transaction writes.
async function preparePaymentEntitlement(tx, paymentRef, paymentRecord, paymentId, source) {
  const uid = String(paymentRecord.uid || '');
  const seriesId = String(paymentRecord.seriesId || '');
  if (!uid || !seriesId) throw new HttpsError('failed-precondition', 'Payment record is missing its student or series reference.');
  const entitlementRef = db.doc('commercialEntitlements/' + commercialEntitlementId(uid, seriesId));
  const seriesRef = db.doc('testSeries/' + seriesId);
  const [seriesSnap, entitlementSnap] = await Promise.all([tx.get(seriesRef), tx.get(entitlementRef)]);
  if (!seriesSnap.exists && !Array.isArray(paymentRecord.testsSnapshot)) {
    throw new HttpsError('failed-precondition', 'The purchased test series and its checkout snapshot are unavailable.');
  }
  const series = seriesSnap.exists ? seriesSnap.data() : {};
  const existing = entitlementSnap.exists ? entitlementSnap.data() : null;
  const samePayment = existing && existing.paymentId === paymentId;
  const now = FieldValue.serverTimestamp();
  const currentTestsSnapshot = Array.isArray(paymentRecord.testsSnapshot)
    ? paymentRecord.testsSnapshot.map(item => ({
      examId: String(item.examId || ''), category: String(item.category || 'Other'), order: Number(item.order || 1)
    }))
    : (Array.isArray(series.tests) ? series.tests.map(item => ({
      examId: String(item.examId || ''), category: String(item.category || 'Other'), order: Number(item.order || 1)
    })) : []);
  const testsSnapshot = samePayment && Array.isArray(existing.testsSnapshot)
    ? existing.testsSnapshot : currentTestsSnapshot;
  const entitlement = {
    uid, seriesId, seriesTitle: String(samePayment && existing.seriesTitle
      ? existing.seriesTitle : (paymentRecord.seriesTitle || series.title || 'Test Series')),
    seriesDescription: String(samePayment && existing.seriesDescription
      ? existing.seriesDescription : (paymentRecord.seriesDescription || series.description || '')),
    seriesSubject: String(samePayment && existing.seriesSubject
      ? existing.seriesSubject : (paymentRecord.seriesSubject || series.subject || '')),
    testsSnapshot,
    status: samePayment ? String(existing.status || 'active') : 'active',
    grantSource: 'payment', paymentId,
    amountPaise: Number(paymentRecord.amountPaise), currency: 'INR',
    ...(samePayment && existing.purchasedAt ? { purchasedAt: existing.purchasedAt } : { purchasedAt: now }),
    createdAt: existing?.createdAt || now, updatedAt: now,
    ...(samePayment && existing.revokedAt ? { revokedAt: existing.revokedAt, revokedBy: existing.revokedBy,
      revocationReason: existing.revocationReason } : {})
  };
  return { entitlementRef, entitlement, existing, samePayment, now, uid, seriesId };
}
exports.createRazorpayOrder = onCall({ region: REGION, secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const profileSnap = await db.doc('commercialStudents/' + uid).get();
  if (!profileSnap.exists || profileSnap.data().accountStatus !== 'active') {
    throw new HttpsError('permission-denied', 'Your active commercial student profile is required.');
  }
  requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, profileSnap.data().email);
  const seriesId = String(request.data?.seriesId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(seriesId)) throw new HttpsError('invalid-argument', 'Choose a valid test series.');
  const existingEntitlement = await db.doc('commercialEntitlements/' + commercialEntitlementId(uid, seriesId)).get();
  if (existingEntitlement.exists && existingEntitlement.data().status === 'active') {
    throw new HttpsError('already-exists', 'You already have lifetime access to this test series. Open My Test Series from your dashboard.');
  }
  const seriesSnap = await db.doc('testSeries/' + seriesId).get();
  if (!seriesSnap.exists) throw new HttpsError('not-found', 'Test series not found.');
  const series = seriesSnap.data();
  const amountPaise = Number(series.pricePaise);
  if (series.active !== true || !Number.isSafeInteger(amountPaise) || amountPaise < 100 || amountPaise > MAX_SERIES_PRICE_PAISE) {
    throw new HttpsError('failed-precondition', 'This test series is not currently available for online purchase.');
  }
  const mappedTests = Array.isArray(series.tests) ? series.tests : [];
  if (!mappedTests.length) throw new HttpsError('failed-precondition', 'This test series has no available examinations.');
  const mappedSnapshots = await Promise.all(mappedTests.map(item => db.doc('exams/' + String(item.examId || '')).get()));
  const nowMillis = Date.now();
  const hasAvailableExam = mappedSnapshots.some(snapshot => {
    if (!snapshot.exists) return false;
    const exam = snapshot.data();
    const audience = ['commercial', 'both'].includes(exam.accessType);
    const ended = exam.scheduledEnd?.toMillis?.() && exam.scheduledEnd.toMillis() <= nowMillis;
    return audience && exam.status === 'published' && exam.manuallyClosed !== true && !ended;
  });
  if (!hasAvailableExam) throw new HttpsError('failed-precondition', 'This test series has no currently available examinations.');
  const { keyId, keySecret } = razorpayCredentials();
  const paymentRef = db.collection('commercialPayments').doc();
  const receipt = 'pmc_' + paymentRef.id.slice(0, 32);
  const order = await razorpayRequest('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: razorpayAuthHeader(keyId, keySecret), 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt,
      notes: { pmcPaymentId: paymentRef.id, seriesId, studentUid: uid } })
  });
  if (!order?.id || Number(order.amount) !== amountPaise || order.currency !== 'INR') {
    throw new HttpsError('internal', 'Payment provider returned an invalid order response.');
  }
  await paymentRef.create({
    uid, email, seriesId, seriesTitle: String(series.title || 'Test Series'),
    seriesDescription: String(series.description || ''), seriesSubject: String(series.subject || ''),
    testsSnapshot: mappedTests.map(item => ({
      examId: String(item.examId || ''), category: String(item.category || 'Other'), order: Number(item.order || 1)
    })),
    amountPaise, currency: 'INR', razorpayOrderId: String(order.id),
    status: 'created', mode: 'test', createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });
  return { paymentId: paymentRef.id, orderId: String(order.id), amount: amountPaise,
    currency: 'INR', keyId };
});

exports.verifyRazorpayPayment = onCall({ region: REGION, secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] }, async (request) => {
  const { uid } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const paymentId = String(request.data?.paymentId || '').trim();
  const orderId = String(request.data?.razorpayOrderId || '').trim();
  const paymentGatewayId = String(request.data?.razorpayPaymentId || '').trim();
  const signature = String(request.data?.razorpaySignature || '').trim();
  if (!paymentId || !orderId || !paymentGatewayId || !/^[a-f0-9]{64}$/i.test(signature)) {
    throw new HttpsError('invalid-argument', 'Payment verification details are incomplete.');
  }
  const ref = db.doc('commercialPayments/' + paymentId);
  const snap = await ref.get();
  if (!snap.exists || snap.data().uid !== uid || snap.data().razorpayOrderId !== orderId) {
    throw new HttpsError('permission-denied', 'This payment order does not belong to your account.');
  }
  const record = snap.data();
  if (record.status === 'paid') {
    // Backfill an entitlement for payments already marked paid before PR12,
    // while keeping a same-payment revocation intact.
    await db.runTransaction(async tx => {
      const latest = await tx.get(ref);
      if (!latest.exists || latest.data().status !== 'paid') {
        throw new HttpsError('failed-precondition', 'Payment is no longer marked as paid.');
      }
      const paidPaymentId = String(latest.data().razorpayPaymentId || paymentGatewayId);
      if (!paidPaymentId) throw new HttpsError('failed-precondition', 'The verified payment reference is missing.');
      const prepared = await preparePaymentEntitlement(tx, ref, latest.data(), paidPaymentId, 'checkout');
      if (!prepared.samePayment) {
        tx.set(prepared.entitlementRef, prepared.entitlement, { merge: true });
        tx.create(db.collection('commercialEntitlementAuditLogs').doc(), {
          entitlementId: prepared.entitlementRef.id, uid: prepared.uid, seriesId: prepared.seriesId,
          action: 'payment_grant', actorUid: uid, source: 'checkout',
          paymentId: paidPaymentId, previousStatus: prepared.existing?.status || null,
          newStatus: prepared.entitlement.status, createdAt: prepared.now
        });
      }
    });
    return { verified: true, status: 'paid', paymentId };
  }
  if (record.status !== 'created') throw new HttpsError('failed-precondition', 'This payment order is no longer pending.');
  const { keyId, keySecret } = razorpayCredentials();
  if (!verifyCheckoutSignature(orderId, paymentGatewayId, signature, keySecret)) {
    throw new HttpsError('permission-denied', 'Payment signature verification failed.');
  }
  const gatewayPayment = await razorpayRequest('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentGatewayId), {
    method: 'GET', headers: { Authorization: razorpayAuthHeader(keyId, keySecret) }
  });
  if (String(gatewayPayment.id) !== paymentGatewayId || !paymentAmountMatches(gatewayPayment, record) || gatewayPayment.status !== 'captured') {
    throw new HttpsError('failed-precondition', 'The payment has not been captured for the expected amount.');
  }
  await db.runTransaction(async tx => {
    const latest = await tx.get(ref);
    if (!latest.exists || latest.data().uid !== uid || latest.data().razorpayOrderId !== orderId) {
      throw new HttpsError('permission-denied', 'Payment order ownership could not be confirmed.');
    }
    if (latest.data().status === 'paid') {
      const prepared = await preparePaymentEntitlement(tx, ref, latest.data(), paymentGatewayId, 'checkout');
      if (!prepared.samePayment) {
        tx.set(prepared.entitlementRef, prepared.entitlement, { merge: true });
        tx.create(db.collection('commercialEntitlementAuditLogs').doc(), {
          entitlementId: prepared.entitlementRef.id, uid: prepared.uid, seriesId: prepared.seriesId,
          action: 'payment_grant', actorUid: uid, source: 'checkout',
          paymentId: paymentGatewayId, previousStatus: prepared.existing?.status || null,
          newStatus: prepared.entitlement.status, createdAt: prepared.now
        });
      }
      return;
    }
    if (latest.data().status !== 'created') throw new HttpsError('failed-precondition', 'Payment order is not pending.');
    const paidRecord = { ...latest.data(), status: 'paid', razorpayPaymentId: paymentGatewayId };
    const prepared = await preparePaymentEntitlement(tx, ref, paidRecord, paymentGatewayId, 'checkout');
    tx.update(ref, { status: 'paid', razorpayPaymentId: paymentGatewayId,
      verifiedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      verificationSource: 'checkout' });
    tx.set(prepared.entitlementRef, prepared.entitlement, { merge: true });
    if (!prepared.samePayment) {
      tx.create(db.collection('commercialEntitlementAuditLogs').doc(), {
        entitlementId: prepared.entitlementRef.id, uid: prepared.uid, seriesId: prepared.seriesId,
        action: 'payment_grant', actorUid: uid, source: 'checkout',
        paymentId: paymentGatewayId, previousStatus: prepared.existing?.status || null,
        newStatus: prepared.entitlement.status, createdAt: prepared.now
      });
    }
  });
  return { verified: true, status: 'paid', paymentId };
});

exports.razorpayWebhook = onRequest({ region: REGION, secrets: [RAZORPAY_KEY_ID, RAZORPAY_WEBHOOK_SECRET] }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('Method not allowed');
  const signature = String(req.get('X-Razorpay-Signature') || '');
  const eventId = String(req.get('x-razorpay-event-id') || '');
  const secret = RAZORPAY_WEBHOOK_SECRET.value();
  const keyId = RAZORPAY_KEY_ID.value();
  if (!keyId || !keyId.startsWith('rzp_test_') || !secret || !signature || !eventId || eventId.length > 200 || !Buffer.isBuffer(req.rawBody)
    || !verifyWebhookSignature(req.rawBody, signature, secret)) {
    return res.status(400).send('Invalid webhook signature or headers');
  }
  const eventRef = db.doc('razorpayWebhookEvents/' + crypto.createHash('sha256').update(eventId).digest('hex'));
  const body = req.body || {};
  const eventType = String(body.event || '');
  try {
    await db.runTransaction(async tx => {
      const seen = await tx.get(eventRef);
      if (seen.exists) return;
      const paymentEntity = body.payload?.payment?.entity;
      const orderEntity = body.payload?.order?.entity;
      const gatewayOrderId = String(paymentEntity?.order_id || orderEntity?.id || '');
      const paymentQuery = gatewayOrderId
        ? await tx.get(db.collection('commercialPayments').where('razorpayOrderId', '==', gatewayOrderId).limit(1))
        : null;
      let paymentRef = null;
      let paymentRecord = null;
      if (paymentQuery && !paymentQuery.empty) {
        paymentRef = paymentQuery.docs[0].ref;
        paymentRecord = paymentQuery.docs[0].data();
      }
      let preparedEntitlement = null;
      const validCapture = eventType === 'payment.captured' && paymentEntity
        && Number(paymentEntity.amount) === Number(paymentRecord?.amountPaise)
        && paymentEntity.currency === 'INR'
        && paymentEntity.status === 'captured'
        && String(paymentEntity.order_id || '') === String(paymentRecord?.razorpayOrderId || '')
        && String(paymentEntity.id || '').length > 0;
      if (paymentRef && paymentRecord && validCapture) {
        const paidRecord = { ...paymentRecord, status: 'paid', razorpayPaymentId: String(paymentEntity.id) };
        preparedEntitlement = await preparePaymentEntitlement(tx, paymentRef, paidRecord, String(paymentEntity.id), 'webhook');
      }
      tx.create(eventRef, { eventId, eventType, receivedAt: FieldValue.serverTimestamp(),
        processed: Boolean(paymentRef), paymentId: paymentRef?.id || null });
      if (!paymentRef || !paymentRecord) return;
      if (validCapture) {
        tx.update(paymentRef, { status: 'paid', razorpayPaymentId: String(paymentEntity.id),
          verifiedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
          verificationSource: 'webhook' });
        tx.set(preparedEntitlement.entitlementRef, preparedEntitlement.entitlement, { merge: true });
        if (!preparedEntitlement.samePayment) {
          tx.create(db.collection('commercialEntitlementAuditLogs').doc(), {
            entitlementId: preparedEntitlement.entitlementRef.id, uid: preparedEntitlement.uid,
            seriesId: preparedEntitlement.seriesId, action: 'payment_grant',
            actorUid: 'razorpay-webhook', source: 'webhook', paymentId: String(paymentEntity.id),
            previousStatus: preparedEntitlement.existing?.status || null,
            newStatus: preparedEntitlement.entitlement.status, createdAt: preparedEntitlement.now
          });
        }
      } else if (eventType === 'payment.failed' && paymentRecord.status === 'created') {
        tx.update(paymentRef, { status: 'failed', updatedAt: FieldValue.serverTimestamp(),
          failureCode: String(paymentEntity?.error_code || '').slice(0, 80) });
      }
    });
    return res.status(200).send('ok');
  } catch (error) {
    console.error('Razorpay webhook processing failed:', error.message);
    return res.status(500).send('Webhook processing failed');
  }
});
), ''));
    if (examId) startedByExam.set(examId, Number(participation.attemptCount) || 0);
  });

  const exams = eligibleExams.map(doc => {
    const exam = doc.data();
    const attemptsAllowed = exam.attemptsAllowed === 'unlimited'
      ? 'unlimited' : Math.max(1, Number(exam.attemptsAllowed) || 1);
    const attemptsUsed = Math.max(startedByExam.get(doc.id) || 0, submittedByExam.get(doc.id) || 0);
    return { id: doc.id, ...exam, attemptsUsed, attemptsAllowed,
      scheduledStart: exam.scheduledStart?.toDate?.()?.toISOString?.() || null,
      scheduledEnd: exam.scheduledEnd?.toDate?.()?.toISOString?.() || null };
  });
  return { exams };
});

exports.startExam = onCall({ region: REGION }, async (request) => {
  const identity = await resolveExamCandidate(request);
  const { uid } = identity;
  const examId = String(request.data?.examId || '');
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  const examRef = db.doc('exams/' + examId);
  const keyRef = db.doc('examAnswerKeys/' + examId);
  const participationRef = db.doc('examParticipation/' + examId + '_' + uid);
  const lockRef = db.doc('activeExamLocks/' + uid);
  const allParticipationQuery = db.collection('examParticipation').where('studentUid', '==', uid);
  const sessionRef = db.collection('examSessions').doc();
  const now = Timestamp.now();

  return db.runTransaction(async tx => {
    const [examSnap, pmcSnap, commercialSnap, participationSnap, keySnap, lockSnap, allParticipationSnap] = await Promise.all([
      tx.get(examRef), tx.get(db.doc('students/' + uid)), tx.get(db.doc('commercialStudents/' + uid)),
      tx.get(participationRef), tx.get(keyRef), tx.get(lockRef), tx.get(allParticipationQuery)
    ]);
    if (!examSnap.exists) throw new HttpsError('permission-denied', 'Student or exam is unavailable.');
    const exam = examSnap.data();
    if (exam.status !== 'published') throw new HttpsError('permission-denied', 'This examination is not currently available.');
    if (!keySnap.exists) throw new HttpsError('internal', 'The exam answer key is missing. Contact the institute.');

    const candidateIds = new Set();
    const lockSessionId = lockSnap.exists ? lockSnap.data().activeSessionId : null;
    if (lockSessionId) candidateIds.add(String(lockSessionId));
    allParticipationSnap.docs.forEach(part => { const id = part.data().activeSessionId; if (id) candidateIds.add(String(id)); });
    const activeSnaps = await Promise.all([...candidateIds].map(id => tx.get(db.doc('examSessions/' + id))));
    const activeSessions = activeSnaps.filter(x => x.exists && x.data().studentUid === uid && x.data().status === 'in_progress')
      .sort((a, b) => b.data().startedAt.toMillis() - a.data().startedAt.toMillis());

    let candidateType, studentRecord;
    if (activeSessions.length) {
      const other = activeSessions.find(x => x.data().examId !== examId);
      if (other) throw new HttpsError('failed-precondition', 'You already have another Secure CBT in progress. Resume or submit that examination before starting a new one.');
      const existingSnap = activeSessions[0];
      const existing = existingSnap.data();
      const sessionIdentity = await assertSessionIdentity(request, uid, existing, tx);
      candidateType = sessionIdentity.candidateType;
      studentRecord = sessionIdentity.profile;
      const questions = (existing.questionOrder || []).map(i => exam.questions[i]);
      if (!questions.length || questions.some(q => !q)) throw new HttpsError('failed-precondition', 'The active examination questions are unavailable. Contact the institute.');
      tx.set(lockRef, { studentUid: uid, activeSessionId: existingSnap.id, examId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return {
        sessionId: existingSnap.id, serverNowMillis: Timestamp.now().toMillis(), deadlineMillis: existing.deadline.toMillis(),
        studentName: String(existing.studentName || studentRecord.fullName || studentRecord.name || 'Student'),
        studentClass: String(existing.studentClass || ''), candidateType,
        startedAtMillis: existing.startedAt.toMillis(), durationMinutes: existing.durationMinutes, markingScheme: existing.markingScheme,
        questions, answers: existing.answers || Array(questions.length).fill(-1),
        ...(existing.schemaVersion === 2 ? { responses: Array.isArray(existing.responses) ? existing.responses : Array(questions.length).fill(null) } : {}),
        currentQuestionIndex: Number(existing.currentQuestionIndex) || 0,
        visited: Array.isArray(existing.visited) ? existing.visited : Array(questions.length).fill(false),
        marked: Array.isArray(existing.marked) ? existing.marked : Array(questions.length).fill(false),
        progressRevision: Number(existing.progressRevision) || 0,
        tabSwitchCount: Number(existing.tabSwitchCount) || 0, resumed: true
      };
    }

    const audience = ['pmc', 'commercial', 'both'].includes(exam.accessType) ? exam.accessType : 'pmc';
    const pmc = pmcSnap.exists ? pmcSnap.data() : null;
    const commercial = commercialSnap.exists ? commercialSnap.data() : null;
    const assignmentAllowed = exam.assignmentMode !== 'selected'
      || (exam.assignmentMode === 'selected' && (exam.assignedStudentUids || []).includes(uid));
    const pmcEligible = audience !== 'commercial' && isPmcExamIdentity(pmc)
      && String(exam.targetClass) === String(pmc.class) && assignmentAllowed;
    const commercialEligible = isCommercialExamIdentity(request, uid, commercial);
    // A purchased commercial path takes precedence for Both-audience exams.
    // This keeps a buyer's independent entitlement independent of PMC enrolment.
    const commercialEntitled = commercialEligible
      ? await hasCommercialExamEntitlementInTransaction(tx, uid, examId)
      : false;
    if (audience === 'commercial') {
      if (!commercialEligible) throw new HttpsError('permission-denied', 'An active verified commercial account is required.');
      if (!commercialEntitled) throw new HttpsError('permission-denied', 'This examination is not included in your active purchased test series.');
      candidateType = 'commercial'; studentRecord = commercial;
    } else if (commercialEntitled) {
      candidateType = 'commercial'; studentRecord = commercial;
    } else if (pmcEligible) {
      candidateType = 'pmc'; studentRecord = pmc;
    } else if (commercialEligible) {
      throw new HttpsError('permission-denied', 'This examination is not included in your active purchased test series.');
    } else {
      throw new HttpsError('permission-denied', 'This examination is not available to your account.');
    }
    const participation = participationSnap.exists ? participationSnap.data() : { attemptCount: 0, activeSessionId: null };
    if (exam.manuallyClosed === true) throw new HttpsError('failed-precondition', 'This examination has been closed by the institute.');
    if (exam.scheduledStart && now.toMillis() < exam.scheduledStart.toMillis()) throw new HttpsError('failed-precondition', 'This exam has not started yet.');
    if (exam.scheduledEnd && now.toMillis() >= exam.scheduledEnd.toMillis()) throw new HttpsError('failed-precondition', 'The exam availability window has ended.');
    if (exam.attemptsAllowed !== 'unlimited' && Number(participation.attemptCount || 0) >= Number(exam.attemptsAllowed || 1)) {
      throw new HttpsError('resource-exhausted', 'You have used all allowed attempts for this exam.');
    }
    const order = exam.questionOrder === 'shuffle' ? shuffleOrder(exam.questions.length) : exam.questions.map((_, i) => i);
    const durationMs = Number(exam.durationMinutes) * 60 * 1000;
    const deadlineMillis = exam.scheduledEnd ? Math.min(now.toMillis() + durationMs, exam.scheduledEnd.toMillis()) : now.toMillis() + durationMs;
    const deadline = Timestamp.fromMillis(deadlineMillis);
    const questions = order.map(i => exam.questions[i]);
    const studentName = String(studentRecord.fullName || studentRecord.name || 'Student');
    const studentClass = String(studentRecord.class || '');
    tx.update(examRef, { firstAttemptStartedAt: exam.firstAttemptStartedAt || FieldValue.serverTimestamp() });
    tx.create(sessionRef, {
      examId, examTitle: exam.title, studentUid: uid, studentName, studentClass, candidateType,
      status: 'in_progress', answers: Array(questions.length).fill(-1),
      ...(exam.schemaVersion === 2 ? { responses: Array(questions.length).fill(null), questionTypes: questions.map(q => q.questionType || 'single'), schemaVersion: 2 } : {}),
      questionOrder: order, questionCount: questions.length, durationMinutes: exam.durationMinutes,
      startedAt: now, deadline, tabSwitchCount: 0, tabSwitchReviewFlag: false, visited: Array(questions.length).fill(false),
      marked: Array(questions.length).fill(false), currentQuestionIndex: 0, progressRevision: 0,
      createdAt: FieldValue.serverTimestamp(), markingScheme: exam.markingScheme
    });
    tx.set(participationRef, { studentUid: uid, examId, attemptCount: Number(participation.attemptCount || 0) + 1,
      activeSessionId: sessionRef.id, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(lockRef, { studentUid: uid, activeSessionId: sessionRef.id, examId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { sessionId: sessionRef.id, serverNowMillis: Timestamp.now().toMillis(), deadlineMillis,
      studentName, studentClass, candidateType, startedAtMillis: now.toMillis(), durationMinutes: exam.durationMinutes,
      markingScheme: exam.markingScheme, questions, answers: Array(questions.length).fill(-1),
      ...(exam.schemaVersion === 2 ? { responses: Array(questions.length).fill(null) } : {}),
      visited: Array(questions.length).fill(false), marked: Array(questions.length).fill(false),
      currentQuestionIndex: 0, progressRevision: 0, tabSwitchCount: 0, resumed: false };
  });
});

exports.saveExamProgress = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const sessionId = String(request.data?.sessionId || '');
  const answers = request.data?.answers;
  const submittedResponses = request.data?.responses;
  const visited = request.data?.visited;
  const marked = request.data?.marked;
  const tabSwitchCount = Math.max(0, Math.min(10000, Number(request.data?.tabSwitchCount) || 0));
  const currentQuestionIndex = Number(request.data?.currentQuestionIndex);
  const expectedRevision = request.data?.expectedRevision;
  if (expectedRevision !== undefined && (!Number.isInteger(expectedRevision) || expectedRevision < 0)) {
    throw new HttpsError('invalid-argument', 'Exam progress revision is invalid.');
  }
  if (!sessionId || !Number.isInteger(currentQuestionIndex) || currentQuestionIndex < 0 || !Array.isArray(answers) || answers.length > 300 || answers.some(a => !Number.isInteger(a) || a < -1 || a > 3)) {
    throw new HttpsError('invalid-argument', 'Invalid exam progress data.');
  }
  if (visited !== undefined && (!Array.isArray(visited) || visited.some(v => typeof v !== 'boolean'))) throw new HttpsError('invalid-argument', 'Visited-question data must be a boolean array.');
  if (marked !== undefined && (!Array.isArray(marked) || marked.some(v => typeof v !== 'boolean'))) throw new HttpsError('invalid-argument', 'Review-marker data must be a boolean array.');
  const ref = db.doc(`examSessions/${sessionId}`);
  const revision = await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().studentUid !== uid || snap.data().status !== 'in_progress') {
      throw new HttpsError('permission-denied', 'This exam session is not active for your account.');
    }
    const session = snap.data();
    await assertSessionIdentity(request, uid, session, tx);
    if (Timestamp.now().toMillis() >= session.deadline.toMillis()) throw new HttpsError('deadline-exceeded', 'The exam deadline has passed.');
    if (answers.length !== session.questionCount || currentQuestionIndex >= session.questionCount) throw new HttpsError('invalid-argument', 'Exam progress does not match the configured questions.');
    const questionTypes = Array.isArray(session.questionTypes)
      ? session.questionTypes
      : Array(session.questionCount).fill('single');
    if (questionTypes.length !== session.questionCount) throw new HttpsError('failed-precondition', 'Saved question-type metadata is invalid.');
    try {
      validateLegacyAnswersForQuestions(questionTypes.map(questionType => ({ questionType })), answers);
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    let responses;
    try {
      const typedQuestions = questionTypes.map(questionType => ({ questionType }));
      responses = normalizeTypedResponses(typedQuestions, submittedResponses, session.responses);
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    if (visited !== undefined && visited.length !== session.questionCount) throw new HttpsError('invalid-argument', 'Visited-question count does not match this exam.');
    if (marked !== undefined && marked.length !== session.questionCount) throw new HttpsError('invalid-argument', 'Review-marker count does not match this exam.');
    const current = Number(session.progressRevision) || 0;
    if (expectedRevision !== undefined && expectedRevision !== current) throw new HttpsError('failed-precondition', 'This examination was updated in another tab or session. Reload to restore the latest saved state.');
    const next = current + 1;
    // Keep the counter monotonic across retries, reconnects and stale local snapshots.
    const savedTabSwitchCount = Math.max(tabSwitchCount, Math.max(0, Number(session.tabSwitchCount) || 0));
    const tabSwitchReviewFlag = Boolean(session.tabSwitchReviewFlag) || savedTabSwitchCount >= 3;
    const update = { answers, currentQuestionIndex, tabSwitchCount: savedTabSwitchCount, tabSwitchReviewFlag, progressRevision: next, lastSavedAt: FieldValue.serverTimestamp() };
    if (session.schemaVersion === 2 || Array.isArray(session.responses)) update.responses = responses;
    if (visited !== undefined) update.visited = visited;
    if (marked !== undefined) update.marked = marked;
    tx.update(ref, update);
    return next;
  });
  return { saved: true, progressRevision: revision };
});

exports.submitExam = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const sessionId = String(request.data?.sessionId || '');
  const finalAnswers = request.data?.answers;
  const finalResponses = request.data?.responses;
  const finalVisited = request.data?.visited;
  const finalMarked = request.data?.marked;
  const tabSwitchCount = Math.max(0, Math.min(10000, Number(request.data?.tabSwitchCount) || 0));
  if (!sessionId) throw new HttpsError('invalid-argument', 'Session ID is required.');
  const sessionRef = db.doc(`examSessions/${sessionId}`);
  const attemptRef = db.collection('examAttempts').doc();
  const result = await db.runTransaction(async tx => {
    const sessionSnap = await tx.get(sessionRef);
    if (!sessionSnap.exists || sessionSnap.data().studentUid !== uid) {
      throw new HttpsError('permission-denied', 'Exam session not found.');
    }
    const session = sessionSnap.data();
    await assertSessionIdentity(request, uid, session, tx);
    const lockRef = db.doc(`activeExamLocks/${uid}`);
    const lockSnap = await tx.get(lockRef);
    if (session.status === 'submitted' && session.attemptId) {
      const [previous, previousExam] = await Promise.all([
        tx.get(db.doc(`examAttempts/${session.attemptId}`)),
        tx.get(db.doc(`exams/${session.examId}`))
      ]);
      if (lockSnap.exists && lockSnap.data().activeSessionId === sessionId) tx.set(lockRef, { activeSessionId: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return previous.exists
        ? studentFacingAttempt({ ...previous.data(), attemptId: previous.id, alreadySubmitted: true },
          previousExam.exists ? previousExam.data() : {}, Timestamp.now())
        : { alreadySubmitted: true };
    }
    if (session.status !== 'in_progress') throw new HttpsError('failed-precondition', 'This exam session is not active.');
    const examRef = db.doc(`exams/${session.examId}`);
    const keyRef = db.doc(`examAnswerKeys/${session.examId}`);
    const [examSnap, keySnap] = await Promise.all([tx.get(examRef), tx.get(keyRef)]);
    if (!examSnap.exists || !keySnap.exists) throw new HttpsError('internal', 'Exam data is unavailable.');
    const now = Timestamp.now();
    const expired = now.toMillis() >= session.deadline.toMillis();
    const savedTabSwitchCount = Math.max(
      Math.max(0, Math.min(10000, Number(tabSwitchCount) || 0)),
      Math.max(0, Number(session.tabSwitchCount) || 0)
    );
    const tabSwitchReviewFlag = Boolean(session.tabSwitchReviewFlag) || savedTabSwitchCount >= 3;
    const answers = expired ? session.answers : (Array.isArray(finalAnswers) ? finalAnswers : session.answers);
    const oldVisited = Array.isArray(session.visited) ? session.visited : Array(session.questionCount).fill(false);
    const oldMarked = Array.isArray(session.marked) ? session.marked : Array(session.questionCount).fill(false);
    const visited = !expired && Array.isArray(finalVisited) ? finalVisited : oldVisited;
    const marked = !expired && Array.isArray(finalMarked) ? finalMarked : oldMarked;
    if (!Array.isArray(answers) || answers.length !== session.questionCount || answers.some(a => !Number.isInteger(a) || a < -1 || a > 3)) {
      throw new HttpsError('invalid-argument', 'Answer data is invalid.');
    }
    if (!expired && !Array.isArray(finalAnswers)) throw new HttpsError('invalid-argument', 'Submit your final answers.');
    const exam = examSnap.data();
    const key = keySnap.data().questions;
    const questionsInDisplayOrder = (session.questionOrder || []).map(originalIndex => exam.questions[originalIndex]);
    if (questionsInDisplayOrder.length !== session.questionCount || questionsInDisplayOrder.some(question => !question)) {
      throw new HttpsError('failed-precondition', 'The saved examination questions are incomplete.');
    }
    try {
      validateLegacyAnswersForQuestions(questionsInDisplayOrder, answers);
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    const hasTypedQuestions = questionsInDisplayOrder.some(question => ['multiple', 'numerical'].includes(question.questionType));
    if (!expired && hasTypedQuestions && !Array.isArray(finalResponses)) {
      throw new HttpsError('invalid-argument', 'Submit your final typed responses.');
    }
    let responses;
    try {
      responses = normalizeTypedResponses(
        questionsInDisplayOrder,
        expired ? undefined : finalResponses,
        session.responses
      );
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    if (!Array.isArray(visited) || visited.length !== session.questionCount || visited.some(v => typeof v !== 'boolean')) throw new HttpsError('invalid-argument', 'Visited-question data is invalid.');
    if (!Array.isArray(marked) || marked.length !== session.questionCount || marked.some(v => typeof v !== 'boolean')) throw new HttpsError('invalid-argument', 'Review-marker data is invalid.') ;
    let score = 0, correctCount = 0, incorrectCount = 0, unattemptedCount = 0, partialCount = 0;
    const isSchemaV2 = exam.schemaVersion === 2;
    const subjectBreakdown = {};
    const chapterBreakdown = {};
    const questionTypeBreakdown = {};
    const review = session.questionOrder.map((originalIndex, displayIndex) => {
      const q = exam.questions[originalIndex];
      const k = key[originalIndex];
      const selected = answers[displayIndex];
      const response = responses[displayIndex];
      const subject = q.subject || 'Other';
      const chapter = String(q.chapter || '').trim();
      const questionType = q.questionType || 'single';
      let grade;
      try {
        grade = gradeQuestionResponse(q, k, selected, response, session.markingScheme);
      } catch (error) {
        if (error instanceof QuestionValidationError) throw new HttpsError('failed-precondition', error.message);
        throw error;
      }
      const earned = Number(grade.marksAwarded);
      const status = grade.status;
      if (status === 'correct') correctCount++;
      else if (status === 'incorrect') incorrectCount++;
      else if (status === 'unattempted') unattemptedCount++;
      else if (status === 'partial') partialCount++;
      score += earned;
      if (!subjectBreakdown[subject]) {
        subjectBreakdown[subject] = isSchemaV2
          ? { score: 0, correct: 0, incorrect: 0, partial: 0, unattempted: 0, total: 0 }
          : { score: 0, correct: 0, incorrect: 0, unattempted: 0, total: 0 };
      }
      subjectBreakdown[subject].score += earned;
      subjectBreakdown[subject].total++;
      subjectBreakdown[subject][status]++;
      if (chapter) {
        if (!chapterBreakdown[chapter]) chapterBreakdown[chapter] = { score: 0, correct: 0, incorrect: 0, partial: 0, unattempted: 0, total: 0 };
        chapterBreakdown[chapter].score += earned;
        chapterBreakdown[chapter].total++;
        chapterBreakdown[chapter][status]++;
      }
      if (!questionTypeBreakdown[questionType]) questionTypeBreakdown[questionType] = { score: 0, correct: 0, incorrect: 0, partial: 0, unattempted: 0, total: 0 };
      questionTypeBreakdown[questionType].score += earned;
      questionTypeBreakdown[questionType].total++;
      questionTypeBreakdown[questionType][status]++;
      if (!isSchemaV2 || (q.questionType || 'single') === 'single') {
        return { text: q.text, options: q.options, subject, ...(chapter ? { chapter } : {}), selectedIndex: selected,
          correctIndex: Number(k.correctIndex), explanation: String(k.explanation || ''),
          status, marksAwarded: earned };
      }
      if (q.questionType === 'multiple') {
        return { questionType: 'multiple', text: q.text, options: q.options, subject, ...(chapter ? { chapter } : {}),
          selectedIndices: response?.selectedIndices || [], correctIndices: k.correctIndices,
          explanation: String(k.explanation || ''), status, marksAwarded: earned };
      }
      return { questionType: 'numerical', text: q.text, subject, ...(chapter ? { chapter } : {}),
        response: response?.value || '', correctAnswer: k.correctAnswer, tolerance: k.tolerance,
        explanation: String(k.explanation || ''), status, marksAwarded: earned };
    });
    const maxScore = exam.questions.reduce((sum, q, index) => {
      const k = key[index] || {};
      if (q.questionType === 'multiple') return sum + Number(k.maxMarks || 0);
      if (q.questionType === 'numerical') return sum + Number(k.numericalMarking?.correct || 0);
      return sum + Number(session.markingScheme.correct);
    }, 0);
    const percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
    const attempt = {
      candidateType: session.candidateType || 'pmc',
      studentUid: uid, studentName: session.studentName, studentClass: session.studentClass,
      examId: session.examId, examTitle: session.examTitle, sessionId,
      score: Math.round(score * 100) / 100, maxScore: Math.round(maxScore * 100) / 100, percentage,
      elapsedSeconds: Math.max(0, Math.round((now.toMillis() - session.startedAt.toMillis()) / 1000)),
      averageSecondsPerQuestion: session.questionCount > 0 ? Math.round((now.toMillis() - session.startedAt.toMillis()) / 1000 / session.questionCount) : 0,
      totalQuestions: session.questionCount, correctCount, incorrectCount, unattemptedCount,
      ...(isSchemaV2 ? { partialCount, responses } : {}),
      answerReleasePolicy: normalizeAnswerReleasePolicy(exam.answerReleasePolicy),
      ...(normalizeAnswerReleasePolicy(exam.answerReleasePolicy) === 'after_scheduled_end'
        ? { answerReleaseAt: exam.scheduledEnd } : {}),
      answers, visited, marked, questionSnapshot: review, subjectBreakdown, chapterBreakdown, questionTypeBreakdown,
      durationMinutes: session.durationMinutes, startedAt: session.startedAt, submittedAt: now,
      tabSwitchCount: savedTabSwitchCount, tabSwitchReviewFlag, autoSubmitted: expired
    };
    tx.create(attemptRef, attempt);
    tx.update(sessionRef, { status: 'submitted', submittedAt: now, attemptId: attemptRef.id,
      answers, ...(isSchemaV2 ? { responses } : {}), visited, marked,
      tabSwitchCount: attempt.tabSwitchCount, tabSwitchReviewFlag: attempt.tabSwitchReviewFlag, autoSubmitted: expired });
    const participationRef = db.doc(`examParticipation/${session.examId}_${uid}`);
    tx.set(participationRef, { activeSessionId: null, lastSubmittedAt: now, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    if (lockSnap.exists && lockSnap.data().activeSessionId === sessionId) tx.set(lockRef, { activeSessionId: null, lastSubmittedAt: now, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return studentFacingAttempt({ ...attempt, attemptId: attemptRef.id, alreadySubmitted: false }, exam, now);
  });
  return result;
});

// Student-owned result retrieval. Answer keys remain server-filtered until the exam release policy permits review.
exports.getMyExamAttemptResult = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const attemptId = String(request.data?.attemptId || '').trim();
  if (!attemptId) throw new HttpsError('invalid-argument', 'Attempt ID is required.');
  const attemptSnap = await db.doc('examAttempts/' + attemptId).get();
  if (!attemptSnap.exists || attemptSnap.data().studentUid !== uid) {
    throw new HttpsError('permission-denied', 'This examination result is not available to your account.');
  }
  const attempt = attemptSnap.data();
  const [sessionSnap, examSnap] = await Promise.all([
    db.doc('examSessions/' + String(attempt.sessionId || '')).get(),
    db.doc('exams/' + String(attempt.examId || '')).get()
  ]);
  if (!sessionSnap.exists || sessionSnap.data().studentUid !== uid
      || sessionSnap.data().status !== 'submitted' || sessionSnap.data().attemptId !== attemptId) {
    throw new HttpsError('failed-precondition', 'The submitted examination session could not be verified.');
  }
  if (!examSnap.exists) throw new HttpsError('not-found', 'The examination is no longer available.');
  return studentFacingAttempt({ ...attempt, attemptId }, examSnap.data(), Timestamp.now());
});

// PMC-owned attempt history. Return summaries only; detailed review is loaded
// through getMyExamAttemptResult so answer-release filtering is always enforced.
exports.getMyPmcExamHistory = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  await requireApprovedStudent(uid);
  const snapshot = await db.collection('examAttempts').where('studentUid', '==', uid).get();
  const now = Timestamp.now();
  const rows = await Promise.all(snapshot.docs.map(async attemptDoc => {
    const attempt = attemptDoc.data();
    let candidateType = attempt.candidateType;
    if (!candidateType && attempt.sessionId) {
      const sessionSnap = await db.doc('examSessions/' + String(attempt.sessionId)).get();
      candidateType = sessionSnap.exists ? (sessionSnap.data().candidateType || 'pmc') : 'pmc';
    }
    if ((candidateType || 'pmc') !== 'pmc') return null;
    const examSnap = attempt.examId ? await db.doc('exams/' + String(attempt.examId)).get() : null;
    const exam = examSnap?.exists ? examSnap.data() : {};
    const answersReleased = isAttemptAnswerReviewReleased(attempt, exam, now);
    return {
      attemptId: attemptDoc.id,
      examId: String(attempt.examId || ''),
      examTitle: String(attempt.examTitle || 'Secure examination'),
      score: Number(attempt.score || 0),
      maxScore: Number(attempt.maxScore || 0),
      percentage: Number(attempt.percentage || 0),
      totalQuestions: Number(attempt.totalQuestions || 0),
      correctCount: Number(attempt.correctCount || 0),
      incorrectCount: Number(attempt.incorrectCount || 0),
      unattemptedCount: Number(attempt.unattemptedCount || 0),
      partialCount: Number(attempt.partialCount || 0),
      elapsedSeconds: Number(attempt.elapsedSeconds || 0),
      averageSecondsPerQuestion: Number(attempt.averageSecondsPerQuestion || 0),
      subjectBreakdown: attempt.subjectBreakdown || null,
      chapterBreakdown: attempt.chapterBreakdown || null,
      questionTypeBreakdown: attempt.questionTypeBreakdown || null,
      submittedAt: attempt.submittedAt?.toDate?.()?.toISOString?.() || null,
      autoSubmitted: attempt.autoSubmitted === true,
      answersReleased,
      answerReleasePolicy: String(attempt.answerReleasePolicy || exam.answerReleasePolicy || 'immediate')
    };
  }));
  return {
    attempts: rows.filter(Boolean).sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')))
  };
});

// Commercial-owned attempt history. Return summaries only; detailed answers remain behind
// getMyExamAttemptResult, which verifies ownership and applies the answer-release policy.
exports.getMyCommercialExamHistory = onCall({ region: REGION }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const profileSnap = await db.doc('commercialStudents/' + uid).get();
  if (!profileSnap.exists || profileSnap.data().accountStatus !== 'active') {
    throw new HttpsError('permission-denied', 'Your active commercial student profile is required.');
  }
  requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, profileSnap.data().email || email);

  const snapshot = await db.collection('examAttempts').where('studentUid', '==', uid).get();
  const rows = await Promise.all(snapshot.docs.map(async attemptDoc => {
    const attempt = attemptDoc.data();
    let candidateType = attempt.candidateType;
    // Older attempts predate the candidateType snapshot on the attempt record.
    if (!candidateType && attempt.sessionId) {
      const sessionSnap = await db.doc('examSessions/' + String(attempt.sessionId)).get();
      candidateType = sessionSnap.exists ? (sessionSnap.data().candidateType || 'pmc') : 'pmc';
    }
    if (candidateType !== 'commercial') return null;
    const submittedAt = attempt.submittedAt?.toDate?.()?.toISOString?.() || null;
    return {
      attemptId: attemptDoc.id,
      examId: String(attempt.examId || ''),
      examTitle: String(attempt.examTitle || 'Secure examination'),
      score: Number(attempt.score || 0),
      maxScore: Number(attempt.maxScore || 0),
      percentage: Number(attempt.percentage || 0),
      totalQuestions: Number(attempt.totalQuestions || 0),
      correctCount: Number(attempt.correctCount || 0),
      incorrectCount: Number(attempt.incorrectCount || 0),
      unattemptedCount: Number(attempt.unattemptedCount || 0),
      partialCount: Number(attempt.partialCount || 0),
      elapsedSeconds: Number(attempt.elapsedSeconds || 0),
      durationMinutes: Number(attempt.durationMinutes || 0),
      submittedAt,
      autoSubmitted: attempt.autoSubmitted === true
    };
  }));
  return {
    attempts: rows.filter(Boolean).sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')))
  };
});

// Admin-only, audited re-evaluation of an individual submitted attempt.
// This does not change the published answer key or any other student's result.
exports.adminRegradeExamAttempt = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const attemptId = String(request.data?.attemptId || '').trim();
  const reason = String(request.data?.reason || '').trim();
  const questionResults = request.data?.questionResults;

  if (!attemptId) throw new HttpsError('invalid-argument', 'Attempt ID is required.');
  if (reason.length < 5 || reason.length > 500) {
    throw new HttpsError('invalid-argument', 'Enter a re-evaluation reason (5 to 500 characters).');
  }
  if (!Array.isArray(questionResults) || questionResults.length < 1 || questionResults.length > 300) {
    throw new HttpsError('invalid-argument', 'Question-level re-evaluation data is invalid.');
  }

  const attemptRef = db.doc(`examAttempts/${attemptId}`);
  const auditRef = db.collection('examRegradeAuditLogs').doc();
  const now = Timestamp.now();

  const result = await db.runTransaction(async (tx) => {
    const attemptSnap = await tx.get(attemptRef);
    if (!attemptSnap.exists) throw new HttpsError('not-found', 'Submitted examination attempt not found.');
    const attempt = attemptSnap.data();
    if (!attempt.sessionId || !attempt.examId) {
      throw new HttpsError('failed-precondition', 'This attempt does not contain the secure examination records needed for re-evaluation.');
    }

    const sessionRef = db.doc(`examSessions/${attempt.sessionId}`);
    const examRef = db.doc(`exams/${attempt.examId}`);
    const answerKeyRef = db.doc(`examAnswerKeys/${attempt.examId}`);
    const [sessionSnap, examSnap, answerKeySnap] = await Promise.all([
      tx.get(sessionRef), tx.get(examRef), tx.get(answerKeyRef)
    ]);
    if (!sessionSnap.exists || !examSnap.exists || !answerKeySnap.exists) {
      throw new HttpsError('failed-precondition', 'The original session, examination or private answer key is unavailable.');
    }

    const session = sessionSnap.data();
    const exam = examSnap.data();
    const answerKey = answerKeySnap.data().questions || [];
    const snapshot = Array.isArray(attempt.questionSnapshot) ? attempt.questionSnapshot : [];
    const order = Array.isArray(session.questionOrder)
      ? session.questionOrder
      : exam.questions.map((_, index) => index);

    if (session.status !== 'submitted' || session.attemptId !== attemptId) {
      throw new HttpsError('failed-precondition', 'Only the matching, submitted examination attempt can be re-evaluated.');
    }
    if (snapshot.length !== questionResults.length || order.length !== snapshot.length) {
      throw new HttpsError('invalid-argument', 'The supplied question results do not match the saved attempt.');
    }

    const previousSummary = {
      score: Number(attempt.score) || 0,
      maxScore: Number(attempt.maxScore) || 0,
      percentage: Number(attempt.percentage) || 0,
      correctCount: Number(attempt.correctCount) || 0,
      partialCount: Number(attempt.partialCount) || 0,
      incorrectCount: Number(attempt.incorrectCount) || 0,
      unattemptedCount: Number(attempt.unattemptedCount) || 0
    };

    const allowedStatuses = new Set(['correct', 'partial', 'incorrect', 'unattempted']);
    const nextSnapshot = [];
    const changes = [];
    const subjectBreakdown = {};
    const chapterBreakdown = {};
    const questionTypeBreakdown = {};
    let score = 0;
    let correctCount = 0;
    let partialCount = 0;
    let incorrectCount = 0;
    let unattemptedCount = 0;

    questionResults.forEach((submitted, displayIndex) => {
      if (!submitted || typeof submitted !== 'object' || Array.isArray(submitted)) {
        throw new HttpsError('invalid-argument', `Question ${displayIndex + 1} re-evaluation is invalid.`);
      }
      const marksAwarded = Number(submitted.marksAwarded);
      const status = String(submitted.status || '');
      if (!Number.isFinite(marksAwarded) || !allowedStatuses.has(status)) {
        throw new HttpsError('invalid-argument', `Question ${displayIndex + 1} needs valid marks and a valid evaluation status.`);
      }

      const originalIndex = order[displayIndex];
      const question = exam.questions?.[originalIndex];
      const key = answerKey[originalIndex];
      if (!question || !key) {
        throw new HttpsError('failed-precondition', `Question ${displayIndex + 1} or its answer key is unavailable.`);
      }

      const type = question.questionType || 'single';
      let maximum;
      let minimum;
      if (type === 'multiple') {
        maximum = Number(key.maxMarks);
        const rules = key.markingRules?.rules || [];
        minimum = key.markingRules?.allowNegativeScore
          ? Math.min(0, ...rules.map(rule => Number(rule.marks)).filter(Number.isFinite))
          : 0;
      } else if (type === 'numerical') {
        maximum = Number(key.numericalMarking?.correct);
        minimum = Number(key.numericalMarking?.incorrect ?? 0);
      } else {
        maximum = Number(session.markingScheme?.correct);
        minimum = Number(session.markingScheme?.incorrect ?? 0);
      }
      if (!Number.isFinite(maximum) || !Number.isFinite(minimum) ||
          marksAwarded > maximum || marksAwarded < minimum) {
        throw new HttpsError('invalid-argument', `Question ${displayIndex + 1} marks must be between ${minimum} and ${maximum} under the original marking scheme.`);
      }

      const oldQuestion = snapshot[displayIndex];
      const nextQuestion = { ...oldQuestion, status, marksAwarded };
      nextSnapshot.push(nextQuestion);
      const subject = String(oldQuestion.subject || question.subject || 'Other');
      const chapter = String(oldQuestion.chapter || question.chapter || '').trim();
      const questionType = question.questionType || 'single';
      if (!subjectBreakdown[subject]) {
        subjectBreakdown[subject] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
      }
      subjectBreakdown[subject].score += marksAwarded;
      subjectBreakdown[subject].total += 1;
      subjectBreakdown[subject][status] += 1;
      if (chapter) {
        if (!chapterBreakdown[chapter]) chapterBreakdown[chapter] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
        chapterBreakdown[chapter].score += marksAwarded;
        chapterBreakdown[chapter].total += 1;
        chapterBreakdown[chapter][status] += 1;
      }
      if (!questionTypeBreakdown[questionType]) questionTypeBreakdown[questionType] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
      questionTypeBreakdown[questionType].score += marksAwarded;
      questionTypeBreakdown[questionType].total += 1;
      questionTypeBreakdown[questionType][status] += 1;
      score += marksAwarded;

      if (oldQuestion.status !== status || Number(oldQuestion.marksAwarded || 0) !== marksAwarded) {
        changes.push({
          questionNumber: displayIndex + 1,
          previousStatus: String(oldQuestion.status || 'unknown'),
          previousMarks: Number(oldQuestion.marksAwarded) || 0,
          newStatus: status,
          newMarks: marksAwarded
        });
      }
      if (status === 'correct') correctCount += 1;
      else if (status === 'partial') partialCount += 1;
      else if (status === 'incorrect') incorrectCount += 1;
      else unattemptedCount += 1;
    });

    if (!changes.length) {
      throw new HttpsError('failed-precondition', 'No changes were made to this attempt.');
    }

    const roundedScore = Math.round(score * 100) / 100;
    const maxScore = Number(attempt.maxScore) || 0;
    const percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
    const nextSummary = {
      score: roundedScore,
      maxScore,
      percentage,
      correctCount,
      partialCount,
      incorrectCount,
      unattemptedCount
    };
    const regradeCount = Number(attempt.regradeCount) || 0;

    tx.update(attemptRef, {
      ...nextSummary,
      questionSnapshot: nextSnapshot,
      subjectBreakdown,
      chapterBreakdown,
      questionTypeBreakdown,
      regradeCount: regradeCount + 1,
      lastRegradedAt: now,
      lastRegradedBy: adminUid,
      lastRegradeType: 'individual',
      latestRegradeAuditId: auditRef.id
    });
    tx.create(auditRef, {
      attemptId,
      examId: attempt.examId,
      sessionId: attempt.sessionId,
      studentUid: attempt.studentUid,
      studentName: attempt.studentName || 'Student',
      studentClass: String(attempt.studentClass || ''),
      reason,
      actorUid: adminUid,
      actorEmail: request.auth?.token?.email || null,
      regradedAt: now,
      changedQuestionCount: changes.length,
      changes,
      before: previousSummary,
      after: nextSummary
    });

    return { attemptId, auditId: auditRef.id, changedQuestionCount: changes.length, ...nextSummary };
  });

  return result;
});

// Build a validated replacement answer key without accepting public-question edits.
function buildCorrectedAnswerKey(exam, currentKeys, corrections) {
  if (!Array.isArray(corrections) || corrections.length < 1 || corrections.length > 300) {
    throw new HttpsError('invalid-argument', 'Provide at least one valid question-level answer-key correction.');
  }
  if (!Array.isArray(exam.questions) || !Array.isArray(currentKeys) || exam.questions.length !== currentKeys.length) {
    throw new HttpsError('failed-precondition', 'The published question set and private answer key do not match.');
  }

  const nextKeys = currentKeys.map((key) => ({ ...key }));
  const seen = new Set();
  const normalizedChanges = [];

  for (const correction of corrections) {
    if (!correction || typeof correction !== 'object' || Array.isArray(correction)) {
      throw new HttpsError('invalid-argument', 'Each answer-key correction must be an object.');
    }
    const questionIndex = Number(correction.questionIndex);
    if (!Number.isInteger(questionIndex) || questionIndex < 0 || questionIndex >= exam.questions.length) {
      throw new HttpsError('invalid-argument', 'A correction contains an invalid question number.');
    }
    if (seen.has(questionIndex)) {
      throw new HttpsError('invalid-argument', 'A question can appear only once in a correction.');
    }
    seen.add(questionIndex);

    const question = exam.questions[questionIndex];
    const currentKey = currentKeys[questionIndex] || {};
    const type = question.questionType || 'single';
    const submittedKeys = Object.keys(correction).filter((key) => key !== 'questionIndex');
    const allowed = type === 'single'
      ? ['correctIndex']
      : type === 'multiple'
        ? ['correctIndices', 'maxMarks', 'markingRules']
        : type === 'numerical'
          ? ['correctAnswer', 'tolerance']
          : [];
    if (!allowed.length || !submittedKeys.length || submittedKeys.some((key) => !allowed.includes(key))) {
      throw new HttpsError('invalid-argument', 'Question ' + (questionIndex + 1) + ' contains unsupported answer-key fields.');
    }

    const subject = String(question.subject || exam.subjects?.[0] || 'Mathematics');
    const candidate = {
      questionType: type,
      text: String(question.text || ''),
      subject,
      ...(Array.isArray(question.options) ? { options: question.options } : {}),
      ...currentKey
    };
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(correction, key)) candidate[key] = correction[key];
    }

    let normalized;
    try {
      normalized = validateAndNormalizeQuestion(candidate, questionIndex, [subject]);
    } catch (error) {
      if (error instanceof QuestionValidationError) {
        throw new HttpsError('invalid-argument', 'Question ' + (questionIndex + 1) + ': ' + error.message);
      }
      throw error;
    }

    nextKeys[questionIndex] = normalized.privateQuestion;
    const beforeChangedFields = {};
    const afterChangedFields = {};
    submittedKeys.forEach((key) => {
      beforeChangedFields[key] = currentKey[key];
      afterChangedFields[key] = normalized.privateQuestion[key];
    });
    normalizedChanges.push({
      questionIndex,
      questionNumber: questionIndex + 1,
      questionType: type,
      before: beforeChangedFields,
      after: afterChangedFields
    });
  }

  return { questions: nextKeys, changes: normalizedChanges };
}

function calculateSubmittedAttemptResult(exam, answerKey, session, attempt) {
  const order = Array.isArray(session.questionOrder) ? session.questionOrder : [];
  const answers = attempt.answers;
  if (!Array.isArray(answers) || answers.length !== order.length || order.length !== session.questionCount) {
    throw new HttpsError('failed-precondition', 'A submitted attempt has incomplete saved answers.');
  }
  const displayQuestions = order.map((originalIndex) => exam.questions?.[originalIndex]);
  if (!displayQuestions.length || displayQuestions.some((question) => !question)) {
    throw new HttpsError('failed-precondition', 'A submitted attempt does not match the published question set.');
  }
  try {
    validateLegacyAnswersForQuestions(displayQuestions, answers);
  } catch (error) {
    if (error instanceof QuestionValidationError) throw new HttpsError('failed-precondition', error.message);
    throw error;
  }

  let responses;
  try {
    responses = normalizeTypedResponses(displayQuestions, attempt.responses, session.responses);
  } catch (error) {
    if (error instanceof QuestionValidationError) throw new HttpsError('failed-precondition', error.message);
    throw error;
  }

  const markingScheme = session.markingScheme || exam.markingScheme || { correct: 4, incorrect: -1, unattempted: 0 };
  const isSchemaV2 = exam.schemaVersion === 2 || session.schemaVersion === 2;
  let score = 0;
  let correctCount = 0;
  let partialCount = 0;
  let incorrectCount = 0;
  let unattemptedCount = 0;
  const subjectBreakdown = {};
  const chapterBreakdown = {};
  const questionTypeBreakdown = {};

  const questionSnapshot = order.map((originalIndex, displayIndex) => {
    const question = exam.questions[originalIndex];
    const key = answerKey[originalIndex];
    if (!key) throw new HttpsError('failed-precondition', 'The private answer key is incomplete.');
    const selected = answers[displayIndex];
    const response = responses[displayIndex];
    const subject = question.subject || 'Other';
    const chapter = String(question.chapter || '').trim();
    const questionType = question.questionType || 'single';
    let grade;
    try {
      grade = gradeQuestionResponse(question, key, selected, response, markingScheme);
    } catch (error) {
      if (error instanceof QuestionValidationError) throw new HttpsError('failed-precondition', error.message);
      throw error;
    }

    const earned = Number(grade.marksAwarded);
    const status = grade.status;
    if (!Number.isFinite(earned) || !['correct', 'partial', 'incorrect', 'unattempted'].includes(status)) {
      throw new HttpsError('failed-precondition', 'The grading engine returned an invalid result.');
    }
    score += earned;
    if (status === 'correct') correctCount += 1;
    else if (status === 'partial') partialCount += 1;
    else if (status === 'incorrect') incorrectCount += 1;
    else unattemptedCount += 1;

    if (!subjectBreakdown[subject]) {
      subjectBreakdown[subject] = isSchemaV2
        ? { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 }
        : { score: 0, correct: 0, incorrect: 0, unattempted: 0, total: 0 };
    }
    subjectBreakdown[subject].score += earned;
    subjectBreakdown[subject].total += 1;
    subjectBreakdown[subject][status] += 1;
    if (chapter) {
      if (!chapterBreakdown[chapter]) chapterBreakdown[chapter] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
      chapterBreakdown[chapter].score += earned;
      chapterBreakdown[chapter].total += 1;
      chapterBreakdown[chapter][status] += 1;
    }
    if (!questionTypeBreakdown[questionType]) questionTypeBreakdown[questionType] = { score: 0, correct: 0, partial: 0, incorrect: 0, unattempted: 0, total: 0 };
    questionTypeBreakdown[questionType].score += earned;
    questionTypeBreakdown[questionType].total += 1;
    questionTypeBreakdown[questionType][status] += 1;

    if (!isSchemaV2 || (question.questionType || 'single') === 'single') {
      return {
        text: question.text, options: question.options, subject, ...(chapter ? { chapter } : {}), selectedIndex: selected,
        correctIndex: Number(key.correctIndex), explanation: String(key.explanation || ''),
        status, marksAwarded: earned
      };
    }
    if (question.questionType === 'multiple') {
      return {
        questionType: 'multiple', text: question.text, options: question.options, subject, ...(chapter ? { chapter } : {}),
        selectedIndices: response?.selectedIndices || [], correctIndices: key.correctIndices,
        explanation: String(key.explanation || ''), status, marksAwarded: earned
      };
    }
    return {
      questionType: 'numerical', text: question.text, subject, ...(chapter ? { chapter } : {}),
      response: response?.value || '', correctAnswer: key.correctAnswer, tolerance: key.tolerance,
      explanation: String(key.explanation || ''), status, marksAwarded: earned
    };
  });

  const maxScore = exam.questions.reduce((sum, question, index) => {
    const key = answerKey[index] || {};
    if (question.questionType === 'multiple') return sum + Number(key.maxMarks || 0);
    if (question.questionType === 'numerical') return sum + Number(key.numericalMarking?.correct || 0);
    return sum + Number(markingScheme.correct);
  }, 0);
  const roundedScore = Math.round(score * 100) / 100;
  const roundedMaxScore = Math.round(maxScore * 100) / 100;
  const percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;

  return {
    score: roundedScore,
    maxScore: roundedMaxScore,
    percentage,
    correctCount,
    incorrectCount,
    unattemptedCount,
    ...(isSchemaV2 ? { partialCount, responses } : {}),
    answers,
    questionSnapshot,
    subjectBreakdown,
    chapterBreakdown,
    questionTypeBreakdown
  };
}

async function prepareAnswerKeyCorrectionPlan(examId, corrections, get) {
  const examRef = db.doc('exams/' + examId);
  const keyRef = db.doc('examAnswerKeys/' + examId);
  const attemptQuery = db.collection('examAttempts').where('examId', '==', examId);
  const [examSnap, keySnap, attemptsSnap] = await Promise.all([
    get(examRef), get(keyRef), get(attemptQuery)
  ]);
  if (!examSnap.exists || !keySnap.exists) {
    throw new HttpsError('not-found', 'The examination or its private answer key was not found.');
  }
  if (attemptsSnap.size > 200) {
    throw new HttpsError('resource-exhausted', 'This examination has more than 200 submitted attempts. No changes were made. A larger batch re-evaluation workflow is required.');
  }

  const exam = examSnap.data();
  const currentKeys = keySnap.data().questions || [];
  const updated = buildCorrectedAnswerKey(exam, currentKeys, corrections);
  const attemptDocs = attemptsSnap.docs;
  const sessionSnaps = await Promise.all(attemptDocs.map((attemptDoc) => {
    const sessionId = String(attemptDoc.data().sessionId || '');
    if (!sessionId) throw new HttpsError('failed-precondition', 'A submitted attempt is missing its original session ID.');
    return get(db.doc('examSessions/' + sessionId));
  }));

  const attempts = [];
  let scoreChangedCount = 0;
  const scoreChanges = [];
  for (let index = 0; index < attemptDocs.length; index += 1) {
    const attemptDoc = attemptDocs[index];
    const attempt = attemptDoc.data();
    const sessionSnap = sessionSnaps[index];
    if (!sessionSnap.exists) throw new HttpsError('failed-precondition', 'The original session for attempt ' + attemptDoc.id + ' is unavailable.');
    const session = sessionSnap.data();
    if (session.status !== 'submitted' || session.attemptId !== attemptDoc.id || session.examId !== examId) {
      throw new HttpsError('failed-precondition', 'Attempt ' + attemptDoc.id + ' is not linked to a completed session.');
    }
    const next = calculateSubmittedAttemptResult(exam, updated.questions, session, attempt);
    const oldScore = Number(attempt.score) || 0;
    const scoreChanged = Math.abs(oldScore - next.score) > 0.000001;
    if (scoreChanged) scoreChangedCount += 1;
    scoreChanges.push({
      attemptId: attemptDoc.id,
      studentName: String(attempt.studentName || 'Student'),
      studentClass: String(attempt.studentClass || ''),
      previousScore: oldScore,
      revisedScore: next.score,
      scoreChanged
    });
    attempts.push({ ref: attemptDoc.ref, id: attemptDoc.id, data: attempt, next });
  }

  return {
    examRef, keyRef, exam, currentKeys, updatedKeys: updated.questions,
    changes: updated.changes, attempts, scoreChangedCount, scoreChanges,
    keyUpdatedAtMillis: keySnap.data().updatedAt?.toMillis?.() || 0
  };
}

// Admin-only dry run. It calculates the impact but does not write any data.
exports.adminPreviewExamAnswerKeyCorrection = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const examId = String(request.data?.examId || '').trim();
  const reason = String(request.data?.reason || '').trim();
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  if (reason.length < 5 || reason.length > 500) {
    throw new HttpsError('invalid-argument', 'Enter a reason for the answer-key correction (5 to 500 characters).');
  }
  const plan = await prepareAnswerKeyCorrectionPlan(
    examId, request.data?.corrections, (ref) => ref.get()
  );
  return {
    examId,
    keyUpdatedAtMillis: plan.keyUpdatedAtMillis,
    correctedQuestionCount: plan.changes.length,
    affectedAttemptCount: plan.attempts.length,
    scoreChangedCount: plan.scoreChangedCount,
    scoreChanges: plan.scoreChanges.filter((item) => item.scoreChanged).slice(0, 100)
  };
});

// Admin-only atomic answer-key correction and batch re-evaluation.
// One Firestore transaction updates the private key, every submitted result and its audit record.
exports.adminApplyExamAnswerKeyCorrection = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const examId = String(request.data?.examId || '').trim();
  const reason = String(request.data?.reason || '').trim();
  const expectedKeyUpdatedAtMillis = Number(request.data?.expectedKeyUpdatedAtMillis);
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  if (reason.length < 5 || reason.length > 500) {
    throw new HttpsError('invalid-argument', 'Enter a reason for the answer-key correction (5 to 500 characters).');
  }
  if (!Number.isFinite(expectedKeyUpdatedAtMillis) || expectedKeyUpdatedAtMillis < 0) {
    throw new HttpsError('invalid-argument', 'Preview the correction again before applying it.');
  }

  const auditRef = db.collection('examAnswerKeyAuditLogs').doc();
  const now = Timestamp.now();
  const result = await db.runTransaction(async (tx) => {
    const plan = await prepareAnswerKeyCorrectionPlan(
      examId, request.data?.corrections, (ref) => tx.get(ref)
    );
    if (plan.keyUpdatedAtMillis !== expectedKeyUpdatedAtMillis) {
      throw new HttpsError('failed-precondition', 'The answer key changed after your preview. Preview the correction again before applying it.');
    }

    tx.update(plan.keyRef, { questions: plan.updatedKeys, updatedAt: now });
    const affectedAttemptResults = [];
    for (const item of plan.attempts) {
      const regradeCount = Number(item.data.regradeCount) || 0;
      tx.update(item.ref, {
        ...item.next,
        regradeCount: regradeCount + 1,
        lastRegradedAt: now,
        lastRegradedBy: adminUid,
        lastRegradeType: 'answer-key-correction',
        latestRegradeAuditId: auditRef.id
      });
      affectedAttemptResults.push({
        attemptId: item.id,
        studentUid: String(item.data.studentUid || ''),
        studentName: String(item.data.studentName || 'Student'),
        studentClass: String(item.data.studentClass || ''),
        previousScore: Number(item.data.score) || 0,
        revisedScore: item.next.score,
        previousPercentage: Number(item.data.percentage) || 0,
        revisedPercentage: item.next.percentage
      });
    }

    tx.create(auditRef, {
      examId,
      examTitle: String(plan.exam.title || 'Secure Examination'),
      reason,
      actorUid: adminUid,
      actorEmail: request.auth?.token?.email || null,
      correctedAt: now,
      correctedQuestionCount: plan.changes.length,
      corrections: plan.changes,
      affectedAttemptCount: plan.attempts.length,
      scoreChangedCount: plan.scoreChangedCount,
      affectedAttemptResults
    });

    return {
      auditId: auditRef.id,
      correctedQuestionCount: plan.changes.length,
      affectedAttemptCount: plan.attempts.length,
      scoreChangedCount: plan.scoreChangedCount
    };
  });
  return result;
});

// Admin-only, one-way release of correct answers and explanations for a published examination.
exports.adminReleaseExamAnswers = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const examId = String(request.data?.examId || '').trim();
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  const examRef = db.doc('exams/' + examId);
  const auditRef = db.collection('examAnswerReleaseAuditLogs').doc();
  return db.runTransaction(async tx => {
    const examSnap = await tx.get(examRef);
    if (!examSnap.exists) throw new HttpsError('not-found', 'Examination not found.');
    const exam = examSnap.data();
    const policy = ['immediate','after_scheduled_end','admin_manual'].includes(exam.answerReleasePolicy)
      ? exam.answerReleasePolicy : 'immediate';
    if (policy === 'immediate') return { released: true, alreadyReleased: true, policy };
    if (exam.answersReleased === true) return { released: true, alreadyReleased: true, policy };
    if (exam.status === 'draft') throw new HttpsError('failed-precondition', 'Publish the examination before releasing answers.');
    const now = Timestamp.now();
    tx.update(examRef, {
      answersReleased: true, answersReleasedAt: now, answersReleasedBy: adminUid,
      updatedAt: FieldValue.serverTimestamp()
    });
    tx.create(auditRef, {
      examId, examTitle: String(exam.title || 'Secure Examination'), policy,
      actorUid: adminUid, actorEmail: request.auth?.token?.email || null,
      releasedAt: now, action: 'release_answers'
    });
    return { released: true, alreadyReleased: false, policy, auditId: auditRef.id };
  });
});

// Admin-only retrieval of the full audit trail for one submitted attempt.
exports.adminGetExamAttemptAudit = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const attemptId = String(request.data?.attemptId || '').trim();
  if (!attemptId) throw new HttpsError('invalid-argument', 'Attempt ID is required.');
  const attemptSnap = await db.doc('examAttempts/' + attemptId).get();
  if (!attemptSnap.exists) throw new HttpsError('not-found', 'Submitted examination attempt not found.');
  const attempt = attemptSnap.data();

  const [individualSnap, answerKeySnap] = await Promise.all([
    db.collection('examRegradeAuditLogs').where('attemptId', '==', attemptId).get(),
    db.collection('examAnswerKeyAuditLogs').where('examId', '==', attempt.examId).get()
  ]);

  const events = individualSnap.docs.map((doc) => {
    const audit = doc.data();
    return {
      auditId: doc.id,
      type: 'individual',
      reason: audit.reason || '',
      actorEmail: audit.actorEmail || '',
      actorUid: audit.actorUid || '',
      timestampMillis: audit.regradedAt?.toMillis?.() || 0,
      before: audit.before || {},
      after: audit.after || {},
      changes: audit.changes || []
    };
  });

  answerKeySnap.docs.forEach((doc) => {
    const audit = doc.data();
    const attemptResult = (audit.affectedAttemptResults || []).find((item) => item.attemptId === attemptId);
    if (!attemptResult) return;
    events.push({
      auditId: doc.id,
      type: 'answer-key-correction',
      reason: audit.reason || '',
      actorEmail: audit.actorEmail || '',
      actorUid: audit.actorUid || '',
      timestampMillis: audit.correctedAt?.toMillis?.() || 0,
      before: { score: attemptResult.previousScore, percentage: attemptResult.previousPercentage },
      after: { score: attemptResult.revisedScore, percentage: attemptResult.revisedPercentage },
      correctedQuestions: (audit.corrections || []).map((item) => ({
        questionNumber: item.questionNumber,
        questionType: item.questionType,
        before: item.before,
        after: item.after
      }))
    });
  });

  events.sort((a, b) => b.timestampMillis - a.timestampMillis);
  return { attemptId, events };
});



// Test Series v1: series metadata maps existing Secure CBT exam IDs.
// Client access to these collections remains denied by the default Firestore rule;
// all reads/writes below use trusted callable functions.
function normalizeTestSeriesTests(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 200) {
    throw new HttpsError('invalid-argument', 'Add between 1 and 200 examination mappings.');
  }
  const seen = new Set();
  return input.map((item, index) => {
    const examId = String(item?.examId || '').trim();
    const category = String(item?.category || '').trim();
    const order = Number(item?.order ?? index + 1);
    if (!examId || !category || category.length > 80 || !Number.isInteger(order) || order < 1 || order > 500) {
      throw new HttpsError('invalid-argument', 'Each mapped test needs an examination, category and valid order.');
    }
    if (seen.has(examId)) throw new HttpsError('invalid-argument', 'An examination can appear only once in a test series.');
    seen.add(examId);
    return { examId, category, order };
  }).sort((a, b) => a.category.localeCompare(b.category) || a.order - b.order);
}

exports.adminListTestSeriesExams = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const snapshot = await db.collection('exams').get();
  const exams = snapshot.docs.map(doc => {
    const exam = doc.data();
    return {
      id: doc.id,
      accessType: ['pmc','commercial','both'].includes(exam.accessType) ? exam.accessType : 'pmc',
      title: String(exam.title || 'Untitled examination'),
      targetClass: String(exam.targetClass || ''),
      status: String(exam.status || 'draft'),
      subjects: Array.isArray(exam.subjects) ? exam.subjects : [],
      totalQuestions: Number(exam.totalQuestions || exam.questions?.length || 0),
      durationMinutes: Number(exam.durationMinutes || 0),
      scheduledStart: exam.scheduledStart?.toDate?.()?.toISOString?.() || null,
      scheduledEnd: exam.scheduledEnd?.toDate?.()?.toISOString?.() || null,
      manuallyClosed: exam.manuallyClosed === true
    };
  }).sort((a, b) => a.title.localeCompare(b.title));
  return { exams };
});

exports.adminListTestSeries = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const snapshot = await db.collection('testSeries').get();
  const series = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }))
    .sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  return { series };
});

exports.adminSaveTestSeries = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const data = request.data || {};
  const title = String(data.title || '').trim();
  const description = String(data.description || '').trim();
  const subject = String(data.subject || '').trim();
  const pricePaise = Number(data.pricePaise ?? 0);
  if (!Number.isSafeInteger(pricePaise) || pricePaise < 0 || pricePaise > MAX_SERIES_PRICE_PAISE
    || (pricePaise > 0 && pricePaise < 100)) {
    throw new HttpsError('invalid-argument', 'Set a price of ₹1 to ₹1,00,000, or leave it at zero to keep the series free/non-purchasable.');
  }
  if (!title || title.length > 120 || !subject || subject.length > 50 || description.length > 1000) {
    throw new HttpsError('invalid-argument', 'Enter a title, subject and a description under 1,000 characters.');
  }
  const tests = normalizeTestSeriesTests(data.tests);
  const examSnapshots = await Promise.all(tests.map(test => db.doc('exams/' + test.examId).get()));
  examSnapshots.forEach((snapshot, index) => {
    if (!snapshot.exists) throw new HttpsError('not-found', 'Mapped examination ' + tests[index].examId + ' was not found.');
    const exam = snapshot.data();
    if (exam.status !== 'published') {
      throw new HttpsError('failed-precondition', 'Only published examinations can be mapped into a commercial Test Series. Publish the examination first.');
    }
    if (exam.manuallyClosed === true) {
      throw new HttpsError('failed-precondition', 'A manually closed examination cannot be mapped into a commercial Test Series.');
    }
    const audience = ['pmc', 'commercial', 'both'].includes(exam.accessType) ? exam.accessType : 'pmc';
    if (audience !== 'commercial' && audience !== 'both') {
      throw new HttpsError('failed-precondition', 'Only Commercial or Both-audience examinations can be mapped into a commercial Test Series. Duplicate an internal PMC examination for commercial use.');
    }
    if (!Array.isArray(exam.subjects) || !exam.subjects.includes(subject)) {
      throw new HttpsError('failed-precondition', 'Mapped examination "' + String(exam.title || tests[index].examId) + '" does not include the selected subject.');
    }
  });
  const seriesRef = data.seriesId
    ? db.doc('testSeries/' + String(data.seriesId))
    : db.collection('testSeries').doc();
  const now = FieldValue.serverTimestamp();
  const record = {
    title, description, subject, tests, pricePaise,
    active: data.active === true,
    updatedAt: now,
    updatedBy: adminUid,
    ...(data.seriesId ? {} : { createdAt: now, createdBy: adminUid })
  };
  await seriesRef.set(record, { merge: true });
  return { seriesId: seriesRef.id, active: record.active, mappedTests: tests.length };
});

// Public catalogue returns metadata only; question papers and answer keys remain private.
exports.getPublicTestSeries = onCall({ region: REGION }, async () => {
  const [seriesSnapshot, examSnapshot] = await Promise.all([
    db.collection('testSeries').where('active', '==', true).get(),
    db.collection('exams').where('status', '==', 'published').get()
  ]);
  const exams = new Map(examSnapshot.docs.map(doc => [doc.id, doc.data()]));
  const series = seriesSnapshot.docs.map(doc => {
    const record = doc.data();
    const tests = (Array.isArray(record.tests) ? record.tests : []).map(item => {
      const exam = exams.get(String(item.examId));
      const audience = ['pmc', 'commercial', 'both'].includes(exam?.accessType) ? exam.accessType : 'pmc';
      if (!exam || exam.manuallyClosed === true || (audience !== 'commercial' && audience !== 'both')) return null;
      return { category: String(item.category || 'Other'), order: Number(item.order || 1),
        title: String(exam.title || 'Secure examination'), targetClass: String(exam.targetClass || ''),
        totalQuestions: Number(exam.totalQuestions || exam.questions?.length || 0),
        durationMinutes: Number(exam.durationMinutes || 0) };
    }).filter(Boolean).sort((x,y) => x.category.localeCompare(y.category) || x.order-y.order);
    if (!tests.length) return null;
    return { id: doc.id, title: String(record.title || 'Test Series'),
      description: String(record.description || ''), subject: String(record.subject || ''), pricePaise: Number.isSafeInteger(record.pricePaise) ? record.pricePaise : 0, tests };
  }).filter(Boolean);
  return { series };
});

exports.getMyTestSeries = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const student = await requireApprovedStudent(uid);
  const [seriesSnapshot, examSnapshot] = await Promise.all([
    db.collection('testSeries').where('active', '==', true).get(),
    db.collection('exams').where('targetClass', '==', String(student.class || '')).where('status', '==', 'published').get()
  ]);
  const availableExams = new Map(examSnapshot.docs.map(doc => [doc.id, doc.data()]));
  const series = seriesSnapshot.docs.map(doc => {
    const record = doc.data();
    const tests = (Array.isArray(record.tests) ? record.tests : [])
      .filter(item => {
        const exam = availableExams.get(String(item.examId));
        const audience = ['pmc', 'commercial', 'both'].includes(exam?.accessType) ? exam.accessType : 'pmc';
        return exam && audience === 'both'
          && (exam.assignmentMode !== 'selected'
            || (Array.isArray(exam.assignedStudentUids) && exam.assignedStudentUids.includes(uid)));
      })
      .map(item => {
        const exam = availableExams.get(String(item.examId));
        return {
          examId: String(item.examId),
          category: String(item.category || 'Other'),
          order: Number(item.order || 1),
          title: String(exam.title || 'Secure examination'),
          totalQuestions: Number(exam.totalQuestions || exam.questions?.length || 0),
          durationMinutes: Number(exam.durationMinutes || 0),
          scheduledStart: exam.scheduledStart?.toDate?.()?.toISOString?.() || null,
          scheduledEnd: exam.scheduledEnd?.toDate?.()?.toISOString?.() || null,
          manuallyClosed: exam.manuallyClosed === true
        };
      }).sort((a, b) => a.category.localeCompare(b.category) || a.order - b.order);
    return {
      id: doc.id,
      title: String(record.title || 'Test Series'),
      description: String(record.description || ''),
      subject: String(record.subject || ''),
      tests
    };
  }).filter(item => item.tests.length > 0);
  return { series };
});


// Commercial student identity is deliberately separate from PMC enrolment.
// This profile does not grant access to exams; paid entitlements are a later phase.
function normalizeCommercialStudentProfile(data) {
  const fullName = String(data?.fullName || '').trim().replace(/\s+/g, ' ');
  const studentClass = String(data?.class || '').trim();
  if (fullName.length < 2 || fullName.length > 100) {
    throw new HttpsError('invalid-argument', 'Enter a name between 2 and 100 characters.');
  }
  if (studentClass && !/^(6|7|8|9|10|11|12|Dropper|Other)$/i.test(studentClass)) {
    throw new HttpsError('invalid-argument', 'Choose a valid academic level or leave it blank.');
  }
  return { fullName, class: studentClass };
}

exports.completeCommercialStudentRegistration = onCall({ region: REGION }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const profile = normalizeCommercialStudentProfile(request.data || {});
  const profileRef = db.doc('commercialStudents/' + uid);
  const now = FieldValue.serverTimestamp();
  let result;
  let created = false;
  await db.runTransaction(async tx => {
    const existingSnap = await tx.get(profileRef);
    if (existingSnap.exists) {
      const existing = existingSnap.data();
      if (existing.accountStatus === 'suspended') {
        throw new HttpsError('permission-denied', 'This commercial account is suspended. Please contact PMC.');
      }
      requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, existing.email);
      result = {
        uid,
        fullName: String(existing.fullName || profile.fullName),
        email,
        class: String(existing.class || profile.class),
        accountStatus: 'active'
      };
      return;
    }
    const record = {
      uid,
      fullName: profile.fullName,
      email,
      class: profile.class,
      accountStatus: 'active',
      emailVerified: true,
      profileVersion: 1,
      createdAt: now,
      updatedAt: now
    };
    tx.create(profileRef, record);
    created = true;
    result = { uid, fullName: profile.fullName, email, class: profile.class, accountStatus: 'active' };
  });
  return { profile: result, created };
});

exports.getCommercialStudentProfile = onCall({ region: REGION }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const snapshot = await db.doc('commercialStudents/' + uid).get();
  if (!snapshot.exists) throw new HttpsError('not-found', 'Commercial profile not found. Complete commercial registration first.');
  const profile = snapshot.data();
  if (profile.accountStatus !== 'active') {
    throw new HttpsError('permission-denied', 'This commercial account is not active. Please contact PMC.');
  }
  requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, profile.email);
  return {
    profile: {
      uid,
      fullName: String(profile.fullName || ''),
      email: String(profile.email || ''),
      class: String(profile.class || ''),
      accountStatus: 'active'
    }
  };
});


// Razorpay V1: payment verification records payment only; purchase entitlements are a later phase.

function normalizeEntitlementReason(value, action) {
  const reason = String(value || '').trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new HttpsError('invalid-argument', 'Enter a reason (5 to 500 characters) for this ' + action + ' action.');
  }
  return reason;
}

exports.getMyCommercialTestSeries = onCall({ region: REGION }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const profileSnap = await db.doc('commercialStudents/' + uid).get();
  if (!profileSnap.exists || profileSnap.data().accountStatus !== 'active') {
    throw new HttpsError('permission-denied', 'Your active commercial student profile is required.');
  }
  requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, profileSnap.data().email || email);
  const entitlementSnap = await db.collection('commercialEntitlements').where('uid', '==', uid).where('status', '==', 'active').get();
  const entries = await Promise.all(entitlementSnap.docs.map(async doc => {
    const entitlement = doc.data();
    const seriesSnap = await db.doc('testSeries/' + String(entitlement.seriesId)).get();
    const series = seriesSnap.exists ? seriesSnap.data() : {};
    const mappings = Array.isArray(entitlement.testsSnapshot)
      ? entitlement.testsSnapshot
      : (Array.isArray(series.tests) ? series.tests : []);
    if (!seriesSnap.exists && !Array.isArray(entitlement.testsSnapshot)) return null;
    const exams = await Promise.all(mappings.map(async item => {
      const examSnap = await db.doc('exams/' + String(item.examId || '')).get();
      if (!examSnap.exists) return null;
      const exam = examSnap.data();
      // This list is derived from the buyer's entitlement snapshot. The current
      // exam audience is descriptive for new access, not a retroactive revocation.
      if (exam.status !== 'published') return null;
      return {
        examId: examSnap.id, category: String(item.category || 'Other'), order: Number(item.order || 1),
        title: String(exam.title || 'Secure examination'), targetClass: String(exam.targetClass || ''),
        totalQuestions: Number(exam.totalQuestions || exam.questions?.length || 0),
        durationMinutes: Number(exam.durationMinutes || 0),
        instructions: String(exam.instructions || ''),
        markingScheme: exam.markingScheme || { correct: 4, incorrect: -1, unattempted: 0 },
        scheduledStart: exam.scheduledStart?.toDate?.()?.toISOString?.() || null,
        scheduledEnd: exam.scheduledEnd?.toDate?.()?.toISOString?.() || null,
        manuallyClosed: exam.manuallyClosed === true
      };
    }));
    return {
      id: String(entitlement.seriesId), entitlementId: doc.id,
      title: String(entitlement.seriesTitle || series.title || 'Test Series'),
      description: String(entitlement.seriesDescription || series.description || ''),
      subject: String(entitlement.seriesSubject || series.subject || ''),
      purchasedAt: entitlement.purchasedAt?.toDate?.()?.toISOString?.() || null,
      tests: exams.filter(Boolean).sort((a,b) => a.category.localeCompare(b.category) || a.order-b.order)
    };
  }));
  return { series: entries.filter(Boolean) };
});

exports.adminListCommercialEntitlements = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);
  const uidFilter = String(request.data?.uid || '').trim();
  let query = db.collection('commercialEntitlements');
  if (uidFilter) query = query.where('uid', '==', uidFilter);
  const snapshot = await query.limit(200).get();
  const rows = await Promise.all(snapshot.docs.map(async doc => {
    const item = doc.data();
    const [profileSnap, seriesSnap] = await Promise.all([
      db.doc('commercialStudents/' + String(item.uid || '')).get(),
      db.doc('testSeries/' + String(item.seriesId || '')).get()
    ]);
    return {
      id: doc.id, uid: String(item.uid || ''), studentName: String(profileSnap.data()?.fullName || 'Unknown student'),
      email: String(profileSnap.data()?.email || ''), studentClass: String(profileSnap.data()?.class || ''),
      seriesId: String(item.seriesId || ''), seriesTitle: String(seriesSnap.data()?.title || item.seriesTitle || 'Test Series'),
      status: String(item.status || 'active'), grantSource: String(item.grantSource || ''),
      paymentId: String(item.paymentId || ''), amountPaise: Number(item.amountPaise || 0),
      updatedAt: item.updatedAt?.toDate?.()?.toISOString?.() || null
    };
  }));
  rows.sort((a,b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { entitlements: rows };
});

exports.adminGrantCommercialEntitlement = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const uid = String(request.data?.uid || '').trim();
  const seriesId = String(request.data?.seriesId || '').trim();
  const reason = normalizeEntitlementReason(request.data?.reason, 'grant');
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(uid) || !/^[A-Za-z0-9_-]{1,150}$/.test(seriesId)) {
    throw new HttpsError('invalid-argument', 'Choose a valid commercial student and test series.');
  }
  const profileRef = db.doc('commercialStudents/' + uid);
  const seriesRef = db.doc('testSeries/' + seriesId);
  const entitlementRef = db.doc('commercialEntitlements/' + commercialEntitlementId(uid, seriesId));
  const auditRef = db.collection('commercialEntitlementAuditLogs').doc();
  await db.runTransaction(async tx => {
    const [profileSnap, seriesSnap, entitlementSnap] = await Promise.all([
      tx.get(profileRef), tx.get(seriesRef), tx.get(entitlementRef)
    ]);
    if (!profileSnap.exists || profileSnap.data().accountStatus !== 'active') throw new HttpsError('failed-precondition', 'The target commercial student profile is not active.');
    if (!seriesSnap.exists) throw new HttpsError('not-found', 'Test series not found.');
    const previous = entitlementSnap.exists ? entitlementSnap.data() : null;
    if (previous?.status === 'active') throw new HttpsError('already-exists', 'This student already has active access to this series.');
    const now = FieldValue.serverTimestamp();
    const series = seriesSnap.data();
    const testsSnapshot = Array.isArray(previous?.testsSnapshot)
      ? previous.testsSnapshot
      : (Array.isArray(series.tests) ? series.tests.map(item => ({
        examId: String(item.examId || ''), category: String(item.category || 'Other'), order: Number(item.order || 1)
      })) : []);
    tx.set(entitlementRef, {
      uid, seriesId, seriesTitle: String(previous?.seriesTitle || series.title || 'Test Series'),
      seriesDescription: String(previous?.seriesDescription || series.description || ''),
      seriesSubject: String(previous?.seriesSubject || series.subject || ''),
      testsSnapshot,
      status: 'active', grantSource: 'admin', grantedBy: adminUid, grantReason: reason,
      createdAt: previous?.createdAt || now, updatedAt: now, restoredAt: previous ? now : null
    }, { merge: true });
    tx.create(auditRef, { entitlementId: entitlementRef.id, uid, seriesId, action: previous ? 'admin_restore_grant' : 'admin_grant',
      actorUid: adminUid, reason, previousStatus: previous?.status || null, newStatus: 'active', createdAt: now });
  });
  return { granted: true, entitlementId: entitlementRef.id };
});

exports.adminRevokeCommercialEntitlement = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const entitlementId = String(request.data?.entitlementId || '').trim();
  const reason = normalizeEntitlementReason(request.data?.reason, 'revoke');
  if (!/^[a-f0-9]{64}$/.test(entitlementId)) throw new HttpsError('invalid-argument', 'Choose a valid entitlement.');
  const entitlementRef = db.doc('commercialEntitlements/' + entitlementId);
  const auditRef = db.collection('commercialEntitlementAuditLogs').doc();
  await db.runTransaction(async tx => {
    const snap = await tx.get(entitlementRef);
    if (!snap.exists) throw new HttpsError('not-found', 'Entitlement not found.');
    const item = snap.data();
    if (item.status !== 'active') throw new HttpsError('failed-precondition', 'Only active entitlements can be revoked.');
    const now = FieldValue.serverTimestamp();
    tx.update(entitlementRef, { status: 'revoked', revokedAt: now, revokedBy: adminUid,
      revocationReason: reason, updatedAt: now });
    tx.create(auditRef, { entitlementId, uid: item.uid, seriesId: item.seriesId,
      action: 'admin_revoke', actorUid: adminUid, reason, previousStatus: 'active',
      newStatus: 'revoked', paymentId: item.paymentId || null, createdAt: now });
  });
  return { revoked: true, entitlementId };
});

exports.adminRestoreCommercialEntitlement = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);
  const entitlementId = String(request.data?.entitlementId || '').trim();
  const reason = normalizeEntitlementReason(request.data?.reason, 'restore');
  if (!/^[a-f0-9]{64}$/.test(entitlementId)) throw new HttpsError('invalid-argument', 'Choose a valid entitlement.');
  const entitlementRef = db.doc('commercialEntitlements/' + entitlementId);
  const auditRef = db.collection('commercialEntitlementAuditLogs').doc();
  await db.runTransaction(async tx => {
    const snap = await tx.get(entitlementRef);
    if (!snap.exists) throw new HttpsError('not-found', 'Entitlement not found.');
    const item = snap.data();
    if (item.status !== 'revoked') throw new HttpsError('failed-precondition', 'Only revoked entitlements can be restored.');
    const now = FieldValue.serverTimestamp();
    tx.update(entitlementRef, { status: 'active', restoredAt: now, restoredBy: adminUid,
      restorationReason: reason, updatedAt: now });
    tx.create(auditRef, { entitlementId, uid: item.uid, seriesId: item.seriesId,
      action: 'admin_restore', actorUid: adminUid, reason, previousStatus: 'revoked',
      newStatus: 'active', paymentId: item.paymentId || null, createdAt: now });
  });
  return { restored: true, entitlementId };
});

function razorpayCredentials() {
  const keyId = RAZORPAY_KEY_ID.value();
  const keySecret = RAZORPAY_KEY_SECRET.value();
  if (!keyId || !keySecret || !keyId.startsWith('rzp_test_')) throw new HttpsError('failed-precondition', 'Razorpay Test Mode credentials are not configured for this environment. Live keys are rejected.');
  return { keyId, keySecret };
}
function razorpayAuthHeader(keyId, keySecret) {
  return 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64');
}
function paymentAmountMatches(payment, record) {
  return Number(payment.amount) === Number(record.amountPaise)
    && String(payment.currency) === 'INR'
    && String(payment.order_id) === String(record.razorpayOrderId);
}

function commercialEntitlementId(uid, seriesId) {
  return crypto.createHash('sha256').update(String(uid) + ':' + String(seriesId)).digest('hex');
}

// Called only inside a Firestore transaction after trusted payment validation.
// Reads are completed before the caller performs any transaction writes.
async function preparePaymentEntitlement(tx, paymentRef, paymentRecord, paymentId, source) {
  const uid = String(paymentRecord.uid || '');
  const seriesId = String(paymentRecord.seriesId || '');
  if (!uid || !seriesId) throw new HttpsError('failed-precondition', 'Payment record is missing its student or series reference.');
  const entitlementRef = db.doc('commercialEntitlements/' + commercialEntitlementId(uid, seriesId));
  const seriesRef = db.doc('testSeries/' + seriesId);
  const [seriesSnap, entitlementSnap] = await Promise.all([tx.get(seriesRef), tx.get(entitlementRef)]);
  if (!seriesSnap.exists && !Array.isArray(paymentRecord.testsSnapshot)) {
    throw new HttpsError('failed-precondition', 'The purchased test series and its checkout snapshot are unavailable.');
  }
  const series = seriesSnap.exists ? seriesSnap.data() : {};
  const existing = entitlementSnap.exists ? entitlementSnap.data() : null;
  const samePayment = existing && existing.paymentId === paymentId;
  const now = FieldValue.serverTimestamp();
  const currentTestsSnapshot = Array.isArray(paymentRecord.testsSnapshot)
    ? paymentRecord.testsSnapshot.map(item => ({
      examId: String(item.examId || ''), category: String(item.category || 'Other'), order: Number(item.order || 1)
    }))
    : (Array.isArray(series.tests) ? series.tests.map(item => ({
      examId: String(item.examId || ''), category: String(item.category || 'Other'), order: Number(item.order || 1)
    })) : []);
  const testsSnapshot = samePayment && Array.isArray(existing.testsSnapshot)
    ? existing.testsSnapshot : currentTestsSnapshot;
  const entitlement = {
    uid, seriesId, seriesTitle: String(samePayment && existing.seriesTitle
      ? existing.seriesTitle : (paymentRecord.seriesTitle || series.title || 'Test Series')),
    seriesDescription: String(samePayment && existing.seriesDescription
      ? existing.seriesDescription : (paymentRecord.seriesDescription || series.description || '')),
    seriesSubject: String(samePayment && existing.seriesSubject
      ? existing.seriesSubject : (paymentRecord.seriesSubject || series.subject || '')),
    testsSnapshot,
    status: samePayment ? String(existing.status || 'active') : 'active',
    grantSource: 'payment', paymentId,
    amountPaise: Number(paymentRecord.amountPaise), currency: 'INR',
    ...(samePayment && existing.purchasedAt ? { purchasedAt: existing.purchasedAt } : { purchasedAt: now }),
    createdAt: existing?.createdAt || now, updatedAt: now,
    ...(samePayment && existing.revokedAt ? { revokedAt: existing.revokedAt, revokedBy: existing.revokedBy,
      revocationReason: existing.revocationReason } : {})
  };
  return { entitlementRef, entitlement, existing, samePayment, now, uid, seriesId };
}
exports.createRazorpayOrder = onCall({ region: REGION, secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] }, async (request) => {
  const { uid, email } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const profileSnap = await db.doc('commercialStudents/' + uid).get();
  if (!profileSnap.exists || profileSnap.data().accountStatus !== 'active') {
    throw new HttpsError('permission-denied', 'Your active commercial student profile is required.');
  }
  requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, profileSnap.data().email);
  const seriesId = String(request.data?.seriesId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(seriesId)) throw new HttpsError('invalid-argument', 'Choose a valid test series.');
  const existingEntitlement = await db.doc('commercialEntitlements/' + commercialEntitlementId(uid, seriesId)).get();
  if (existingEntitlement.exists && existingEntitlement.data().status === 'active') {
    throw new HttpsError('already-exists', 'You already have lifetime access to this test series. Open My Test Series from your dashboard.');
  }
  const seriesSnap = await db.doc('testSeries/' + seriesId).get();
  if (!seriesSnap.exists) throw new HttpsError('not-found', 'Test series not found.');
  const series = seriesSnap.data();
  const amountPaise = Number(series.pricePaise);
  if (series.active !== true || !Number.isSafeInteger(amountPaise) || amountPaise < 100 || amountPaise > MAX_SERIES_PRICE_PAISE) {
    throw new HttpsError('failed-precondition', 'This test series is not currently available for online purchase.');
  }
  const mappedTests = Array.isArray(series.tests) ? series.tests : [];
  if (!mappedTests.length) throw new HttpsError('failed-precondition', 'This test series has no available examinations.');
  const mappedSnapshots = await Promise.all(mappedTests.map(item => db.doc('exams/' + String(item.examId || '')).get()));
  const nowMillis = Date.now();
  const hasAvailableExam = mappedSnapshots.some(snapshot => {
    if (!snapshot.exists) return false;
    const exam = snapshot.data();
    const audience = ['commercial', 'both'].includes(exam.accessType);
    const ended = exam.scheduledEnd?.toMillis?.() && exam.scheduledEnd.toMillis() <= nowMillis;
    return audience && exam.status === 'published' && exam.manuallyClosed !== true && !ended;
  });
  if (!hasAvailableExam) throw new HttpsError('failed-precondition', 'This test series has no currently available examinations.');
  const { keyId, keySecret } = razorpayCredentials();
  const paymentRef = db.collection('commercialPayments').doc();
  const receipt = 'pmc_' + paymentRef.id.slice(0, 32);
  const order = await razorpayRequest('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: razorpayAuthHeader(keyId, keySecret), 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt,
      notes: { pmcPaymentId: paymentRef.id, seriesId, studentUid: uid } })
  });
  if (!order?.id || Number(order.amount) !== amountPaise || order.currency !== 'INR') {
    throw new HttpsError('internal', 'Payment provider returned an invalid order response.');
  }
  await paymentRef.create({
    uid, email, seriesId, seriesTitle: String(series.title || 'Test Series'),
    seriesDescription: String(series.description || ''), seriesSubject: String(series.subject || ''),
    testsSnapshot: mappedTests.map(item => ({
      examId: String(item.examId || ''), category: String(item.category || 'Other'), order: Number(item.order || 1)
    })),
    amountPaise, currency: 'INR', razorpayOrderId: String(order.id),
    status: 'created', mode: 'test', createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });
  return { paymentId: paymentRef.id, orderId: String(order.id), amount: amountPaise,
    currency: 'INR', keyId };
});

exports.verifyRazorpayPayment = onCall({ region: REGION, secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] }, async (request) => {
  const { uid } = requireVerifiedCommercialIdentity(request, HttpsError, requireAuth);
  const paymentId = String(request.data?.paymentId || '').trim();
  const orderId = String(request.data?.razorpayOrderId || '').trim();
  const paymentGatewayId = String(request.data?.razorpayPaymentId || '').trim();
  const signature = String(request.data?.razorpaySignature || '').trim();
  if (!paymentId || !orderId || !paymentGatewayId || !/^[a-f0-9]{64}$/i.test(signature)) {
    throw new HttpsError('invalid-argument', 'Payment verification details are incomplete.');
  }
  const ref = db.doc('commercialPayments/' + paymentId);
  const snap = await ref.get();
  if (!snap.exists || snap.data().uid !== uid || snap.data().razorpayOrderId !== orderId) {
    throw new HttpsError('permission-denied', 'This payment order does not belong to your account.');
  }
  const record = snap.data();
  if (record.status === 'paid') {
    // Backfill an entitlement for payments already marked paid before PR12,
    // while keeping a same-payment revocation intact.
    await db.runTransaction(async tx => {
      const latest = await tx.get(ref);
      if (!latest.exists || latest.data().status !== 'paid') {
        throw new HttpsError('failed-precondition', 'Payment is no longer marked as paid.');
      }
      const paidPaymentId = String(latest.data().razorpayPaymentId || paymentGatewayId);
      if (!paidPaymentId) throw new HttpsError('failed-precondition', 'The verified payment reference is missing.');
      const prepared = await preparePaymentEntitlement(tx, ref, latest.data(), paidPaymentId, 'checkout');
      if (!prepared.samePayment) {
        tx.set(prepared.entitlementRef, prepared.entitlement, { merge: true });
        tx.create(db.collection('commercialEntitlementAuditLogs').doc(), {
          entitlementId: prepared.entitlementRef.id, uid: prepared.uid, seriesId: prepared.seriesId,
          action: 'payment_grant', actorUid: uid, source: 'checkout',
          paymentId: paidPaymentId, previousStatus: prepared.existing?.status || null,
          newStatus: prepared.entitlement.status, createdAt: prepared.now
        });
      }
    });
    return { verified: true, status: 'paid', paymentId };
  }
  if (record.status !== 'created') throw new HttpsError('failed-precondition', 'This payment order is no longer pending.');
  const { keyId, keySecret } = razorpayCredentials();
  if (!verifyCheckoutSignature(orderId, paymentGatewayId, signature, keySecret)) {
    throw new HttpsError('permission-denied', 'Payment signature verification failed.');
  }
  const gatewayPayment = await razorpayRequest('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentGatewayId), {
    method: 'GET', headers: { Authorization: razorpayAuthHeader(keyId, keySecret) }
  });
  if (String(gatewayPayment.id) !== paymentGatewayId || !paymentAmountMatches(gatewayPayment, record) || gatewayPayment.status !== 'captured') {
    throw new HttpsError('failed-precondition', 'The payment has not been captured for the expected amount.');
  }
  await db.runTransaction(async tx => {
    const latest = await tx.get(ref);
    if (!latest.exists || latest.data().uid !== uid || latest.data().razorpayOrderId !== orderId) {
      throw new HttpsError('permission-denied', 'Payment order ownership could not be confirmed.');
    }
    if (latest.data().status === 'paid') {
      const prepared = await preparePaymentEntitlement(tx, ref, latest.data(), paymentGatewayId, 'checkout');
      if (!prepared.samePayment) {
        tx.set(prepared.entitlementRef, prepared.entitlement, { merge: true });
        tx.create(db.collection('commercialEntitlementAuditLogs').doc(), {
          entitlementId: prepared.entitlementRef.id, uid: prepared.uid, seriesId: prepared.seriesId,
          action: 'payment_grant', actorUid: uid, source: 'checkout',
          paymentId: paymentGatewayId, previousStatus: prepared.existing?.status || null,
          newStatus: prepared.entitlement.status, createdAt: prepared.now
        });
      }
      return;
    }
    if (latest.data().status !== 'created') throw new HttpsError('failed-precondition', 'Payment order is not pending.');
    const paidRecord = { ...latest.data(), status: 'paid', razorpayPaymentId: paymentGatewayId };
    const prepared = await preparePaymentEntitlement(tx, ref, paidRecord, paymentGatewayId, 'checkout');
    tx.update(ref, { status: 'paid', razorpayPaymentId: paymentGatewayId,
      verifiedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      verificationSource: 'checkout' });
    tx.set(prepared.entitlementRef, prepared.entitlement, { merge: true });
    if (!prepared.samePayment) {
      tx.create(db.collection('commercialEntitlementAuditLogs').doc(), {
        entitlementId: prepared.entitlementRef.id, uid: prepared.uid, seriesId: prepared.seriesId,
        action: 'payment_grant', actorUid: uid, source: 'checkout',
        paymentId: paymentGatewayId, previousStatus: prepared.existing?.status || null,
        newStatus: prepared.entitlement.status, createdAt: prepared.now
      });
    }
  });
  return { verified: true, status: 'paid', paymentId };
});

exports.razorpayWebhook = onRequest({ region: REGION, secrets: [RAZORPAY_KEY_ID, RAZORPAY_WEBHOOK_SECRET] }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('Method not allowed');
  const signature = String(req.get('X-Razorpay-Signature') || '');
  const eventId = String(req.get('x-razorpay-event-id') || '');
  const secret = RAZORPAY_WEBHOOK_SECRET.value();
  const keyId = RAZORPAY_KEY_ID.value();
  if (!keyId || !keyId.startsWith('rzp_test_') || !secret || !signature || !eventId || eventId.length > 200 || !Buffer.isBuffer(req.rawBody)
    || !verifyWebhookSignature(req.rawBody, signature, secret)) {
    return res.status(400).send('Invalid webhook signature or headers');
  }
  const eventRef = db.doc('razorpayWebhookEvents/' + crypto.createHash('sha256').update(eventId).digest('hex'));
  const body = req.body || {};
  const eventType = String(body.event || '');
  try {
    await db.runTransaction(async tx => {
      const seen = await tx.get(eventRef);
      if (seen.exists) return;
      const paymentEntity = body.payload?.payment?.entity;
      const orderEntity = body.payload?.order?.entity;
      const gatewayOrderId = String(paymentEntity?.order_id || orderEntity?.id || '');
      const paymentQuery = gatewayOrderId
        ? await tx.get(db.collection('commercialPayments').where('razorpayOrderId', '==', gatewayOrderId).limit(1))
        : null;
      let paymentRef = null;
      let paymentRecord = null;
      if (paymentQuery && !paymentQuery.empty) {
        paymentRef = paymentQuery.docs[0].ref;
        paymentRecord = paymentQuery.docs[0].data();
      }
      let preparedEntitlement = null;
      const validCapture = eventType === 'payment.captured' && paymentEntity
        && Number(paymentEntity.amount) === Number(paymentRecord?.amountPaise)
        && paymentEntity.currency === 'INR'
        && paymentEntity.status === 'captured'
        && String(paymentEntity.order_id || '') === String(paymentRecord?.razorpayOrderId || '')
        && String(paymentEntity.id || '').length > 0;
      if (paymentRef && paymentRecord && validCapture) {
        const paidRecord = { ...paymentRecord, status: 'paid', razorpayPaymentId: String(paymentEntity.id) };
        preparedEntitlement = await preparePaymentEntitlement(tx, paymentRef, paidRecord, String(paymentEntity.id), 'webhook');
      }
      tx.create(eventRef, { eventId, eventType, receivedAt: FieldValue.serverTimestamp(),
        processed: Boolean(paymentRef), paymentId: paymentRef?.id || null });
      if (!paymentRef || !paymentRecord) return;
      if (validCapture) {
        tx.update(paymentRef, { status: 'paid', razorpayPaymentId: String(paymentEntity.id),
          verifiedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
          verificationSource: 'webhook' });
        tx.set(preparedEntitlement.entitlementRef, preparedEntitlement.entitlement, { merge: true });
        if (!preparedEntitlement.samePayment) {
          tx.create(db.collection('commercialEntitlementAuditLogs').doc(), {
            entitlementId: preparedEntitlement.entitlementRef.id, uid: preparedEntitlement.uid,
            seriesId: preparedEntitlement.seriesId, action: 'payment_grant',
            actorUid: 'razorpay-webhook', source: 'webhook', paymentId: String(paymentEntity.id),
            previousStatus: preparedEntitlement.existing?.status || null,
            newStatus: preparedEntitlement.entitlement.status, createdAt: preparedEntitlement.now
          });
        }
      } else if (eventType === 'payment.failed' && paymentRecord.status === 'created') {
        tx.update(paymentRef, { status: 'failed', updatedAt: FieldValue.serverTimestamp(),
          failureCode: String(paymentEntity?.error_code || '').slice(0, 80) });
      }
    });
    return res.status(200).send('ok');
  } catch (error) {
    console.error('Razorpay webhook processing failed:', error.message);
    return res.status(500).send('Webhook processing failed');
  }
});
