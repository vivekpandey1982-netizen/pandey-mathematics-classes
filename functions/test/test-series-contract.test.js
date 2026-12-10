'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Commercial Test Series mappings accept only commercial or both-audience exams', () => {
  const source = read('functions/index.js');
  assert.match(source, /exports\.adminSaveTestSeries\s*=\s*onCall/);
  assert.match(source, /audience !== 'commercial' && audience !== 'both'/);
  assert.match(source, /does not include the selected subject/);
});

test('Existing exams default to PMC-only and PMC access excludes commercial-only exams', () => {
  const source = read('functions/index.js');
  assert.match(source, /includes\(d\.accessType\) \? d\.accessType : 'pmc'/);
  assert.match(source, /audience === 'commercial' \|\| exam\.status !== 'published'/);
  assert.match(source, /audience === 'pmc' \|\| audience === 'both'/);
});

test('Public catalogue returns metadata only for published commercial-audience exams', () => {
  const source = read('functions/index.js');
  assert.match(source, /exports\.getPublicTestSeries\s*=\s*onCall/);
  const publicCallable = source.slice(source.indexOf('exports.getPublicTestSeries'), source.indexOf('exports.getMyTestSeries'));
  assert.match(publicCallable, /audience !== 'commercial' && audience !== 'both'/);
  assert.doesNotMatch(publicCallable, /examAnswerKeys|correctIndex|correctIndices/);
});

test('Existing PMC portal keeps its three learning routes and no Test Series card', () => {
  const portal = read('src/public/student-portal.html');
  assert.doesNotMatch(portal, /my-test-series\.html|My Test Series/);
  assert.match(portal, /student-resources\.html/);
  assert.match(portal, /practice-dashboard\.html/);
  assert.match(portal, /secure-exam\.html/);
});

test('Admin Test Series Manager filters to commercial or both-audience exams', () => {
  const admin = read('src/public/test-series-admin.html');
  assert.match(admin, /e\.accessType==="commercial"\|\|e\.accessType==="both"/);
  assert.match(admin, /Commercial or Both-audience exams/);
  assert.match(admin, /adminSaveTestSeries/);
});

test('Admin CBT creator supports exam audience and commercial duplication', () => {
  const admin = read('src/public/secure-exam-admin.html');
  assert.match(admin, /id="examAccessType"/);
  assert.match(admin, /accessType: \$\("examAccessType"\)\.value/);
  assert.match(admin, /Duplicate for Commercial Test Series/);
  assert.match(admin, /copyMode \? "commercial"/);
});
