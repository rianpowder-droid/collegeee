// Hanya fungsi Firebase yang dipakai aplikasi. Di-bundle oleh esbuild ke vendor/firebase-sdk.js
export { initializeApp } from 'firebase/app';
export {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, setPersistence, browserLocalPersistence, signOut
} from 'firebase/auth';
export { getFirestore, doc, setDoc, onSnapshot } from 'firebase/firestore';
export { getStorage, ref as sRef, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage';
