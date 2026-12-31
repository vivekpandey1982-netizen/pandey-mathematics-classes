'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const functions = fs.readFileSync(path.join(root, 'functions/index.js'), 'utf8');
const indexes = JSON.parse(fs.readFileSync(path.join(root, 'firestore.indexes.json'), 'utf8'));

test('Expired CBT sessions are finalized by a server-side scheduled backstop', () => {
  assert.match(functions, /exports\.autoSubmitExpiredExamSessions\s*=\s*onSchedule/);
  assert.match(functions, /schedule:\s*'every 1 minutes'/);
  assert.match(functions, /\.where\('status',\s*'==',\s*'in_progress'\)/);
  assert.match(functions, /\.where\('deadline',\s*'<=',\s*now\)/);
  assert.match(functions, /await submitExamHandler\(/);
  assert.match(functions, /internalExpiryWorker:\s*true/);
  assert.match(functions, /autoSubmitted:\s*expired/);
});

test('Scheduled expiry uses the existing submission path and commercial sessions retain active-profile checks', () => {
  assert.match(functions, /exports\.submitExam\s*=\s*onCall\(\{ region: REGION \}, submitExamHandler\)/);
  assert.match(functions, /request\.internalExpiryWorker[\s\S]*?accountStatus !== 'active'/);
  assert.match(functions, /tx\.create\(attemptRef, attempt\)/);
  assert.match(functions, /tx\.update\(sessionRef, \{ status: 'submitted'/);
  assert.match(functions, /activeSessionId: null/);
});

test('Expired-session sweep has its Firestore composite index', () => {
  assert.ok(indexes.indexes.some(index =>
    index.collectionGroup === 'examSessions' &&
    index.fields.some(field => field.fieldPath === 'status' && field.order === 'ASCENDING') &&
    index.fields.some(field => field.fieldPath === 'deadline' && field.order === 'ASCENDING')
  ));
});
