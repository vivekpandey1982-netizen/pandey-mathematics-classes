'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');

test('commercial PDF Storage objects deny direct client reads and non-admin writes', () => {
  const rules = fs.readFileSync(path.join(root, 'storage.rules'), 'utf8');
  assert.match(rules, /match \/test-papers\/\{paperId\}\/\{allPaths=\*\*\}/);
  assert.match(rules, /allow read: if false/);
  assert.match(rules, /request\.auth\.uid == "6Z7MBdLK3HT4HDlXGiCXmQFron42"/);
  assert.match(rules, /request\.resource\.contentType == "application\/pdf"/);
  assert.match(rules, /request\.resource\.size <= 25 \* 1024 \* 1024/);
  assert.match(rules, /allow delete: if false/);
});

test('Firebase CLI staging and production configs both deploy the private Storage rules', () => {
  for (const name of ['firebase.staging.template.json', 'firebase.production.template.json', 'firebase.emulator.json']) {
    const config = JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
    assert.equal(config.storage.rules, 'storage.rules');
    assert.equal(config.firestore.rules, 'firestore.rules');
    if (name === 'firebase.emulator.json') assert.equal(config.emulators.storage.port, 9199);
  }
});

test('PDF access endpoints require admin upload finalization and entitlement-checked student downloads', () => {
  const source = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
  assert.match(source, /exports\.adminPrepareTestPaperUpload = onCall/);
  assert.match(source, /exports\.adminFinalizeTestPaperUpload = onCall/);
  assert.match(source, /exports\.adminSetTestPaperRelease = onCall/);
  assert.match(source, /exports\.getCommercialTestPaperDownload = onCall/);
  assert.match(source, /requireVerifiedCommercialIdentity\(request, HttpsError, requireAuth\)/);
  assert.match(source, /commercialEntitlements/);
  assert.match(source, /getSignedUrl/);
  assert.match(source, /SIGNED_PDF_URL_TTL_MS = 5 \* 60 \* 1000/);
  assert.match(source, /edition\.answerReleasePolicy/);
  assert.match(source, /editionId === paper\.currentEditionId/);
  assert.match(source, /editions\.\$\{editionId\}\.answerReleasePolicy/);
  assert.match(source, /answerReleasePolicy: 'admin_manual'/);
});

test('browser Firebase client connects Storage to the local emulator when enabled', () => {
  const client = fs.readFileSync(path.join(root, 'src', 'public', 'js', 'firebase-client.js'), 'utf8');
  const env = JSON.parse(fs.readFileSync(path.join(root, 'config', 'firebase.emulator.json'), 'utf8'));
  assert.equal(env.emulators.storage.port, 9199);
  assert.match(client, /connectStorageEmulator\(storage, emulatorHost, emulators\.storage\.port\)/);
});

test('answer release state is isolated per edition while legacy current-edition settings remain compatible', () => {
  const source = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
  assert.match(source, /const isNewEdition = latest\.assetType === 'questionPaper' && latest\.changeType === 'new_edition'/);
  assert.match(source, /answerReleasePolicy: 'admin_manual'/);
  assert.match(source, /answersReleased: false/);
  assert.match(source, /const useLegacyPaperSettings = !editionHasReleaseSettings && editionId === paper\.currentEditionId/);
  assert.match(source, /Preserve legacy paper-level release settings on the previous edition before switching editions/);
  assert.match(source, /answerReleaseAt: paper\.answerReleaseAt \|\| null/);
  assert.match(source, /edition\.answersReleased === true/);
  assert.match(source, /paper\.answersReleased === true/);
  assert.match(source, /editions\.\$\{editionId\}\.answersReleased/);
});
