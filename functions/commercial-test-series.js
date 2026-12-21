'use strict';

const VALID_TYPES = new Set(['cbt', 'pdf']);

function normalizeTestSeriesItems(input, ErrorClass = Error) {
  const fail = (code, message) => { throw ErrorClass === Error ? new Error(message) : new ErrorClass(code, message); };
  if (!Array.isArray(input) || input.length < 1 || input.length > 200) {
    fail('invalid-argument', 'Add between 1 and 200 test items.');
  }
  const seen = new Set();
  return input.map((item, index) => {
    const type = item?.type == null || item.type === '' ? 'cbt' : String(item.type).trim().toLowerCase();
    const category = String(item?.category || '').trim();
    const order = Number(item?.order ?? index + 1);
    const referenceId = type === 'pdf'
      ? String(item?.paperId || '').trim()
      : String(item?.examId || '').trim();
    if (!VALID_TYPES.has(type)) {
      fail('invalid-argument', 'Each test item must be either CBT or PDF.');
    }
    if (!referenceId || !/^[A-Za-z0-9_-]{1,150}$/.test(referenceId)
      || !category || category.length > 80 || !Number.isInteger(order) || order < 1 || order > 500) {
      fail('invalid-argument', 'Each mapped item needs a valid reference, category and order.');
    }
    const key = type + ':' + referenceId;
    if (seen.has(key)) {
      fail('invalid-argument', 'A test item can appear only once in a test series.');
    }
    seen.add(key);
    return type === 'pdf'
      ? { type, paperId: referenceId, category, order }
      : { type: 'cbt', examId: referenceId, category, order };
  }).sort((a, b) => a.category.localeCompare(b.category) || a.order - b.order);
}

function normalizeEntitlementTestSnapshot(items) {
  if (!Array.isArray(items)) return [];
  return items.map(item => {
    const type = item?.type == null || item.type === '' ? 'cbt' : String(item.type).toLowerCase();
    if (type === 'pdf') {
      return {
        type: 'pdf',
        paperId: String(item.paperId || ''),
        editionId: String(item.editionId || ''),
        purchasedVersion: Math.max(1, Number(item.purchasedVersion || 1)),
        correctionPolicy: 'latest_corrections',
        category: String(item.category || 'Other'),
        order: Number(item.order || 1)
      };
    }
    return {
      type: 'cbt',
      examId: String(item.examId || ''),
      category: String(item.category || 'Other'),
      order: Number(item.order || 1)
    };
  });
}

function getPublishedPaperEdition(paper) {
  if (!paper || paper.active !== true || paper.status !== 'published' || paper.deliveryReady !== true) return null;
  const editionId = String(paper.currentEditionId || '').trim();
  const edition = editionId && paper.editions && paper.editions[editionId];
  const currentVersion = Number(edition?.currentVersion);
  if (!edition || !Number.isSafeInteger(currentVersion) || currentVersion < 1) return null;
  const version = edition.versions && edition.versions[String(currentVersion)];
  if (!version || typeof version.questionPaperPath !== 'string' || !version.questionPaperPath.trim()) return null;
  return { editionId, currentVersion, edition, version };
}

function resolvePurchasedPaperVersion(paper, snapshot) {
  if (!paper || !snapshot || snapshot.type !== 'pdf') return null;
  const edition = paper.editions && paper.editions[String(snapshot.editionId || '')];
  if (!edition) return null;
  const purchasedVersion = Math.max(1, Number(snapshot.purchasedVersion || 1));
  const purchased = edition.versions && edition.versions[String(purchasedVersion)];
  if (!purchased || typeof purchased.questionPaperPath !== 'string') return null;
  const currentVersion = Number(edition.currentVersion);
  const current = edition.versions && edition.versions[String(currentVersion)];
  const latestIsCorrection = currentVersion >= purchasedVersion
    && current && current.changeType === 'correction';
  return {
    editionId: String(snapshot.editionId),
    purchasedVersion,
    availableVersion: latestIsCorrection ? currentVersion : purchasedVersion,
    questionPaperPath: (latestIsCorrection ? current : purchased).questionPaperPath,
    updatedSincePurchase: latestIsCorrection && currentVersion > purchasedVersion
  };
}

module.exports = {
  normalizeTestSeriesItems,
  normalizeEntitlementTestSnapshot,
  getPublishedPaperEdition,
  resolvePurchasedPaperVersion
};
