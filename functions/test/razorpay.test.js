'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  safeEqualHex,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  razorpayModeFromKeyId,
  isRazorpayModeMatch
} = require('../razorpay');


test('Razorpay mode detection accepts only explicit Test and Live key prefixes', () => {
  assert.equal(razorpayModeFromKeyId('rzp_test_abc123'), 'test');
  assert.equal(razorpayModeFromKeyId('rzp_live_abc123'), 'live');
  for (const invalid of ['', null, undefined, 'rzp_test', 'rzp_live', 'rzp_other_123', 123]) {
    assert.equal(razorpayModeFromKeyId(invalid), null);
  }
});

test('Payment records cannot cross Razorpay Test and Live environments', () => {
  assert.equal(isRazorpayModeMatch('test', 'test'), true);
  assert.equal(isRazorpayModeMatch('live', 'live'), true);
  assert.equal(isRazorpayModeMatch('test', 'live'), false);
  assert.equal(isRazorpayModeMatch('live', 'test'), false);
  assert.equal(isRazorpayModeMatch(undefined, 'live'), false);
  assert.equal(isRazorpayModeMatch('unknown', 'unknown'), false);
});

test('Razorpay checkout signature accepts the exact HMAC-SHA256 order/payment pair', () => {
  const secret = 'test_key_secret';
  const orderId = 'order_123';
  const paymentId = 'pay_456';
  const signature = crypto.createHmac('sha256', secret).update(orderId + '|' + paymentId).digest('hex');
  assert.equal(verifyCheckoutSignature(orderId, paymentId, signature, secret), true);
  assert.equal(verifyCheckoutSignature(orderId, 'pay_other', signature, secret), false);
  assert.equal(verifyCheckoutSignature(orderId, paymentId, signature, 'wrong_secret'), false);
});

test('Razorpay checkout signature rejects malformed, empty and wrong-length signatures', () => {
  assert.equal(verifyCheckoutSignature('', 'pay_1', 'abcd', 'secret'), false);
  assert.equal(verifyCheckoutSignature('order_1', 'pay_1', 'not-hex', 'secret'), false);
  assert.equal(safeEqualHex('aa', 'aaaa'), false);
  assert.equal(safeEqualHex('ab', 'zz'), false);
  assert.equal(safeEqualHex('', ''), false);
});

test('Razorpay webhook signature validates the exact raw request bytes', () => {
  const raw = Buffer.from('{"event":"payment.captured","payload":{}}');
  const secret = 'test_webhook_secret';
  const signature = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  assert.equal(verifyWebhookSignature(raw, signature, secret), true);
  assert.equal(verifyWebhookSignature(Buffer.from(raw.toString() + ' '), signature, secret), false);
  assert.equal(verifyWebhookSignature(raw, signature, 'wrong'), false);
  assert.equal(verifyWebhookSignature('not-a-buffer', signature, secret), false);
});

test('Payment endpoints are server-authoritative and grant entitlements only after trusted verification', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');
  const create = source.slice(source.indexOf('exports.createRazorpayOrder'), source.indexOf('exports.verifyRazorpayPayment'));
  const verify = source.slice(source.indexOf('exports.verifyRazorpayPayment'), source.indexOf('exports.razorpayWebhook'));
  const webhook = source.slice(source.indexOf('exports.razorpayWebhook'));
  assert.match(create, /requireVerifiedCommercialIdentity/);
  assert.match(create, /commercialStudents\//);
  assert.match(create, /series\.pricePaise/);
  assert.match(source, /keyId\.startsWith\('rzp_test_'\)/);
  assert.match(source, /keyId\.startsWith\('rzp_live_'\)/);
  assert.match(source, /status: 'created', mode/);
  assert.match(source, /record\.mode !== mode/);
  assert.match(webhook, /paymentRecord\?\.mode === mode/);
  assert.doesNotMatch(create, /request\.data\?\.amount/);
  assert.match(verify, /verifyCheckoutSignature/);
  assert.match(verify, /gatewayPayment\.status !== 'captured'/);
  assert.match(verify, /paymentAmountMatches/);
  assert.match(webhook, /verifyWebhookSignature/);
  assert.match(webhook, /razorpayWebhookEvents/);
  assert.match(webhook, /payment\.captured/);
  assert.match(verify, /preparePaymentEntitlement/);
  assert.match(webhook, /preparePaymentEntitlement/);
  assert.match(webhook, /paymentEntity\.status === 'captured'/);
});

test('Test Series pricing is persisted by the admin and exposed as catalogue metadata', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');
  const save = source.slice(source.indexOf('exports.adminSaveTestSeries'), source.indexOf('exports.getPublicTestSeries'));
  const catalogue = source.slice(source.indexOf('exports.getPublicTestSeries'), source.indexOf('exports.getMyTestSeries'));
  assert.match(save, /Number\(data\.pricePaise \?\? 0\)/);
  assert.match(save, /pricePaise < 100/);
  assert.match(save, /tests, pricePaise/);
  assert.match(catalogue, /pricePaise: Number\.isSafeInteger\(record\.pricePaise\)/);
});
