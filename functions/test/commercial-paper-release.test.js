'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getPaperAnswerReleaseState } = require('../commercial-paper-release');

test('uses release settings stored on the purchased edition', () => {
  const paper = {
    currentEditionId: 'edition-new',
    answerReleasePolicy: 'admin_manual',
    answersReleased: false,
    editions: {
      'edition-old': { answerReleasePolicy: 'immediate', answersReleased: true },
      'edition-new': { answerReleasePolicy: 'admin_manual', answersReleased: false }
    }
  };
  assert.deepEqual(getPaperAnswerReleaseState(paper, 'edition-old', 1000), {
    answerReleasePolicy: 'immediate', answersReleased: true
  });
  assert.deepEqual(getPaperAnswerReleaseState(paper, 'edition-new', 1000), {
    answerReleasePolicy: 'admin_manual', answersReleased: false
  });
});

test('releases a scheduled edition when its release time has passed', () => {
  const paper = { editions: {
    edition: { answerReleasePolicy: 'after_scheduled_end', answerReleaseAt: new Date(5000), answersReleased: false }
  }};
  assert.equal(getPaperAnswerReleaseState(paper, 'edition', 4999).answersReleased, false);
  assert.equal(getPaperAnswerReleaseState(paper, 'edition', 5000).answersReleased, true);
});

test('supports Firestore Timestamp-like values for scheduled release', () => {
  const paper = { editions: {
    edition: { answerReleasePolicy: 'after_scheduled_end', answerReleaseAt: { toMillis: () => 7000 } }
  }};
  assert.equal(getPaperAnswerReleaseState(paper, 'edition', 7000).answersReleased, true);
});

test('uses legacy paper-level release settings only for the current edition without edition settings', () => {
  const paper = {
    currentEditionId: 'legacy-current',
    answerReleasePolicy: 'immediate',
    answersReleased: false,
    editions: { 'legacy-current': {}, 'older-edition': {} }
  };
  assert.equal(getPaperAnswerReleaseState(paper, 'legacy-current', 1000).answersReleased, true);
  assert.deepEqual(getPaperAnswerReleaseState(paper, 'older-edition', 1000), {
    answerReleasePolicy: 'admin_manual', answersReleased: false
  });
});

test('explicit manual release overrides the manual policy', () => {
  const paper = { editions: {
    edition: { answerReleasePolicy: 'admin_manual', answersReleased: true }
  }};
  assert.equal(getPaperAnswerReleaseState(paper, 'edition', 1000).answersReleased, true);
});
