'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isCommercialExamEligible } = require('../commercial-series-eligibility');

test('eligible commercial exams include future scheduled starts', () => {
  assert.equal(isCommercialExamEligible({
    status: 'published', accessType: 'commercial',
    scheduledStart: new Date(5000), scheduledEnd: new Date(10000)
  }, 1000), true);
});

test('eligible exams may start now and may have no scheduled end', () => {
  assert.equal(isCommercialExamEligible({ status: 'published', accessType: 'both' }, 1000), true);
});

test('expired, manually closed, unpublished and non-commercial exams are ineligible', () => {
  for (const exam of [
    { status: 'published', accessType: 'commercial', scheduledEnd: new Date(1000) },
    { status: 'published', accessType: 'commercial', manuallyClosed: true },
    { status: 'draft', accessType: 'commercial' },
    { status: 'published', accessType: 'pmc' },
    { status: 'published', accessType: 'commercial', scheduledEnd: 'not-a-date' }
  ]) assert.equal(isCommercialExamEligible(exam, 1000), false);
});
