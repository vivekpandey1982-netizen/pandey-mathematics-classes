'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repositoryRoot = path.resolve(__dirname, '../..');
const expectedFunctions = [
  'adminSaveExam',
  'adminListExamStudents',
  'getAvailableSecureExams',
  'adminGetExam',
  'adminSetExamAvailability',
  'adminSetStudentLifecycle',
  'getActiveExamSession',
  'startExam',
  'saveExamProgress',
  'submitExam'
];
const expectedScope = '--only "functions:' + expectedFunctions.join(',functions:') + '"';
const scripts = [
  'DEPLOY_FUNCTIONS_ONLY.bat',
  'PMC_V13.3.2_DEPLOY_FUNCTIONS_ONLY_FIXED.bat'
];

for (const scriptName of scripts) {
  test(scriptName + ' deploys only the explicitly named core CBT functions', () => {
    const source = fs.readFileSync(path.join(repositoryRoot, scriptName), 'utf8');
    const deployCommand = source.split(/\r?\n/).find(line => line.includes('firebase.cmd deploy'));

    assert.ok(deployCommand, 'Firebase deployment command must be present.');
    assert.ok(
      deployCommand.includes(expectedScope),
      'Deployment command must name each approved core function explicitly.'
    );
    assert.doesNotMatch(
      deployCommand,
      /--only\s+functions(?:\s|$)/,
      'A generic functions target would deploy every exported function.'
    );
    assert.match(source, /Admin re-evaluation functions are deployed separately/i);
  });
}
