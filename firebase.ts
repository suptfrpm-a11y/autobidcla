import { initializeApp, getApps, getApp } from 'firebase/app';
import { getFirestore, initializeFirestore, doc, getDocFromServer } from 'firebase/firestore';
import {
  getAuth,
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  signInWithPopup as firebaseSignInWithPopup,
  UserCredential
} from 'firebase/auth';
import firebaseConfig from './firebase-applet-config.json';

// Optional: show our own domain (e.g. auksion.store) instead of *.firebaseapp.com on the Google sign-in popup.
// Only used when "customAuthDomain" is set in firebase-applet-config.json AND the page is opened on that domain
// (or its www. version). Any other host (onrender.com, localhost) keeps the normal Firebase domain.
const customAuthDomain = String((firebaseConfig as any).customAuthDomain || '').trim().toLowerCase();
const currentHost = typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';
const useCustomAuthDomain =
  !!customAuthDomain && (currentHost === customAuthDomain || currentHost === `www.${customAuthDomain}`);
const effectiveFirebaseConfig = useCustomAuthDomain
  ? { ...firebaseConfig, authDomain: window.location.host }
  : firebaseConfig;

const app = getApps().length > 0 ? getApp() : initializeApp(effectiveFirebaseConfig);
const typedFirebaseConfig = firebaseConfig as typeof firebaseConfig & { firestoreDatabaseId?: string };
const firestoreDatabaseId =
  typedFirebaseConfig.firestoreDatabaseId &&
  typedFirebaseConfig.firestoreDatabaseId.trim() &&
  typedFirebaseConfig.firestoreDatabaseId !== '(default)'
    ? typedFirebaseConfig.firestoreDatabaseId
    : undefined;
// Auto-detect long-polling: if the browser/network blocks or stalls Firestore's streaming connection
// (which otherwise causes a 10-15s wait before falling back), it switches to long-polling quickly.
let db: ReturnType<typeof getFirestore>;
try {
  db = initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, firestoreDatabaseId as any);
} catch {
  // Already initialized (e.g. hot reload) - reuse the existing instance
  db = getFirestore(app, firestoreDatabaseId as any);
}
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

let activePopupPromise: Promise<UserCredential> | null = null;
let installedAuthAssertionGuard = false;

function installPopupAssertionGuard() {
  if (installedAuthAssertionGuard || typeof window === 'undefined') return;
  installedAuthAssertionGuard = true;
  // Guard against upstream @firebase/auth v12 unawaited onAuthEvent race when popup closes/cancels mid-flight
  window.addEventListener('unhandledrejection', (event) => {
    const msg = String(event?.reason?.message || event?.reason || '');
    if (msg.includes('INTERNAL ASSERTION FAILED: Pending promise was never set')) {
      event.preventDefault();
    }
  });
}

installPopupAssertionGuard();

export function formatPopupAuthError(err: any): string {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  if (code === 'auth/popup-closed-by-user' || msg.includes('popup-closed-by-user')) {
    return 'Sign-in popup was closed before completing. Please try again.';
  }
  if (code === 'auth/cancelled-popup-request' || code === 'auth/popup-already-in-progress') {
    return 'A sign-in popup is already open. Please finish or close it before trying again.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the sign-in popup. Please allow popups for this site and try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This app domain is not yet authorized in Firebase Authentication settings.';
  }
  if (msg.includes('Pending promise was never set')) {
    return 'Sign-in popup was interrupted. Please try clicking the sign-in button again.';
  }
  return msg || 'OAuth sign-in failed. Please try again.';
}

export async function safeSignInWithPopup(
  providerType: 'google',
  options?: { loginHint?: string; prompt?: string }
): Promise<UserCredential> {
  if (activePopupPromise) {
    const busyErr: any = new Error('A sign-in popup is already open. Please finish or close it before trying again.');
    busyErr.code = 'auth/popup-already-in-progress';
    throw busyErr;
  }

  const provider = new GoogleAuthProvider();

  const customParams: Record<string, string> = {};
  if (options?.prompt) {
    customParams.prompt = options.prompt;
  }
  if (options?.loginHint) {
    customParams.login_hint = options.loginHint;
  }
  if (Object.keys(customParams).length > 0) {
    provider.setCustomParameters(customParams);
  }

  const runPromise = firebaseSignInWithPopup(auth, provider, browserPopupRedirectResolver);
  activePopupPromise = runPromise;

  try {
    return await runPromise;
  } catch (err: any) {
    const wrapped: any = new Error(formatPopupAuthError(err));
    wrapped.code = err?.code || 'auth/popup-error';
    throw wrapped;
  } finally {
    if (activePopupPromise === runPromise) {
      activePopupPromise = null;
    }
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  return {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

export { app, db, auth, googleProvider };
export * from 'firebase/firestore';
export {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  sendEmailVerification,
  RecaptchaVerifier,
  linkWithPhoneNumber,
  signInWithPhoneNumber,
  PhoneAuthProvider,
  updatePhoneNumber,
  linkWithCredential,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword
} from 'firebase/auth';
export type { User as FirebaseUser, Unsubscribe, ConfirmationResult } from 'firebase/auth';
