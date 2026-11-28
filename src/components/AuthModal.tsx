// Visitor sign-up / log-in modal (Batch 206) — Firebase Auth
// email + password. Same modal shell as ProfilePanel. The password
// never touches our code or Firestore: Firebase Auth verifies it.
// Modes: login | signup | forgot | verify (check your email) |
// complete (signed in, but no username claim yet).

import { useEffect, useState } from 'react';
import { X, Mail, Lock, User as UserIcon, MapPin, CheckCircle2, Send } from 'lucide-react';
import { auth } from '../firebase';
import {
  signUpWithEmail,
  signInWithEmail,
  completeProfile,
  sendResetEmail,
  resendVerificationEmail,
  authErrorMessage
} from '../utils/userAuth';
import CountrySelect from './CountrySelect';

type Mode = 'login' | 'signup' | 'forgot' | 'verify' | 'complete';

interface Props {
  open: boolean;
  onClose: () => void;
  initialMode?: 'login' | 'signup';
  startComplete?: boolean;
  theme?: string;
}

const inputCls =
  'w-full px-3.5 py-2.5 rounded-xl bg-black/50 border border-white/10 focus:border-purple-400/60 outline-none text-sm text-white placeholder:text-white/40';
const labelCls = 'block text-xs font-semibold text-white/70 mb-1.5';
const btnCls =
  'w-full py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-pink-600 text-white text-sm font-semibold hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer';

