'use strict';

const crypto = require('node:crypto');

function razorpayModeFromKeyId(keyId) {
  if (typeof keyId !== 'string') return null;
  if (keyId.startsWith('rzp_test_')) return 'test';
  if (keyId.startsWith('rzp_live_')) return 'live';
  return null;
}

function isRazorpayModeMatch(recordMode, configuredMode) {
  return (recordMode === 'test' || recordMode === 'live') && recordMode === configuredMode;
}

function safeEqualHex(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string'
    || !/^[a-f0-9]+$/i.test(actual) || !/^[a-f0-9]+$/i.test(expected)
    || actual.length !== expected.length || actual.length % 2 !== 0) return false;
  const left = Buffer.from(actual, 'hex');
  const right = Buffer.from(expected, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function verifyCheckoutSignature(orderId, paymentId, signature, keySecret) {
  if (![orderId, paymentId, signature, keySecret].every(value => typeof value === 'string' && value.length > 0)) return false;
  const expected = crypto.createHmac('sha256', keySecret).update(orderId + '|' + paymentId).digest('hex');
  return safeEqualHex(signature, expected);
}

function verifyWebhookSignature(rawBody, signature, webhookSecret) {
  if (!Buffer.isBuffer(rawBody) || !rawBody.length || typeof signature !== 'string'
    || typeof webhookSecret !== 'string' || !webhookSecret) return false;
  const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  return safeEqualHex(signature, expected);
}

async function razorpayRequest(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error('Razorpay API request failed with HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  return payload;
}

module.exports = { safeEqualHex, verifyCheckoutSignature, verifyWebhookSignature, razorpayRequest, razorpayModeFromKeyId, isRazorpayModeMatch };
