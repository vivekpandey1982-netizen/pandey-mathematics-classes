'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('commercial student Firestore rules enforce owner-read-only and server-write-only access', {
  skip: process.env.RUN_FIRESTORE_RULES_TESTS !== '1'
}, async () => {
  const {
    initializeTestEnvironment,
    assertSucceeds,
    assertFails
  } = require('@firebase/rules-unit-testing');
  const { doc, getDoc, setDoc, updateDoc, deleteDoc } = require('firebase/firestore');

  const projectId = 'demo-pmc-commercial-rules';
  const rules = fs.readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf8');
  const adminUid = '6Z7MBdLK3HT4HDlXGiCXmQFron42';
  const env = await initializeTestEnvironment({
    projectId,
    firestore: { rules }
  });

  try {
    await env.withSecurityRulesDisabled(async context => {
      await context.firestore().doc('commercialStudents/student-a').set({
        uid: 'student-a',
        email: 'student-a@example.com',
        accountStatus: 'active'
      });
      await context.firestore().doc('students/pmc-student').set({
        name: 'PMC Student', email: 'pmc@example.com', class: '12',
        status: 'approved', createdAt: new Date()
      });
      await context.firestore().doc('examAttempts/attempt-private').set({
        studentUid: 'pmc-student', examId: 'exam-1',
        questionSnapshot: [{ text: 'Q', correctIndex: 2, explanation: 'Private key' }]
      });
    });

    const ownerDb = env.authenticatedContext('student-a', {
      email: 'student-a@example.com',
      email_verified: true
    }).firestore();
    const otherDb = env.authenticatedContext('student-b').firestore();
    const adminDb = env.authenticatedContext(adminUid).firestore();
    const unauthenticatedDb = env.unauthenticatedContext().firestore();

    await assertSucceeds(getDoc(doc(ownerDb, 'commercialStudents/student-a')));
    await assertFails(getDoc(doc(otherDb, 'commercialStudents/student-a')));
    await assertFails(getDoc(doc(unauthenticatedDb, 'commercialStudents/student-a')));
    await assertSucceeds(getDoc(doc(adminDb, 'commercialStudents/student-a')));
    
    const pmcDb = env.authenticatedContext('pmc-student').firestore();
    await assertFails(getDoc(doc(pmcDb, 'examAttempts/attempt-private')));
    await assertSucceeds(getDoc(doc(adminDb, 'examAttempts/attempt-private')));
    await assertFails(getDoc(doc(otherDb, 'examAttempts/attempt-private')));

    await assertFails(setDoc(doc(ownerDb, 'commercialStudents/student-a'), {
      uid: 'student-a',
      email: 'changed@example.com',
      accountStatus: 'active'
    }));
    await assertFails(updateDoc(doc(ownerDb, 'commercialStudents/student-a'), {
      email: 'changed@example.com'
    }));
    await assertFails(deleteDoc(doc(ownerDb, 'commercialStudents/student-a')));
    await assertFails(setDoc(doc(adminDb, 'commercialStudents/admin-created'), {
      uid: 'admin-created'
    }));
  } finally {
    await env.cleanup();
  }
});
