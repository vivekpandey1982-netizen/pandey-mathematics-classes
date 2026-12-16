'use strict';

function timestampMillis(value) {
  if (value == null || value === '') return null;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : NaN;
}

// Purchase eligibility deliberately ignores scheduledStart: future examinations
// are valid components of a series that can be purchased in advance.
function isCommercialExamEligible(exam, nowMillis = Date.now()) {
  if (!exam || exam.status !== 'published' || exam.manuallyClosed === true) return false;
  if (!['commercial', 'both'].includes(exam.accessType)) return false;
  const endMillis = timestampMillis(exam.scheduledEnd);
  if (Number.isNaN(endMillis)) return false;
  return endMillis === null || endMillis > nowMillis;
}

module.exports = { isCommercialExamEligible };
