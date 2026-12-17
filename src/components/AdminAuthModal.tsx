import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Lock,
  LogOut,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  getCustomGisClientId,
  isPrimaryAdminEmail,
  PRIMARY_ADMIN_EMAIL,
  registerWhitelistedSupervisorPassword,
  saveCustomGisClientId,
  setSessionAdminEmail,
  signInSupervisorWithPassword,
  signInWithGoogleSheets,
  signOutGovernance,
  verifyAdminWithServer,
} from '../services/googleAuthService';

interface AdminAuthModalProps {
  open: boolean;
  isAdmin: boolean;
  adminEmail: string | null;
  hasToken: boolean;
  onClose: () => void;
  onAuthenticated: (email: string, accessToken: string | null) => void;
  onSignOut: () => void;
}

export const AdminAuthModal: React.FC<AdminAuthModalProps> = ({
  open,
  isAdmin,
  adminEmail,
  hasToken,
  onClose,
  onAuthenticated,
  onSignOut,
}) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [emailInput, setEmailInput] = useState('');
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [verifiedRole, setVerifiedRole] = useState<'admin' | 'supervisor' | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordMode, setPasswordMode] = useState<'signin' | 'register'>('signin');
  const [customClientId, setCustomClientId] = useState(getCustomGisClientId);
  const [showClientConfig, setShowClientConfig] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notAuthorizedNotice, setNotAuthorizedNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  const isCurrentPrimary = isPrimaryAdminEmail(adminEmail);

  const resetAndClose = () => {
    setStep(1);
    setEmailInput('');
    setPasswordInput('');
    setPasswordMode('signin');
    setError(null);
    setNotAuthorizedNotice(null);
    onClose();
  };

  const handleStep1 = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = emailInput.trim().toLowerCase();
    if (!clean) {
      setError('Enter an authorized Admin or Supervisor email.');
      return;
    }
    setError(null);
    setNotAuthorizedNotice(null);
    setLoading(true);
    try {
      const check = await verifyAdminWithServer(clean);
      if (!check.authorized) {
        setNotAuthorizedNotice(clean);
        setError('This email is not in the authorized Admin/Supervisor whitelist.');
        return;
      }
      setVerifiedEmail(clean);
      setVerifiedRole(check.role ?? (check.isPrimaryAdmin ? 'admin' : 'supervisor'));
      setStep(2);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async (requestSheetsScope = false) => {
    setError(null);
    setNotAuthorizedNotice(null);
    setLoading(true);
    try {
      saveCustomGisClientId(customClientId);
      const hint = verifiedEmail || adminEmail || PRIMARY_ADMIN_EMAIL;
      const { email, accessToken } = await signInWithGoogleSheets(hint, requestSheetsScope);
      const signedInEmail = (email || verifiedEmail || '').trim().toLowerCase();
      const check = await verifyAdminWithServer(signedInEmail);
      if (!check.authorized) {
        await signOutGovernance();
        setNotAuthorizedNotice(signedInEmail);
        setError(`Signed-in Google account (${signedInEmail}) is not in the authorized Admin/Supervisor whitelist.`);
        return;
      }
      setSessionAdminEmail(signedInEmail);
      onAuthenticated(signedInEmail, accessToken);
      resetAndClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Sign-In failed.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const activeEmail = verifiedEmail.trim().toLowerCase();
    if (!activeEmail) {
      setStep(1);
      return;
    }
    if (!passwordInput || passwordInput.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      if (passwordMode === 'register') {
        await registerWhitelistedSupervisorPassword(activeEmail, passwordInput);
      } else {
        await signInSupervisorWithPassword(activeEmail, passwordInput);
      }
      onAuthenticated(activeEmail, null);
      resetAndClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Email/Password authentication failed.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleServerVerifiedUnlock = async () => {
    const activeEmail = verifiedEmail.trim().toLowerCase();
    if (!activeEmail) {
      setStep(1);
      setError('Verify an authorized Admin or Supervisor email first.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const check = await verifyAdminWithServer(activeEmail);
      if (!check.authorized) {
        setNotAuthorizedNotice(activeEmail);
        setError('This email is no longer in the authorized Admin/Supervisor whitelist.');
        return;
      }
      saveCustomGisClientId(customClientId);
      setSessionAdminEmail(activeEmail);
      onAuthenticated(activeEmail, null);
      resetAndClose();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-main)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-main)] px-5 py-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              {isAdmin ? 'Governance Session' : 'Governance Authentication'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-main)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          {isAdmin ? (
            <div className="space-y-4">
              <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/15 p-3.5 text-[15px] font-bold">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 font-extrabold text-emerald-800 dark:text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" />
                    Governance Mode Unlocked
                  </span>
                  <span
                    className={`rounded border px-2 py-0.5 text-xs font-extrabold ${
                      isCurrentPrimary
                        ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-800 dark:text-emerald-200'
                        : 'border-blue-500/40 bg-blue-500/20 text-blue-800 dark:text-blue-200'
                    }`}
                  >
                    {isCurrentPrimary ? 'Primary Admin' : 'Authorized Supervisor'}
                  </span>
                </div>
                <div className="mt-1.5 text-[var(--text-main)]">
                  Authorized account: <span className="font-mono font-extrabold">{adminEmail}</span>
                </div>
                <div className="mt-1 text-[13px] font-semibold text-[var(--text-sub)]">
                  Sheets sync mode:{' '}
                  {hasToken ? 'Personal OAuth Connected' : 'Service Account / Server Sync Ready'}
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/15 p-2.5 text-[15px] font-bold text-red-700 dark:text-red-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {!hasToken && (
                <button
                  type="button"
                  onClick={() => handleGoogleSignIn(true)}
                  disabled={loading}
                  className="flex w-full items-center justify-center gap-2.5 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-extrabold text-slate-900 transition-colors hover:bg-slate-100 disabled:opacity-60"
                >
                  <GoogleIcon />
                  <span>{loading ? 'Connecting...' : 'Connect Personal Sheets OAuth (Optional)'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  onSignOut();
                  onClose();
                }}
                className="flex w-full items-center justify-center gap-2 rounded-md border border-red-500/40 bg-red-500/15 px-4 py-2.5 text-sm font-extrabold text-red-700 dark:text-red-300 hover:bg-red-500/25"
              >
                <LogOut className="h-4 w-4" />
                Lock Governance &amp; Return to Agent Mode
              </button>
            </div>
          ) : step === 1 ? (
            <form onSubmit={handleStep1} className="space-y-4">
              <div className="text-[15px] font-bold text-[var(--text-muted)]">
                Step 1 of 2: Enter an authorized Admin or Supervisor email address to unlock Governance Console.
              </div>
              <div>
                <label className="mb-1.5 block text-[15px] font-extrabold text-[var(--text-main)]">
                  Authorized Email
                </label>
                <input
                  type="email"
                  required
                  autoFocus
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder={PRIMARY_ADMIN_EMAIL}
                  className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-[15px] font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                />
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/15 p-2.5 text-[15px] font-bold text-red-700 dark:text-red-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {notAuthorizedNotice && (
                <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 p-3.5 space-y-2.5 text-sm">
                  <div className="font-extrabold text-blue-800 dark:text-blue-300">
                    Read-Only View Mode (Agent Access)
                  </div>
                  <p className="font-semibold text-[var(--text-sub)] leading-relaxed">
                    <span className="font-mono font-extrabold">{notAuthorizedNotice}</span> can use Executive Dashboard, Operational Reports, Consignment Lookup, and Inspector live in View Mode without Governance access.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setNotAuthorizedNotice(null);
                      setError(null);
                      onClose();
                    }}
                    className="w-full rounded-md bg-emerald-600 px-3 py-2 text-sm font-extrabold text-white hover:bg-emerald-500"
                  >
                    Continue in View Mode
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-extrabold text-white hover:bg-blue-500 disabled:opacity-60"
              >
                <Lock className="h-4 w-4" />
                {loading ? 'Verifying Whitelist...' : 'Verify Email'}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3.5 text-[15px] font-bold text-[var(--text-main)]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-extrabold">Step 2 of 2: Authenticate Session</span>
                  <span
                    className={`rounded border px-2 py-0.5 text-xs font-extrabold ${
                      verifiedRole === 'admin'
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'border-blue-500/40 bg-blue-500/15 text-blue-700 dark:text-blue-300'
                    }`}
                  >
                    {verifiedRole === 'admin' ? 'Primary Admin' : 'Authorized Supervisor'}
                  </span>
                </div>
                <div className="mt-1 text-[var(--text-sub)]">
                  Verified:{' '}
                  <span className="font-mono font-extrabold text-emerald-700 dark:text-emerald-400">
                    {verifiedEmail}
                  </span>
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/15 p-2.5 text-[15px] font-bold text-red-700 dark:text-red-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => handleGoogleSignIn(false)}
                disabled={loading}
                className="flex w-full items-center justify-center gap-3 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-extrabold text-slate-900 transition-colors hover:bg-slate-100 disabled:opacity-60"
              >
                <GoogleIcon />
                <span>{loading ? 'Signing in...' : 'Sign in with Google'}</span>
              </button>

              {/* Firebase Email + Password Sign-In / First-Time Whitelisted Sign-Up */}
              <form
                onSubmit={handlePasswordSubmit}
                className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2 text-[13px] font-extrabold text-[var(--text-sub)]">
                  <span className="inline-flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    {passwordMode === 'register'
                      ? 'Set Password (Whitelisted Supervisor)'
                      : 'Sign in with Password'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setPasswordMode((m) => (m === 'signin' ? 'register' : 'signin'));
                    }}
                    className="text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    {passwordMode === 'signin' ? 'First time? Set Password' : 'Already set? Sign In'}
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    type="password"
                    minLength={6}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder={
                      passwordMode === 'register'
                        ? 'Create password (6+ chars)'
                        : 'Enter password'
                    }
                    className="flex-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-[15px] font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="whitespace-nowrap shrink-0 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-extrabold text-white hover:bg-blue-500 disabled:opacity-60"
                  >
                    {passwordMode === 'register' ? 'Create & Unlock' : 'Unlock'}
                  </button>
                </div>
              </form>

              <button
                type="button"
                disabled={loading}
                onClick={handleServerVerifiedUnlock}
                className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm font-extrabold text-[var(--text-main)] hover:opacity-85 disabled:opacity-60"
              >
                Enter Governance Console (Service Account / Server Sync)
              </button>

              {/* Optional Custom GIS Client ID for Free Hosts */}
              <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]">
                <button
                  type="button"
                  onClick={() => setShowClientConfig((v) => !v)}
                  className="flex w-full items-center justify-between px-3 py-2 text-[13px] font-extrabold text-[var(--text-sub)] hover:text-[var(--text-main)]"
                >
                  <span>Custom Google OAuth Client ID (Optional)</span>
                  {showClientConfig ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
                {showClientConfig && (
                  <div className="border-t border-[var(--border-main)] p-3 space-y-1.5">
                    <input
                      type="text"
                      value={customClientId}
                      onChange={(e) => setCustomClientId(e.target.value)}
                      placeholder="xxxx-xxxx.apps.googleusercontent.com (optional)"
                      className="w-full rounded border border-[var(--border-main)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[13px] font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                    />
                    <p className="text-[13px] font-semibold text-[var(--text-muted)]">
                      Optional when using custom OAuth credentials on external hosts. Server Service Account handles background sync automatically.
                    </p>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  setStep(1);
                  setError(null);
                  setPasswordInput('');
                }}
                className="w-full text-center text-sm font-extrabold text-[var(--text-muted)] hover:text-[var(--text-main)]"
              >
                Back to Email Verification
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

function GoogleIcon() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}
