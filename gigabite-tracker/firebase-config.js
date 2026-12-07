// Firebase settings for the team chat.
// Paste the "firebaseConfig" from Firebase console → Project settings → Your apps → Web app here.
// These values are not secret: they only say which Firebase project to talk to.
// What people may read or write is enforced by the database rules (firestore.rules).
export const firebaseConfig = {
  apiKey: "AIzaSyC2_a3ucCCbgVwoZZg9Sh4iMizAEgexe9g",
  authDomain: "gigabite-chat.firebaseapp.com",
  projectId: "gigabite-chat",
  storageBucket: "gigabite-chat.firebasestorage.app",
  messagingSenderId: "356461717483",
  appId: "1:356461717483:web:5092e718ec27344287dbae"
};

// The admin approves new accounts, sees real names, and handles reports.
// Must match ADMIN_EMAIL in firestore.rules. Sign in with Google using this address.
export const ADMIN_EMAIL = ['bojsenmollerkosta7', 'gmail.com'].join('@');