export default function AuthModal({ open, onClose, initialMode = 'login', startComplete = false, theme = 'dark' }: Props) {
  const [mode, setMode] = useState<Mode>(startComplete ? 'complete' : initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [country, setCountry] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setMode(startComplete ? 'complete' : initialMode);
      setError('');
      setInfo('');
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const light = theme === 'light';
  const panelBg = light ? 'bg-white border-purple-500/20' : 'bg-[#0d0620] border-purple-500/20';
  const titleCol = light ? 'text-[#11052c]' : 'text-white';
  const subCol = light ? 'text-[#5d4d6e]' : 'text-white/60';

  const switchMode = (m: Mode) => {
    setMode(m);
    setError('');
    setInfo('');
  };

  const doLogin = async () => {
    setError('');
    if (!email.trim() || !password) {
      setError('Please enter your email and password.');
      return;
    }
    setBusy(true);
    try {
      const res = await signInWithEmail(email, password);
      if (res.profileLinked) {
        onClose();
      } else {
        switchMode('complete');
        setInfo('Your account is ready — now pick your ARMY username.');
      }
    } catch (e) {
      setError(authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doSignup = async () => {
    setError('');
    if (username.trim().length < 2) {
      setError('Please choose a username (at least 2 characters).');
      return;
    }
    if (!email.trim().includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (!country) {
      setError('Please select your country.');
      return;
    }
    setBusy(true);
    try {
      const res = await signUpWithEmail(email, password, username, country);
      if (res.profileLinked) {
        switchMode('verify');
      } else {
        switchMode('complete');
        setInfo('Your account is created — now pick your ARMY username.');
      }
    } catch (e: any) {
      setError(e?.code === 'auth/username-short' ? 'Please choose a username (at least 2 characters).' : authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doComplete = async () => {
    setError('');
    if (username.trim().length < 2) {
      setError('Please choose a username (at least 2 characters).');
      return;
    }
    if (!country) {
      setError('Please select your country.');
      return;
    }
    setBusy(true);
    try {
      const ok = await completeProfile(username, country);
      if (ok) onClose();
      else setError('Could not save your profile — please try again.');
    } catch (e) {
      setError(authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doForgot = async () => {
    setError('');
    if (!email.trim().includes('@')) {
      setError('Please enter the email you signed up with.');
      return;
    }
    setBusy(true);
    try {
      await sendResetEmail(email);
      setInfo('Reset link sent — check your inbox (and spam folder).');
      switchMode('login');
    } catch (e) {
      setError(authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doResend = async () => {
    setError('');
    setBusy(true);
    try {
      await resendVerificationEmail();
      setInfo('Verification email sent again — check your inbox.');
    } catch (e) {
      setError(authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const title =
    mode === 'login'
      ? 'Log in'
      : mode === 'signup'
        ? 'Create your account'
        : mode === 'forgot'
          ? 'Reset password'
          : mode === 'verify'
            ? 'Check your email'
            : 'Pick your username';

  return (
    <div
      className="fixed inset-0 z-[10002] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-3"
      onClick={onClose}
    >
      <div
        className={`w-full max-w-sm rounded-3xl border ${panelBg} shadow-2xl shadow-purple-950/50 p-5 space-y-4 max-h-[88vh] overflow-y-auto`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between">
          <div>
            <h3 className={`text-lg font-bold ${titleCol}`}>{title}</h3>
            <p className={`text-xs mt-0.5 ${subCol}`}>
              {mode === 'login' && 'Welcome back, ARMY 💜'}
              {mode === 'signup' && 'One account for every device — your username stays yours.'}
              {mode === 'forgot' && 'We will email you a link to set a new password.'}
              {mode === 'verify' && 'Your account is ready — just verify your email to finish.'}
              {mode === 'complete' && 'Your account is signed in — this links it to your ARMY name.'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full flex items-center justify-center bg-white/5 hover:bg-white/10 text-white/70 shrink-0 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">{error}</div>
        )}
        {info && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">{info}</div>
        )}

        {(mode === 'signup' || mode === 'complete') && (
          <div>
            <label className={labelCls}>Username</label>
            <div className="relative">
              <UserIcon className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value.slice(0, 40))}
                placeholder="Your ARMY name"
                className={`${inputCls} pl-10`}
                autoComplete="username"
              />
            </div>
            <p className={`text-[11px] mt-1.5 ${subCol}`}>This is the name shown on your posts, votes and the ARMY wall. One username, one account.</p>
          </div>
        )}

        {(mode === 'signup' || mode === 'complete') && (
          <div>
            <label className={labelCls}>Country</label>
            <div className="relative">
              <MapPin className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40 pointer-events-none z-10" />
              <CountrySelect value={country} onChange={setCountry} className="pl-10" />
            </div>
          </div>
        )}

        {mode !== 'complete' && mode !== 'verify' && (
          <div>
            <label className={labelCls}>Email</label>
            <div className="relative">
              <Mail className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className={`${inputCls} pl-10`}
                autoComplete="email"
              />
            </div>
          </div>
        )}

        {(mode === 'login' || mode === 'signup') && (
          <div>
            <label className={labelCls}>Password</label>
            <div className="relative">
              <Lock className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'At least 6 characters' : 'Your password'}
                className={`${inputCls} pl-10`}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void (mode === 'login' ? doLogin() : doSignup());
                }}
              />
            </div>
            {mode === 'login' && (
              <button
                onClick={() => switchMode('forgot')}
                className="text-xs text-purple-300 hover:text-purple-200 mt-2 cursor-pointer"
              >
                Forgot password?
              </button>
            )}
          </div>
        )}

        {mode === 'verify' && (
          <div className="rounded-2xl border border-purple-500/30 bg-purple-600/10 px-3.5 py-3 space-y-2.5">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <p className={`text-xs leading-relaxed ${light ? 'text-[#11052c]' : 'text-white/85'}`}>
                We sent a verification link to <b>{email || auth.currentUser?.email || 'your email'}</b>. Open it to verify
                your email — your account already works on every device.
              </p>
            </div>
            <button
              onClick={() => void doResend()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-purple-300 hover:text-purple-200 disabled:opacity-50 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" /> Resend verification email
            </button>
          </div>
        )}

        {mode === 'login' && (
          <button onClick={() => void doLogin()} disabled={busy} className={btnCls}>
            {busy ? 'Logging in…' : 'Log in'}
          </button>
        )}
        {mode === 'signup' && (
          <button onClick={() => void doSignup()} disabled={busy} className={btnCls}>
            {busy ? 'Creating your account…' : 'Sign up'}
          </button>
        )}
        {mode === 'forgot' && (
          <button onClick={() => void doForgot()} disabled={busy} className={btnCls}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
        )}
        {mode === 'complete' && (
          <button onClick={() => void doComplete()} disabled={busy} className={btnCls}>
            {busy ? 'Saving…' : 'Save my profile'}
          </button>
        )}
        {mode === 'verify' && (
          <button onClick={onClose} className={btnCls}>
            Done
          </button>
        )}

        {(mode === 'login' || mode === 'signup' || mode === 'forgot') && (
          <p className={`text-xs text-center ${subCol}`}>
            {mode === 'login' ? (
              <>
                New here?{' '}
                <button onClick={() => switchMode('signup')} className="font-semibold text-purple-300 hover:text-purple-200 cursor-pointer">
                  Create an account
                </button>
              </>
            ) : mode === 'signup' ? (
              <>
                Already have an account?{' '}
                <button onClick={() => switchMode('login')} className="font-semibold text-purple-300 hover:text-purple-200 cursor-pointer">
                  Log in
                </button>
              </>
            ) : (
              <>
                Remembered it?{' '}
                <button onClick={() => switchMode('login')} className="font-semibold text-purple-300 hover:text-purple-200 cursor-pointer">
                  Back to log in
                </button>
              </>
            )}
          </p>
        )}

      </div>
    </div>
  );
}
