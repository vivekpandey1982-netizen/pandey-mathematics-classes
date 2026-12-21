'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeTestSeriesItems,
  normalizeEntitlementTestSnapshot,
  getPublishedPaperEdition,
  resolvePurchasedPaperVersion
} = require('../commercial-test-series');

test('Legacy mappings without a type remain CBT mappings', () => {
  assert.deepEqual(normalizeTestSeriesItems([
    { examId: 'exam-a', category: 'Chapter Tests', order: 1 }
  ]), [
    { type: 'cbt', examId: 'exam-a', category: 'Chapter Tests', order: 1 }
  ]);
});

test('Hybrid mappings accept CBT and PDF items and sort by category and order', () => {
  const items = normalizeTestSeriesItems([
    { type: 'pdf', paperId: 'paper-a', category: 'Chapter Tests', order: 2 },
    { type: 'cbt', examId: 'exam-a', category: 'Chapter Tests', order: 1 }
  ]);
  assert.deepEqual(items.map(item => item.type), ['cbt', 'pdf']);
});

test('Duplicate references are rejected within the same item type', () => {
  assert.throws(() => normalizeTestSeriesItems([
    { type: 'pdf', paperId: 'paper-a', category: 'Chapter Tests', order: 1 },
    { type: 'pdf', paperId: 'paper-a', category: 'Chapter Tests', order: 2 }
  ]), /only once/);
});

test('The same PDF can be referenced by independent series mappings', () => {
  const firstSeries = normalizeTestSeriesItems([
    { type: 'pdf', paperId: 'shared-paper', category: 'Chapter Tests', order: 1 }
  ]);
  const secondSeries = normalizeTestSeriesItems([
    { type: 'pdf', paperId: 'shared-paper', category: 'Full Tests', order: 1 }
  ]);
  assert.equal(firstSeries[0].paperId, secondSeries[0].paperId);
});

test('Invalid types and missing type-specific IDs are rejected', () => {
  assert.throws(() => normalizeTestSeriesItems([
    { type: 'video', paperId: 'paper-a', category: 'Other', order: 1 }
  ]), /either CBT or PDF/);
  assert.throws(() => normalizeTestSeriesItems([
    { type: 'pdf', examId: 'exam-a', category: 'Other', order: 1 }
  ]), /valid reference/);
});

test('Legacy entitlement snapshots remain readable as CBT items', () => {
  assert.deepEqual(normalizeEntitlementTestSnapshot([
    { examId: 'exam-a', category: 'Chapter Tests', order: 1 }
  ]), [
    { type: 'cbt', examId: 'exam-a', category: 'Chapter Tests', order: 1 }
  ]);
});

test('PDF entitlement snapshots preserve edition and purchased version', () => {
  const result = normalizeEntitlementTestSnapshot([
    { type: 'pdf', paperId: 'paper-a', editionId: 'edition-1', purchasedVersion: 2, category: 'Chapter Tests', order: 1 }
  ]);
  assert.equal(result[0].editionId, 'edition-1');
  assert.equal(result[0].purchasedVersion, 2);
  assert.equal(result[0].correctionPolicy, 'latest_corrections');
});

test('A paper is not commercially publishable until protected delivery is ready', () => {
  const paper = {
    active: true, status: 'published', deliveryReady: false, currentEditionId: 'edition-1',
    editions: { 'edition-1': { currentVersion: 1, versions: { '1': { questionPaperPath: 'private/v1.pdf' } } } }
  };
  assert.equal(getPublishedPaperEdition(paper), null);
  paper.deliveryReady = true;
  assert.equal(getPublishedPaperEdition(paper).currentVersion, 1);
});

test('Existing purchasers receive corrections within their purchased edition', () => {
  const paper = {
    editions: {
      'edition-1': {
        currentVersion: 2,
        versions: {
          '1': { questionPaperPath: 'private/v1.pdf', changeType: 'original' },
          '2': { questionPaperPath: 'private/v2-corrected.pdf', changeType: 'correction' }
        }
      }
    }
  };
  const resolved = resolvePurchasedPaperVersion(paper, {
    type: 'pdf', editionId: 'edition-1', purchasedVersion: 1
  });
  assert.equal(resolved.availableVersion, 2);
  assert.equal(resolved.updatedSincePurchase, true);
  assert.equal(resolved.questionPaperPath, 'private/v2-corrected.pdf');
});

test('A new edition does not silently replace an older purchased edition', () => {
  const paper = {
    editions: {
      'edition-1': {
        currentVersion: 1,
        versions: { '1': { questionPaperPath: 'private/edition-1.pdf', changeType: 'original' } }
      },
      'edition-2': {
        currentVersion: 1,
        versions: { '1': { questionPaperPath: 'private/edition-2.pdf', changeType: 'new_edition' } }
      }
    }
  };
  const resolved = resolvePurchasedPaperVersion(paper, {
    type: 'pdf', editionId: 'edition-1', purchasedVersion: 1
  });
  assert.equal(resolved.availableVersion, 1);
  assert.equal(resolved.updatedSincePurchase, false);
  assert.equal(resolved.questionPaperPath, 'private/edition-1.pdf');
});
