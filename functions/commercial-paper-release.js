'use strict';

function getPaperAnswerReleaseState(paper, editionId, now = Date.now()) {
  const source = paper || {};
  const edition = source.editions?.[editionId] || {};
  const hasEditionSettings = Object.prototype.hasOwnProperty.call(edition, 'answerReleasePolicy')
    || Object.prototype.hasOwnProperty.call(edition, 'answersReleased')
    || Object.prototype.hasOwnProperty.call(edition, 'answerReleaseAt');
  const useLegacyPaperSettings = !hasEditionSettings && editionId === source.currentEditionId;
  const policyValue = edition.answerReleasePolicy
    || (useLegacyPaperSettings ? source.answerReleasePolicy : null)
    || 'admin_manual';
  const policy = ['immediate', 'after_scheduled_end', 'admin_manual'].includes(String(policyValue))
    ? String(policyValue) : 'admin_manual';
  const releaseAt = edition.answerReleaseAt
    ?? (useLegacyPaperSettings ? source.answerReleaseAt : null);
  let releaseMillis = NaN;
  if (releaseAt && typeof releaseAt.toMillis === 'function') {
    releaseMillis = releaseAt.toMillis();
  } else if (releaseAt instanceof Date) {
    releaseMillis = releaseAt.getTime();
  } else if (releaseAt != null && releaseAt !== '') {
    releaseMillis = new Date(releaseAt).getTime();
  }
  const explicitlyReleased = edition.answersReleased === true
    || (useLegacyPaperSettings && source.answersReleased === true);
  const answersReleased = explicitlyReleased
    || policy === 'immediate'
    || (policy === 'after_scheduled_end' && Number.isFinite(releaseMillis) && now >= releaseMillis);
  return { answerReleasePolicy: policy, answersReleased };
}

module.exports = { getPaperAnswerReleaseState };
