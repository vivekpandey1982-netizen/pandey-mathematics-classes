// Safe local default. The build process replaces this file in dist/<target>/public.
export const environment = "emulator";
export const firebaseConfig = {
  apiKey: "demo-api-key-not-valid-for-production",
  authDomain: "demo-pmc-mathematics-test.firebaseapp.com",
  projectId: "demo-pmc-mathematics-test",
  storageBucket: "demo-pmc-mathematics-test.firebasestorage.app",
  messagingSenderId: "523762241856",
  appId: "1:000000000000:web:0000000000000000000000"
};
export const emulators = {
  auth: { host: "127.0.0.1", port: 9499 },
  firestore: { host: "127.0.0.1", port: 8480 },
  functions: { host: "127.0.0.1", port: 5401 }
};
export const functionsRegion = "asia-south2";
