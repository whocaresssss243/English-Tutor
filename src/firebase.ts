import { initializeApp } from 'firebase/app';
import { getAuth, signInWithPopup, GoogleAuthProvider, signOut } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

/**
 * signInWithPopup — and it must stay that way while this app is hosted
 * anywhere other than Firebase Hosting.
 *
 * signInWithRedirect was tried here and produced an infinite sign-in loop:
 * pick a Google account, land back on the signed-out page, repeat. The cause
 * is structural, not a bug in our code. Firebase's redirect flow completes via
 * a cross-origin iframe pointing at `authDomain`
 * (gen-lang-client-...firebaseapp.com), but this app is served from
 * english-tutor-...run.app. Chrome blocks that third-party storage access, so
 * getRedirectResult() resolves to null with no error at all, the SDK never
 * finalises the session, and the user appears signed out again.
 *
 * Google's own guidance for apps not on Firebase Hosting lists
 * signInWithPopup as the primary fix:
 * https://firebase.google.com/docs/auth/web/redirect-best-practices
 *
 * Do NOT "fix" a popup-blocked report by switching back to redirect — that
 * trades a visible, actionable error for a silent loop. The real alternatives,
 * if popups ever become unacceptable, are to serve the auth handler
 * same-origin: proxy /__/auth/* from this Express server to the Firebase
 * authDomain, or self-host the sign-in helper. Both keep redirect first-party;
 * neither is needed while popup works.
 *
 * Throws on failure so the caller can show something useful — the original
 * version swallowed every error into console.error, which is why a failed
 * sign-in looked like a dead button.
 */
export const loginWithGoogle = async () => {
  const provider = new GoogleAuthProvider();
  await signInWithPopup(auth, provider);
};

/** Learner-facing copy for the ways sign-in realistically fails. */
export function describeSignInError(err: unknown): string | null {
  const code = (err as { code?: string })?.code ?? '';
  switch (code) {
    // The learner closed the window or dismissed the account chooser. Not an
    // error worth showing them — they know they cancelled.
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
      return null;
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in window. Allow pop-ups for this site (look for the blocked-popup icon in the address bar), then try again.';
    case 'auth/unauthorized-domain':
      return 'Sign-in is not enabled for this web address yet. The site owner needs to add it to the project’s authorized domains.';
    case 'auth/network-request-failed':
      return 'Sign-in could not reach Google. Check your internet connection and try again.';
    case 'auth/too-many-requests':
      return 'Too many sign-in attempts. Please wait a moment and try again.';
    default:
      return code
        ? `Sign-in failed (${code}). Please try again.`
        : 'Sign-in failed. Please try again.';
  }
}

export const logout = async () => {
  try {
    await signOut(auth);
  } catch (error) {
    console.error("Error signing out", error);
  }
};

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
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
  }
}

/**
 * Log a Firestore failure with enough context to debug a rules rejection.
 *
 * This deliberately does NOT throw. It used to, and its main callers are
 * onSnapshot error callbacks — throwing from those produces an uncaught
 * exception that React cannot catch, so a transient permission error took the
 * whole page down instead of degrading to an empty list.
 */
export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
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
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
}
