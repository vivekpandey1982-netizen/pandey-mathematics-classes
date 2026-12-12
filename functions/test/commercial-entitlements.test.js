'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');

test('Payment entitlement IDs are deterministic and scoped to student plus series', () => {
  assert.match(source, /function commercialEntitlementId\(uid, seriesId\)/);
  assert.match(source, /createHash\('sha256'\)\.update\(String\(uid\) \+ ':' \+ String\(seriesId\)\)/);
  assert.match(source, /commercialEntitlements\/' \+ commercialEntitlementId\(uid, seriesId\)/);
});

test('Trusted checkout verification and captured webhook share transactional entitlement creation', () => {
  const verify = source.slice(source.indexOf('exports.verifyRazorpayPayment'), source.indexOf('exports.razorpayWebhook'));
  const webhook = source.slice(source.indexOf('exports.razorpayWebhook'));
  assert.match(verify, /db\.runTransaction/);
  assert.match(verify, /preparePaymentEntitlement/);
  assert.match(webhook, /verifyWebhookSignature/);
  assert.match(webhook, /paymentEntity\.status === 'captured'/);
  assert.match(webhook, /preparePaymentEntitlement/);
  assert.match(source, /existing\.paymentId === paymentId/);
});

test('Checkout is blocked when the student already owns the series', () => {
  const create = source.slice(source.indexOf('exports.createRazorpayOrder'), source.indexOf('exports.verifyRazorpayPayment'));
  assert.match(create, /existingEntitlement\.exists && existingEntitlement\.data\(\)\.status === 'active'/);
  assert.match(create, /already have lifetime access/);
});

test('Commercial student listing returns only active entitlements for the authenticated owner', () => {
  const callable = source.slice(source.indexOf('exports.getMyCommercialTestSeries'), source.indexOf('exports.adminListCommercialEntitlements'));
  assert.match(callable, /requireVerifiedCommercialIdentity/);
  assert.match(callable, /commercialStudents\//);
  assert.match(callable, /where\('uid', '==', uid\)/);
  assert.match(callable, /where\('status', '==', 'active'\)/);
});

test('Admin entitlement management is admin-only and records reason and actor', () => {
  for (const name of ['adminListCommercialEntitlements','adminGrantCommercialEntitlement','adminRevokeCommercialEntitlement','adminRestoreCommercialEntitlement']) {
    const start = source.indexOf('exports.' + name);
    assert.notEqual(start, -1, name + ' callable exists');
    const next = source.indexOf('\nexports.', start + 1);
    const block = source.slice(start, next === -1 ? source.length : next);
    assert.match(block, /requireAdmin\(request\)/, name + ' requires admin');
  }
  assert.match(source, /normalizeEntitlementReason/);
  assert.match(source, /actorUid: adminUid/);
  assert.match(source, /action: 'admin_revoke'/);
  assert.match(source, /action: 'admin_restore'/);
});

test('Entitlement revocation and restoration never mutate commercial payment records', () => {
  const revoke = source.slice(source.indexOf('exports.adminRevokeCommercialEntitlement'), source.indexOf('exports.adminRestoreCommercialEntitlement'));
  const restore = source.slice(source.indexOf('exports.adminRestoreCommercialEntitlement'), source.indexOf('function razorpayCredentials'));
  assert.doesNotMatch(revoke + restore, /commercialPayments|paymentRef\.update/);
  assert.match(revoke, /status: 'revoked'/);
  assert.match(restore, /status: 'active'/);
});

test('Entitlement and audit collections remain inaccessible to client SDKs', () => {
  assert.match(rules, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.doesNotMatch(rules, /match \/commercialEntitlements\//);
  assert.doesNotMatch(rules, /match \/commercialEntitlementAuditLogs\//);
});

test('Existing PMC student portal structure and CBT route are not modified by commercial entitlement work', () => {
  const portal = fs.readFileSync(path.join(root, 'src/public/student-portal.html'), 'utf8');
  assert.doesNotMatch(portal, /My Test Series|commercial-dashboard/);
  assert.match(portal, /secure-exam\.html/);
});
