// Visitor accounts (Batch 206) — Firebase Auth email + password.
//
// The password NEVER touches our code or Firestore: Firebase Auth
// verifies it on Google's servers. The email lives only in Auth
// (never in Firestore — the users collection is publicly listable,
// so no email addresses go there). The link between an Auth user
// and their site profile is the users doc's `profileId` claim,
// which is the Auth UID: the same claim the anonymous username
// registry (Batch 102) already understands, so an account's
// username stays unique and protected by the same rules.

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendEmailVerification,
  sendPasswordResetEmail,
  onAuthStateChanged
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import { collection, query, where, limit, getDocs } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { getProfile, saveProfile, clearProfile, forgetLastProfile } from './profile';

export type { User };

const QUIZ_KEY = 'bts_quiz_profile';

// Batch 207 — one login covers everything. Firebase Auth keeps
// the session in this browser (local persistence), so a visitor
// who logged in once is still logged in on every tab, every
// form and every game — the gates below only ever ask a visitor
// who is NOT logged in, and never ask twice.
//
// When a gate needs the login form it dispatches this event and
// App.tsx opens the AuthModal in login mode — no prop drilling
// through the sections.
export const AUTH_OPEN_EVENT = 'bg-open-auth';

export function openAuthModal(): void {
  try {
    window.dispatchEvent(new Event(AUTH_OPEN_EVENT));
  } catch {}
}

/** True when a Firebase Auth session is live in this browser. */
export function isLoggedIn(): boolean {
  try {
    return !!auth.currentUser;
  } catch {
    return false;
  }
}

/** Sync the games' player card from the account profile, so a
 * logged-in visitor never sees the username gate again. */
export function ensureQuizIdentity(): void {
  try {
    if (!auth.currentUser) return;
    const p = getProfile();
    if (!p?.name) return;
    const next = JSON.stringify({ username: p.name, emoji: p.emoji || '💜', photo: p.photo || '' });
    if (localStorage.getItem(QUIZ_KEY) !== next) localStorage.setItem(QUIZ_KEY, next);
  } catch {}
}

// Batch 208 — the BackendContext identity (bts_active_user) is a
// separate copy of the visitor's name. It is kept in sync with
// the account here, and cleared on logout, so a log out is
// complete in one tap with no stale name left anywhere. The
// context re-reads the key when this event fires.
export const ACTIVE_USER_EVENT = 'bg-active-user';
const ACTIVE_USER_KEY = 'bts_active_user';

export function syncActiveUser(u: { username: string; displayName: string; avatarUrl: string } | null): void {
  try {
    if (u) localStorage.setItem(ACTIVE_USER_KEY, JSON.stringify(u));
    else localStorage.removeItem(ACTIVE_USER_KEY);
  } catch {}
  try {
    window.dispatchEvent(new Event(ACTIVE_USER_EVENT));
  } catch {}
}

function usernameKeyOf(name: string): string {
  return String(name || '').toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 60);
}

/** Friendly English message for a Firebase Auth error. */
export function authErrorMessage(e: any): string {
  const code = String(e?.code || '');
  switch (code) {
    case 'auth/email-already-in-use':
      return 'This email already has an account — try logging in instead.';
    case 'auth/invalid-email':
      return "That email address doesn't look right.";
    case 'auth/weak-password':
      return 'Password must be at least 6 characters.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Wrong email or password — please try again.';
    case 'auth/too-many-requests':
      return 'Too many attempts — please wait a little and try again.';
    case 'auth/network-request-failed':
      return 'Network error — check your connection and try again.';
    case 'auth/username-taken':
      return 'That username is already taken — please choose a different name.';
    default:
      return 'Something went wrong — please try again.';
  }
}

async function checkUsernameAvailable(name: string, uid: string): Promise<boolean> {
  try {
    const res: any = await fetch('/api/profile/check-name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, profileId: uid })
    }).then((r) => r.json());
    return res && res.success !== false && !res.taken;
  } catch {
    return false;
  }
}

/** Claim the username in the registry, linked to this Auth UID. */
async function registerHandle(username: string, uid: string, country: string): Promise<boolean> {
  try {
    const res: any = await fetch('/api/users/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, displayName: username, profileId: uid, country })
    }).then((r) => r.json());
    return !!res && res.success !== false;
  } catch {
    return false;
  }
}

export interface LinkedProfile {
  username: string;
  displayName: string;
  country: string;
  avatarUrl: string;
}

/** The users doc claimed by this Auth UID, or null. */
export async function fetchLinkedProfile(uid: string): Promise<LinkedProfile | null> {
  try {
    const snap = await getDocs(
      query(collection(db, 'users'), where('profileId', '==', uid), limit(1))
    );
    if (snap.empty) return null;
    const d: any = snap.docs[0].data();
    return {
      username: String(d.username || ''),
      displayName: String(d.displayName || d.username || ''),
      country: String(d.country || ''),
      avatarUrl: String(d.avatarUrl || '')
    };
  } catch {
    return null;
  }
}

