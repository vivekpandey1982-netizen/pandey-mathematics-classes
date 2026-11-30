from pathlib import Path
p=Path(__file__).resolve().parents[1]/'functions/index.js'
s=p.read_text()
start=s.index('exports.getActiveExamSession =')
end=s.index('exports.submitExam =', start)
new=r'''exports.getActiveExamSession = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const student = await requireApprovedStudent(uid);
  const participationSnap = await db.collection('examParticipation').where('studentUid', '==', uid).get();
  const activeIds = [...new Set(participationSnap.docs.map(d => d.data().activeSessionId).filter(Boolean).map(String))];
  if (!activeIds.length) return { active: false };
  const sessionSnaps = await Promise.all(activeIds.map(id => db.doc(`examSessions/${id}`).get()));
  const candidates = sessionSnaps.filter(s => s.exists && s.data().studentUid === uid && s.data().status === 'in_progress')
    .sort((a, b) => b.data().startedAt.toMillis() - a.data().startedAt.toMillis());
  if (!candidates.length) return { active: false };
  if (candidates.length > 1) throw new HttpsError('failed-precondition', 'More than one active Secure CBT session was found. Contact the institute before continuing.');
  const sessionSnap = candidates[0];
  const session = sessionSnap.data();
  const examSnap = await db.doc(`exams/${session.examId}`).get();
  if (!examSnap.exists) throw new HttpsError('not-found', 'The examination for your active session is unavailable. Contact the institute.');
  const exam = examSnap.data();
  if (String(student.class) !== String(session.studentClass)) throw new HttpsError('permission-denied', 'This session does not belong to your approved class.');
  const questions = (session.questionOrder || []).map(i => exam.questions[i]);
  if (!questions.length || questions.some(q => !q)) throw new HttpsError('failed-precondition', 'The saved examination questions are incomplete. Contact the institute.');
  return {
    active: true, examId: session.examId, examTitle: session.examTitle,
    serverNowMillis: Timestamp.now().toMillis(),
    session: {
      sessionId: sessionSnap.id, deadlineMillis: session.deadline.toMillis(),
      startedAtMillis: session.startedAt.toMillis(), durationMinutes: session.durationMinutes,
      markingScheme: session.markingScheme, questions,
      answers: session.answers || Array(questions.length).fill(-1),
      currentQuestionIndex: Number(session.currentQuestionIndex) || 0,
      visited: Array.isArray(session.visited) ? session.visited : Array(questions.length).fill(false),
      marked: Array.isArray(session.marked) ? session.marked : Array(questions.length).fill(false),
      lastSavedAtMillis: session.lastSavedAt?.toMillis?.() || 0,
      progressRevision: Number(session.progressRevision) || 0,
      tabSwitchCount: Number(session.tabSwitchCount) || 0, resumed: true
    }
  };
});

exports.startExam = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  const student = await requireApprovedStudent(uid);
  const examId = String(request.data?.examId || '');
  if (!examId) throw new HttpsError('invalid-argument', 'Exam ID is required.');
  const examRef = db.doc(`exams/${examId}`);
  const keyRef = db.doc(`examAnswerKeys/${examId}`);
  const participationRef = db.doc(`examParticipation/${examId}_${uid}`);
  const lockRef = db.doc(`activeExamLocks/${uid}`);
  const allParticipationQuery = db.collection('examParticipation').where('studentUid', '==', uid);
  const sessionRef = db.collection('examSessions').doc();
  const now = Timestamp.now();

  const result = await db.runTransaction(async tx => {
    const [examSnap, studentSnap, participationSnap, keySnap, lockSnap, allParticipationSnap] = await Promise.all([
      tx.get(examRef), tx.get(db.doc(`students/${uid}`)), tx.get(participationRef),
      tx.get(keyRef), tx.get(lockRef), tx.get(allParticipationQuery)
    ]);
    if (!examSnap.exists || !studentSnap.exists || studentSnap.data().status !== 'approved') {
      throw new HttpsError('permission-denied', 'Student or exam is unavailable.');
    }
    const exam = examSnap.data();
    const studentRecord = studentSnap.data();
    if (exam.status !== 'published' || exam.targetClass !== String(studentRecord.class)) {
      throw new HttpsError('permission-denied', 'This exam is not available for your class.');
    }
    if (!keySnap.exists) throw new HttpsError('internal', 'The exam answer key is missing. Contact the institute.');

    // One active Secure CBT per student, including sessions created before this lock existed.
    const candidateIds = new Set();
    const lockSessionId = lockSnap.exists ? lockSnap.data().activeSessionId : null;
    if (lockSessionId) candidateIds.add(String(lockSessionId));
    allParticipationSnap.docs.forEach(part => {
      const id = part.data().activeSessionId;
      if (id) candidateIds.add(String(id));
    });
    const candidates = await Promise.all([...candidateIds].map(id => tx.get(db.doc(`examSessions/${id}`))));
    const activeSessions = candidates.filter(s => s.exists && s.data().studentUid === uid && s.data().status === 'in_progress')
      .sort((a, b) => b.data().startedAt.toMillis() - a.data().startedAt.toMillis());
    if (activeSessions.length) {
      const otherExam = activeSessions.find(s => s.data().examId !== examId);
      if (otherExam) throw new HttpsError('failed-precondition', 'You already have another Secure CBT in progress. Resume or submit that examination before starting a new one.');
      const existingSnap = activeSessions[0];
      const existing = existingSnap.data();
      const resumeQuestions = existing.questionOrder.map(i => exam.questions[i]);
      if (!resumeQuestions.length || resumeQuestions.some(q => !q)) throw new HttpsError('failed-precondition', 'The active examination questions are unavailable. Contact the institute.');
      tx.set(lockRef, { studentUid: uid, activeSessionId: existingSnap.id, examId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return {
        sessionId: existingSnap.id, serverNowMillis: Timestamp.now().toMillis(), deadlineMillis: existing.deadline.toMillis(),
        startedAtMillis: existing.startedAt.toMillis(), durationMinutes: existing.durationMinutes, markingScheme: existing.markingScheme,
        questions: resumeQuestions, answers: existing.answers || Array(resumeQuestions.length).fill(-1),
        currentQuestionIndex: Number(existing.currentQuestionIndex) || 0,
        visited: Array.isArray(existing.visited) ? existing.visited : Array(resumeQuestions.length).fill(false),
        marked: Array.isArray(existing.marked) ? existing.marked : Array(resumeQuestions.length).fill(false),
        progressRevision: Number(existing.progressRevision) || 0,
        tabSwitchCount: Number(existing.tabSwitchCount) || 0, resumed: true
      };
    }

    const participation = participationSnap.exists ? participationSnap.data() : { attemptCount: 0, activeSessionId: null };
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
    tx.create(sessionRef, {
      examId, examTitle: exam.title, studentUid: uid, studentName: studentRecord.name || 'Student',
      studentClass: String(studentRecord.class), status: 'in_progress', answers: Array(questions.length).fill(-1),
      questionOrder: order, questionCount: questions.length, durationMinutes: exam.durationMinutes,
      startedAt: now, deadline, tabSwitchCount: 0, visited: Array(questions.length).fill(false),
      marked: Array(questions.length).fill(false), currentQuestionIndex: 0, progressRevision: 0,
      createdAt: FieldValue.serverTimestamp(), markingScheme: exam.markingScheme
    });
    tx.set(participationRef, { studentUid: uid, examId, attemptCount: Number(participation.attemptCount || 0) + 1,
      activeSessionId: sessionRef.id, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(lockRef, { studentUid: uid, activeSessionId: sessionRef.id, examId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { sessionId: sessionRef.id, serverNowMillis: Timestamp.now().toMillis(), deadlineMillis,
      startedAtMillis: now.toMillis(), durationMinutes: exam.durationMinutes, markingScheme: exam.markingScheme,
      questions, answers: Array(questions.length).fill(-1), visited: Array(questions.length).fill(false),
      marked: Array(questions.length).fill(false), currentQuestionIndex: 0, progressRevision: 0, tabSwitchCount: 0, resumed: false };
  });
  return result;
});

exports.saveExamProgress = onCall({ region: REGION }, async (request) => {
  const uid = requireAuth(request);
  await requireApprovedStudent(uid);
  const sessionId = String(request.data?.sessionId || '');
  const answers = request.data?.answers;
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
    if (!snap.exists || snap.data().studentUid !== uid || snap.data().status !== 'in_progress') throw new HttpsError('permission-denied', 'This exam session is not active for your account.');
    const session = snap.data();
    if (Timestamp.now().toMillis() >= session.deadline.toMillis()) throw new HttpsError('deadline-exceeded', 'The exam deadline has passed.');
    if (answers.length !== session.questionCount || currentQuestionIndex >= session.questionCount) throw new HttpsError('invalid-argument', 'Exam progress does not match the configured questions.');
    if (visited !== undefined && visited.length !== session.questionCount) throw new HttpsError('invalid-argument', 'Visited-question count does not match this exam.');
    if (marked !== undefined && marked.length !== session.questionCount) throw new HttpsError('invalid-argument', 'Review-marker count does not match this exam.');
    const current = Number(session.progressRevision) || 0;
    if (expectedRevision !== undefined && expectedRevision !== current) throw new HttpsError('failed-precondition', 'This examination was updated in another tab or session. Reload to restore the latest saved state.');
    const next = current + 1;
    const update = { answers, currentQuestionIndex, tabSwitchCount, progressRevision: next, lastSavedAt: FieldValue.serverTimestamp() };
    if (visited !== undefined) update.visited = visited;
    if (marked !== undefined) update.marked = marked;
    tx.update(ref, update);
    return next;
  });
  return { saved: true, progressRevision: revision };
});

'''
s=s[:start]+new+s[end:]
# patch submit function for visit/review data and release singleton lock
start=s.index('exports.submitExam =')
# replace targeted snippets
s=s[:start]+s[start:].replace('  const finalAnswers = request.data?.answers;\n  const tabSwitchCount', '  const finalAnswers = request.data?.answers;\n  const finalVisited = request.data?.visited;\n  const finalMarked = request.data?.marked;\n  const tabSwitchCount',1)
s=s.replace('    const session = sessionSnap.data();\n    if (session.status === \'submitted\' && session.attemptId)', '    const session = sessionSnap.data();\n    const lockRef = db.doc(`activeExamLocks/${uid}`);\n    const lockSnap = await tx.get(lockRef);\n    if (session.status === \'submitted\' && session.attemptId)',1)
s=s.replace('      return previous.exists ? { ...previous.data(), attemptId: previous.id, alreadySubmitted: true } : { alreadySubmitted: true };', '      if (lockSnap.exists && lockSnap.data().activeSessionId === sessionId) tx.set(lockRef, { activeSessionId: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });\n      return previous.exists ? { ...previous.data(), attemptId: previous.id, alreadySubmitted: true } : { alreadySubmitted: true };',1)
s=s.replace('    const answers = expired ? session.answers : (Array.isArray(finalAnswers) ? finalAnswers : session.answers);', '    const answers = expired ? session.answers : (Array.isArray(finalAnswers) ? finalAnswers : session.answers);\n    const oldVisited = Array.isArray(session.visited) ? session.visited : Array(session.questionCount).fill(false);\n    const oldMarked = Array.isArray(session.marked) ? session.marked : Array(session.questionCount).fill(false);\n    const visited = !expired && Array.isArray(finalVisited) ? finalVisited : oldVisited;\n    const marked = !expired && Array.isArray(finalMarked) ? finalMarked : oldMarked;',1)
s=s.replace("    if (!expired && !Array.isArray(finalAnswers)) throw new HttpsError('invalid-argument', 'Submit your final answers.');", "    if (!expired && !Array.isArray(finalAnswers)) throw new HttpsError('invalid-argument', 'Submit your final answers.');\n    if (!Array.isArray(visited) || visited.length !== session.questionCount || visited.some(v => typeof v !== 'boolean')) throw new HttpsError('invalid-argument', 'Visited-question data is invalid.');\n    if (!Array.isArray(marked) || marked.length !== session.questionCount || marked.some(v => typeof v !== 'boolean')) throw new HttpsError('invalid-argument', 'Review-marker data is invalid.') ;",1)
s=s.replace('      answers, questionSnapshot: review, subjectBreakdown,', '      answers, visited, marked, questionSnapshot: review, subjectBreakdown,',1)
s=s.replace('    tx.update(sessionRef, { status: \'submitted\', submittedAt: now, attemptId: attemptRef.id,\n      answers, tabSwitchCount: attempt.tabSwitchCount, autoSubmitted: expired });', '    tx.update(sessionRef, { status: \'submitted\', submittedAt: now, attemptId: attemptRef.id,\n      answers, visited, marked, tabSwitchCount: attempt.tabSwitchCount, autoSubmitted: expired });',1)
s=s.replace('    tx.set(participationRef, { activeSessionId: null, lastSubmittedAt: now, updatedAt: FieldValue.serverTimestamp() }, { merge: true });', '    tx.set(participationRef, { activeSessionId: null, lastSubmittedAt: now, updatedAt: FieldValue.serverTimestamp() }, { merge: true });\n    if (lockSnap.exists && lockSnap.data().activeSessionId === sessionId) tx.set(lockRef, { activeSessionId: null, lastSubmittedAt: now, updatedAt: FieldValue.serverTimestamp() }, { merge: true });',1)
p.write_text(s)
