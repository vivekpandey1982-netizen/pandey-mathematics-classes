'use strict';

const CANDIDATE_TYPES = new Set(['pmc', 'commercial']);

/**
 * Resolve the ownership category captured when an attempt began.
 * New attempts carry candidateType directly. Older attempts inherit it from
 * their linked session; records predating that snapshot retain the historical
 * PMC default used by the existing history endpoints.
 */
function resolveAttemptCandidateType(attempt, session) {
  const attemptType = String(attempt?.candidateType || '').trim();
  if (CANDIDATE_TYPES.has(attemptType)) return attemptType;
  const sessionType = String(session?.candidateType || '').trim();
  return CANDIDATE_TYPES.has(sessionType) ? sessionType : 'pmc';
}

function countSubmittedAttemptsByExam(attemptDocs, candidateType, sessionsById = new Map()) {
  const counts = new Map();
  for (const attemptDoc of attemptDocs || []) {
    const attempt = typeof attemptDoc?.data === 'function' ? attemptDoc.data() : attemptDoc;
    if (!attempt || !attempt.examId) continue;
    const session = sessionsById.get(String(attempt.sessionId || '')) || null;
    if (resolveAttemptCandidateType(attempt, session) !== candidateType) continue;
    const examId = String(attempt.examId);
    counts.set(examId, (counts.get(examId) || 0) + 1);
  }
  return counts;
}

function resolveParticipationCandidateType(participation, documentId = '') {
  const explicitType = String(participation?.candidateType || '').trim();
  if (CANDIDATE_TYPES.has(explicitType)) return explicitType;
  const id = String(documentId || '');
  if (id.endsWith('_commercial')) return 'commercial';
  if (id.endsWith('_pmc')) return 'pmc';
  return null;
}

function effectiveAttemptUsage(participationCount, submittedCount) {
  const started = Math.max(0, Number(participationCount) || 0);
  const submitted = Math.max(0, Number(submittedCount) || 0);
  return Math.max(started, submitted);
}

function isAttemptLimitExhausted(attemptsUsed, attemptsAllowed) {
  if (attemptsAllowed === 'unlimited') return false;
  const allowed = Math.max(1, Number(attemptsAllowed) || 1);
  const used = Math.max(0, Number(attemptsUsed) || 0);
  return used >= allowed;
}

module.exports = {
  resolveAttemptCandidateType,
  countSubmittedAttemptsByExam,
  resolveParticipationCandidateType,
  effectiveAttemptUsage,
  isAttemptLimitExhausted
};
