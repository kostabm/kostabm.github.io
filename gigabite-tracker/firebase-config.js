// Firebase settings for the team chat.
// Paste the "firebaseConfig" from Firebase console → Project settings → Your apps → Web app here.
// These values are not secret: they only say which Firebase project to talk to.
// What people may read or write is enforced by the database rules (firestore.rules).
export const firebaseConfig = null;

// The admin approves new accounts, sees real names, and handles reports.
// Must match ADMIN_EMAIL in firestore.rules. Sign in with Google using this address.
export const ADMIN_EMAIL = ['bojsenmollerkosta7', 'gmail.com'].join('@');
