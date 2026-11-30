// Creates disposable identities and student profiles in the Firebase Auth and
// Firestore emulators only. Never run this against a production project.
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const PROJECT_ID = process.env.GCLOUD_PROJECT || 'demo-pmc-mathematics-test';
const ADMIN_UID = '6Z7MBdLK3HT4HDlXGiCXmQFron42';
if (process.env.FIRESTORE_EMULATOR_HOST == null || process.env.FIREBASE_AUTH_EMULATOR_HOST == null) {
  console.error('STOP: emulator host variables are missing. Do not seed a non-emulator project.');
  process.exit(1);
}
const app = initializeApp({ projectId: PROJECT_ID });
const auth = getAuth(app);
const db = getFirestore(app);

async function ensureUser({ uid, email, password, name, studentClass, status, admin = false }) {
  let user;
  try {
    user = await auth.getUser(uid);
    user = await auth.updateUser(uid, { email, password, displayName: name, emailVerified: true, disabled: false });
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    user = await auth.createUser({ uid, email, password, displayName: name, emailVerified: true });
  }
  if (!admin) {
    await db.doc(`students/${uid}`).set({
      name, email, class: studentClass, status,
      createdAt: FieldValue.serverTimestamp()
    }, { merge: true });
  }
  return user;
}

(async () => {
  try {
    await ensureUser({ uid: ADMIN_UID, email: 'admin@pmc-emulator.test', password: 'PMC-Admin-Test-2026!', name: 'PMC Test Admin', admin: true });
    await ensureUser({ uid: 'pmc-pending-class10', email: 'pending10@pmc-emulator.test', password: 'PMC-Student-Test-2026!', name: 'Pending Student', studentClass: '10', status: 'pending' });
    await ensureUser({ uid: 'pmc-approved-class10', email: 'student10@pmc-emulator.test', password: 'PMC-Student-Test-2026!', name: 'Approved Class 10 Student', studentClass: '10', status: 'approved' });
    await ensureUser({ uid: 'pmc-approved-class11', email: 'student11@pmc-emulator.test', password: 'PMC-Student-Test-2026!', name: 'Approved Class 11 Student', studentClass: '11', status: 'approved' });
    console.log('Emulator seed complete. Four disposable users are ready.');
    console.log('Admin: admin@pmc-emulator.test');
    console.log('Pending student: pending10@pmc-emulator.test');
    console.log('Approved Class 10: student10@pmc-emulator.test');
    console.log('Approved Class 11: student11@pmc-emulator.test');
    console.log('Test password for all users: see docs/WINDOWS_EMULATOR_QUICK_START_V13_2.md');
    process.exit(0);
  } catch (error) {
    console.error('Emulator seeding failed:', error.message);
    process.exit(1);
  }
})();
