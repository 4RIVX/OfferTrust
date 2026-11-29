import { initializeApp } from '@firebase/app';
import { GoogleAuthProvider, getAuth, signInWithPopup, signOut } from '@firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const apiKey = import.meta.env.VITE_FIREBASE_API_KEY?.trim();
const app = apiKey
  ? initializeApp({
      apiKey,
      authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || firebaseConfig.authDomain,
      projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || firebaseConfig.projectId,
      appId: import.meta.env.VITE_FIREBASE_APP_ID || firebaseConfig.appId,
      storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || firebaseConfig.storageBucket,
      messagingSenderId:
        import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || firebaseConfig.messagingSenderId,
    })
  : null;
export const auth = app ? getAuth(app) : null;
export const googleProvider = auth ? new GoogleAuthProvider() : null;

export async function signInWithGoogle() {
  if (!auth || !googleProvider) {
    throw new Error('Google sign-in is not configured. Use a demo persona.');
  }
  return signInWithPopup(auth, googleProvider);
}

export async function signOutFirebase() {
  if (!auth) return;
  return signOut(auth);
}
