'use strict';

const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

if (process.env.RUN_STORAGE_RULES_TESTS !== '1') {
  test('commercial Storage rules emulator tests (run with RUN_STORAGE_RULES_TESTS=1)', {
    skip: 'Run in the Firebase Storage Emulator workflow step.'
  });
} else {
  const {
    initializeTestEnvironment,
    assertFails,
    assertSucceeds
  } = require('@firebase/rules-unit-testing');
  const { ref, uploadBytes, getBytes, deleteObject } = require('firebase/storage');

  const ADMIN_UID = '6Z7MBdLK3HT4HDlXGiCXmQFron42';
  const MAX_BYTES = 25 * 1024 * 1024;
  const projectId = 'demo-pmc-commercial-storage-rules';
  let testEnv;

  test.before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId,
      storage: {
        rules: fs.readFileSync(path.join(__dirname, '../../storage.rules'), 'utf8'),
        host: '127.0.0.1',
        port: 9199
      }
    });
  });

  test.after(async () => {
    if (testEnv) await testEnv.cleanup();
  });

  test('unauthenticated users cannot read commercial PDFs', async () => {
    const pathName = 'test-papers/security-check/edition-1/questionPaper/anonymous.pdf';
    const storage = testEnv.unauthenticatedContext().storage();
    await assertFails(getBytes(ref(storage, pathName)));
  });

  test('students cannot read or upload commercial PDFs', async () => {
    const storage = testEnv.authenticatedContext('student-security-test').storage();
    const pathName = 'test-papers/security-check/edition-1/questionPaper/student.pdf';
    await assertFails(uploadBytes(ref(storage, pathName), new Uint8Array([37, 80, 68, 70]), {
      contentType: 'application/pdf'
    }));
    await assertFails(getBytes(ref(storage, pathName)));
  });

  test('the configured admin can upload a PDF but cannot read or delete it directly', async () => {
    const storage = testEnv.authenticatedContext(ADMIN_UID).storage();
    const pathName = 'test-papers/security-check/edition-1/questionPaper/' + crypto.randomUUID() + '.pdf';
    await assertSucceeds(uploadBytes(ref(storage, pathName), new Uint8Array([37, 80, 68, 70, 45]), {
      contentType: 'application/pdf'
    }));
    await assertFails(getBytes(ref(storage, pathName)));
    await assertFails(deleteObject(ref(storage, pathName)));
  });

  test('the admin cannot upload non-PDF content', async () => {
    const storage = testEnv.authenticatedContext(ADMIN_UID).storage();
    const pathName = 'test-papers/security-check/edition-1/questionPaper/' + crypto.randomUUID() + '.txt';
    await assertFails(uploadBytes(ref(storage, pathName), new Uint8Array([80, 77, 67]), {
      contentType: 'text/plain'
    }));
  });

  test('the admin cannot upload a PDF larger than 25 MB', async () => {
    const storage = testEnv.authenticatedContext(ADMIN_UID).storage();
    const pathName = 'test-papers/security-check/edition-1/questionPaper/' + crypto.randomUUID() + '.pdf';
    const oversized = new Uint8Array(MAX_BYTES + 1);
    await assertFails(uploadBytes(ref(storage, pathName), oversized, {
      contentType: 'application/pdf'
    }));
  });
}