/** Load the linked profile into this browser's local profile. */
export async function applyLinkedProfile(uid: string): Promise<LinkedProfile | null> {
  const linked = await fetchLinkedProfile(uid);
  if (!linked || !linked.displayName) return null;
  const cur = getProfile();
  const name = linked.displayName.slice(0, 40);
  saveProfile({
    id: uid,
    name,
    emoji: cur?.emoji || '💜',
    photo: linked.avatarUrl || cur?.photo || '',
    bias: cur?.bias || '',
    country: linked.country || cur?.country || '',
    createdAt: cur?.createdAt || new Date().toISOString()
  });
  // Batch 207 — the games' player card follows the account
  // identity (same values), so a logged-in visitor never sees
  // the username gate again.
  try {
    localStorage.setItem(QUIZ_KEY, JSON.stringify({ username: name, emoji: cur?.emoji || '💜', photo: linked.avatarUrl || cur?.photo || '' }));
  } catch {}
  // Batch 208 — the BackendContext identity follows the account
  // too, so nothing shows the old guest name after login.
  syncActiveUser({ username: linked.username || usernameKeyOf(name), displayName: name, avatarUrl: linked.avatarUrl || cur?.photo || '' });
  return linked;
}

export interface AuthResult {
  user: User;
  profileLinked: boolean;
}

/**
 * Sign up with email + password, claim the username, and send the
 * verification email. Returns profileLinked=false only when the
 * Auth account was created but the username claim failed — the
 * caller then shows the complete-profile step.
 */
export async function signUpWithEmail(
  email: string,
  password: string,
  username: string,
  country: string
): Promise<AuthResult> {
  const cleanName = String(username || '').trim();
  if (cleanName.length < 2) throw Object.assign(new Error('Name too short'), { code: 'auth/username-short' });
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  const uid = cred.user.uid;
  const available = await checkUsernameAvailable(cleanName, uid);
  let linked = false;
  if (available) {
    linked = await registerHandle(cleanName, uid, country);
    if (linked) await applyLinkedProfile(uid);
  }
  try {
    await sendEmailVerification(cred.user);
  } catch {
    // Verification email failing must not block the sign-up;
    // the user can resend it from their profile.
  }
  return { user: cred.user, profileLinked: linked };
}

/** Log in and sync the linked profile into this browser. */
export async function signInWithEmail(email: string, password: string): Promise<AuthResult> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  const linked = await applyLinkedProfile(cred.user.uid);
  return { user: cred.user, profileLinked: !!linked };
}

/** Finish the profile for a signed-in user whose Auth account has
 * no username claim yet (e.g. the claim failed during sign-up). */
export async function completeProfile(username: string, country: string): Promise<boolean> {
  const user = auth.currentUser;
  if (!user) return false;
  const cleanName = String(username || '').trim();
  if (cleanName.length < 2) return false;
  const available = await checkUsernameAvailable(cleanName, user.uid);
  if (!available) throw Object.assign(new Error('Username taken'), { code: 'auth/username-taken' });
  const ok = await registerHandle(cleanName, user.uid, country);
  if (!ok) return false;
  await applyLinkedProfile(user.uid);
  return true;
}

/** Log out of Firebase Auth and clear this browser's profile. The
 * account itself is the restore mechanism — logging in again on
 * any device brings the same profile back. */
export async function signOutUser(): Promise<void> {
  try {
    await signOut(auth);
  } catch {}
  try {
    localStorage.removeItem(QUIZ_KEY);
  } catch {}
  clearProfile();
  // Batch 208 — one-tap, complete logout: the restore stash from
  // any earlier anonymous logout goes too, and the BackendContext
  // identity is cleared (the context resets to the guest name
  // when the event fires — no reload needed).
  forgetLastProfile();
  syncActiveUser(null);
}

/** Email a password-reset link (Firebase sends it). */
export async function sendResetEmail(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

/** Resend the verification email to the signed-in user. */
export async function resendVerificationEmail(): Promise<void> {
  if (!auth.currentUser) return;
  await sendEmailVerification(auth.currentUser);
}

/**
 * Subscribe to Auth state. When a user is signed in, the linked
 * profile is synced into this browser if it is missing or belongs
 * to someone else. Returns the unsubscribe function.
 */
export function listenAuthState(cb: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      const local = getProfile();
      if (!local || local.id !== user.uid) {
        void applyLinkedProfile(user.uid).catch(() => {});
      }
    }
    cb(user);
  });
}
