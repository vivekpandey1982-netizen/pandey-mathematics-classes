'use strict';

function requireVerifiedCommercialIdentity(request, HttpsError, requireAuth, expectedEmail = null) {
  const uid = requireAuth(request);
  const token = request.auth.token || {};
  if (token.email_verified !== true) {
    throw new HttpsError('failed-precondition', 'Verify your email address before accessing your commercial profile.');
  }
  const email = String(token.email || '').trim().toLowerCase();
  if (!email) {
    throw new HttpsError('failed-precondition', 'A verified email address is required.');
  }
  if (expectedEmail !== null && String(expectedEmail || '').trim().toLowerCase() !== email) {
    throw new HttpsError('failed-precondition', 'The authenticated email does not match this commercial profile.');
  }
  return { uid, email };
}

module.exports = { requireVerifiedCommercialIdentity };
