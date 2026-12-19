import {AlertCircle, Box, Eye, EyeOff, Lock, ShieldCheck, User} from 'lucide-react';
import {useState, type FormEvent} from 'react';
import {apiRequest, ApiError} from '../lib/api';
import type {AuthUser} from '../types';

interface AuthScreenProps {
  needsSetup: boolean;
  demoMode: boolean;
  dockerConnected: boolean;
  dockerError: string | null;
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthScreen({needsSetup, demoMode, dockerConnected, dockerError, onAuthenticated}: AuthScreenProps) {
  const [username, setUsername] = useState(needsSetup ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (needsSetup && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = needsSetup ? '/api/auth/setup' : '/api/auth/login';
      const data = await apiRequest<{user: AuthUser}>(endpoint, {
        method: 'POST',
        body: JSON.stringify({username: username.trim(), password}),
      });
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#181b22] px-4 py-10">
      <div className="w-full max-w-md">
        {/* Brand header */}
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[#2c313c] bg-[#262b36] text-[#22c55e]">
            <Box size={24} strokeWidth={2} />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">McServerDashboard</h1>
          <p className="mt-1.5 text-sm text-slate-400">
            {needsSetup
              ? 'Claim your administrator account to initialize the panel.'
              : 'Sign in to manage your Docker Minecraft servers.'}
          </p>
        </div>

        {/* Docker / Demo Banner */}
        {!dockerConnected && !demoMode && (
          <div className="mb-5 flex items-start gap-3 rounded-2xl border border-[#ef4444]/35 bg-[#ef4444]/10 p-4 text-sm text-red-200">
            <AlertCircle size={18} className="mt-0.5 shrink-0 text-[#ef4444]" />
            <div>
              <p className="font-medium text-white">Docker daemon unreachable</p>
              <p className="mt-0.5 text-xs text-red-200/80">
                {dockerError || 'Mount /var/run/docker.sock in Docker Compose, or set DEMO_MODE=true for preview mode.'}
              </p>
            </div>
          </div>
        )}

        {demoMode && (
          <div className="mb-5 flex items-center gap-2.5 rounded-2xl border border-[#eab308]/35 bg-[#eab308]/10 px-4 py-3 text-xs text-amber-200">
            <ShieldCheck size={16} className="shrink-0 text-[#eab308]" />
            <span>
              <strong className="font-semibold text-white">DEMO_MODE=true</strong> is active — containers are simulated locally.
            </span>
          </div>
        )}

        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-[#2c313c] bg-[#1e2129] p-7 shadow-xl"
        >
          <div className="space-y-4">
            <div>
              <label htmlFor="auth-username" className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400">
                Username
              </label>
              <div className="relative">
                <User size={16} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  id="auth-username"
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] py-2.5 pr-3.5 pl-10 text-sm text-white placeholder-slate-500 transition-colors focus:border-[#3b82f6] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="auth-password" className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400">
                Password
              </label>
              <div className="relative">
                <Lock size={16} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={needsSetup ? 'new-password' : 'current-password'}
                  required
                  minLength={needsSetup ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={needsSetup ? 'Minimum 8 characters' : 'Enter your password'}
                  className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] py-2.5 pr-10 pl-10 text-sm text-white placeholder-slate-500 transition-colors focus:border-[#3b82f6] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute top-1/2 right-3 -translate-y-1/2 text-slate-500 transition-colors hover:text-slate-200"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {needsSetup && (
              <div>
                <label htmlFor="auth-confirm" className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400">
                  Confirm Password
                </label>
                <div className="relative">
                  <Lock size={16} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-500" />
                  <input
                    id="auth-confirm"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat password"
                    className="w-full rounded-xl border border-[#2c313c] bg-[#14171e] py-2.5 pr-3.5 pl-10 text-sm text-white placeholder-slate-500 transition-colors focus:border-[#3b82f6] focus:outline-none"
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-[#ef4444]/30 bg-[#ef4444]/10 px-3.5 py-2.5 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 w-full rounded-xl bg-[#22c55e] py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#16a34a] disabled:opacity-50"
            >
              {submitting
                ? needsSetup
                  ? 'Creating Admin Account...'
                  : 'Signing In...'
                : needsSetup
                  ? 'Create Admin & Continue'
                  : 'Sign In'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
