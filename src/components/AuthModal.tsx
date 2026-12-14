import { useState } from 'react';
import { Check, Copy, KeyRound, ShieldCheck, X } from 'lucide-react';
import type { PublicUser } from '../../shared/types.ts';
import { api, setAuthToken } from '../lib/api.ts';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (user: PublicUser) => void;
}

export function AuthModal({ open, onClose, onAuthenticated }: AuthModalProps) {
  const [mode, setMode] = useState<'register' | 'login' | 'recover'>('register');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [recoveryInput, setRecoveryInput] = useState('');
  const [issuedRecoveryCode, setIssuedRecoveryCode] = useState<string | null>(null);
  const [pendingUser, setPendingUser] = useState<PublicUser | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  const handleQuickAccount = async () => {
    setError(null);
    setLoading(true);
    try {
      const randUser = `caller_${Math.floor(1000 + Math.random() * 9000)}`;
      const randPin = `${Math.floor(1000 + Math.random() * 9000)}`;
      const res = await api.register(randUser, randPin);
      setAuthToken(res.token);
      setUsername(randUser);
      setPin(randPin);
      setIssuedRecoveryCode(res.recoveryCode);
      setPendingUser(res.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'register') {
        const res = await api.register(username, pin);
        setAuthToken(res.token);
        setIssuedRecoveryCode(res.recoveryCode);
        setPendingUser(res.user);
      } else if (mode === 'login') {
        const res = await api.login(username, pin);
        setAuthToken(res.token);
        onAuthenticated(res.user);
        onClose();
      } else {
        const res = await api.recover(username, recoveryInput, pin);
        setAuthToken(res.token);
        setIssuedRecoveryCode(res.newRecoveryCode);
        setPendingUser(res.user);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleCopyRecovery = async () => {
    if (!issuedRecoveryCode) return;
    await navigator.clipboard?.writeText(issuedRecoveryCode).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleContinue = () => {
    if (pendingUser) {
      onAuthenticated(pendingUser);
    }
    setIssuedRecoveryCode(null);
    setPendingUser(null);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-slate-200 shadow-xl p-6">
        <div className="w-10 h-1 bg-slate-300 rounded-full mx-auto mb-4 sm:hidden" />

        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 id="auth-modal-title" className="text-lg font-bold text-slate-900">
              {issuedRecoveryCode ? 'Save your recovery code' : 'Minimal Account'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Username + PIN only. No email, no real name, no trackers.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account modal"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {issuedRecoveryCode ? (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-700 mb-2">
                <ShieldCheck className="w-4 h-4" />
                <span>Account active: @{pendingUser?.username}</span>
              </div>
              <p className="text-xs text-slate-600 mb-3">
                Write down this one-time recovery code. Since we never collect your email, it is the only way to reset your PIN.
              </p>
              <div className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2.5">
                <code className="font-mono text-sm font-semibold text-slate-900 tracking-wide">
                  {issuedRecoveryCode}
                </code>
                <button
                  type="button"
                  onClick={handleCopyRecovery}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={handleContinue}
              className="w-full min-h-[48px] rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-semibold text-sm transition-colors"
            >
              Continue to Call4Me
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl mb-5">
              {(['register', 'login', 'recover'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => {
                    setMode(tab);
                    setError(null);
                  }}
                  className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    mode === tab
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab === 'register' ? 'Create' : tab === 'login' ? 'Sign In' : 'Reset PIN'}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Username
                </label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. alex_99"
                  autoComplete="username"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                />
              </div>

              {mode === 'recover' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Recovery Code
                  </label>
                  <input
                    type="text"
                    required
                    value={recoveryInput}
                    onChange={(e) => setRecoveryInput(e.target.value)}
                    placeholder="C4M-XXXX-XXXX-XXXX"
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  {mode === 'recover' ? 'New 4–8 Digit PIN' : '4–8 Digit PIN'}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]{4,8}"
                  required
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="••••"
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                />
              </div>

              {error && (
                <p className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white font-semibold text-sm transition-colors flex items-center justify-center gap-2"
              >
                <KeyRound className="w-4 h-4" />
                <span>
                  {loading
                    ? 'Working...'
                    : mode === 'register'
                      ? 'Create Account'
                      : mode === 'login'
                        ? 'Sign In'
                        : 'Reset PIN'}
                </span>
              </button>
            </form>

            {mode === 'register' && (
              <div className="mt-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleQuickAccount}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
                >
                  Quick Demo Account (Auto Username + PIN)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
