import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { getHomeRouteForRole } from '../../types/auth';
import { ApiClientError } from '../../lib/api';

function AuthCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md bg-white border border-[#E5E7EB] rounded-lg p-7">
        <div className="mb-6">
          <div className="text-lg font-semibold text-[#315C75] tracking-tight">Talentra</div>
          <h1 className="text-xl font-semibold text-[#20252D] mt-3">{title}</h1>
          <p className="text-sm text-[#667085] mt-1">{subtitle}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await login(email, password);
      if (user.mustChangePassword) {
        navigate('/change-password', { replace: true });
      } else {
        navigate(getHomeRouteForRole(user.roleCode), { replace: true });
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to sign in. Check API connectivity.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCard title="Sign in" subtitle="Access your Talentra workspace">
      <form onSubmit={onSubmit} className="space-y-4">
        {error && (
          <div className="p-3 rounded-md bg-[#C24141]/10 border border-[#C24141]/25 text-xs text-[#C24141]">
            {error}
          </div>
        )}
        <div>
          <label className="block text-xs font-medium text-[#20252D] mb-1">Email address</label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
            placeholder="you@company.com"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[#20252D] mb-1">Password</label>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="w-full py-2 px-4 rounded-md bg-[#315C75] hover:bg-[#274B60] text-white text-sm font-medium transition-colors disabled:opacity-60"
        >
          {submitting ? 'Signing in...' : 'Sign in'}
        </button>
      </form>
      <div className="mt-5 pt-4 border-t border-[#E5E7EB] flex items-center justify-between text-xs text-[#667085]">
        <Link to="/forgot-password" className="hover:text-[#315C75]">Forgot password?</Link>
        <Link to="/register" className="font-medium text-[#315C75] hover:underline">Create candidate account</Link>
      </div>
      <div className="mt-3 flex items-center justify-center gap-4 text-[11px] text-[#98A2B3]">
        <Link to="/organisation/onboarding" className="hover:text-[#315C75]">Register Organisation</Link>
        <span>·</span>
        <Link to="/consultancy/onboarding" className="hover:text-[#315C75]">Register Consultancy</Link>
      </div>
    </AuthCard>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await register(email, password, displayName);
      navigate('/login', { replace: true });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCard title="Create account" subtitle="Public registration creates a Candidate account">
      <form onSubmit={onSubmit} className="space-y-4">
        {error && (
          <div className="p-3 rounded-md bg-[#C24141]/10 border border-[#C24141]/25 text-xs text-[#C24141]">
            {error}
          </div>
        )}
        <div>
          <label className="block text-xs font-medium text-[#20252D] mb-1">Full name</label>
          <input
            type="text"
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[#20252D] mb-1">Email address</label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[#20252D] mb-1">Password (min 12 chars)</label>
          <input
            type="password"
            required
            minLength={12}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="w-full py-2 px-4 rounded-md bg-[#315C75] hover:bg-[#274B60] text-white text-sm font-medium disabled:opacity-60"
        >
          {submitting ? 'Creating account...' : 'Create account'}
        </button>
      </form>
      <div className="mt-5 text-center text-xs text-[#667085]">
        Already have an account? <Link to="/login" className="font-medium text-[#315C75] hover:underline">Sign in</Link>
      </div>
    </AuthCard>
  );
}

export function ChangePasswordPage() {
  const { user, changePassword } = useAuth();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await changePassword(currentPassword, newPassword);
      if (user) navigate(getHomeRouteForRole(user.roleCode), { replace: true });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCard
      title="Change password required"
      subtitle="Update your temporary password before accessing your workspace."
    >
      <form onSubmit={onSubmit} className="space-y-4">
        {error && (
          <div className="p-3 rounded-md bg-[#C24141]/10 border border-[#C24141]/25 text-xs text-[#C24141]">
            {error}
          </div>
        )}
        <div>
          <label className="block text-xs font-medium text-[#20252D] mb-1">Current / temporary password</label>
          <input
            type="password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[#20252D] mb-1">New password (min 12 chars)</label>
          <input
            type="password"
            required
            minLength={12}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="w-full py-2 px-4 rounded-md bg-[#315C75] hover:bg-[#274B60] text-white text-sm font-medium disabled:opacity-60"
        >
          {submitting ? 'Updating...' : 'Update password & continue'}
        </button>
      </form>
    </AuthCard>
  );
}

export function ForgotPasswordPage() {
  return (
    <AuthCard
      title="Reset password"
      subtitle="Password reset emails will be wired once SMTP delivery is configured in Phase 3."
    >
      <div className="p-3 rounded-md bg-[#F1F3F5] border border-[#E5E7EB] text-xs text-[#667085]">
        Please contact your platform administrator if you need immediate access recovery.
      </div>
      <div className="mt-4 text-center text-xs">
        <Link to="/login" className="text-[#315C75] font-medium hover:underline">Back to sign in</Link>
      </div>
    </AuthCard>
  );
}

export function OnboardingNoticePage({ type }: { type: 'organisation' | 'consultancy' }) {
  const title = type === 'organisation' ? 'Organisation Onboarding' : 'Consultancy Onboarding';
  return (
    <AuthCard
      title={title}
      subtitle={`Create and verify your ${type} workspace on Talentra.`}
    >
      <div className="p-3.5 rounded-md bg-[#3B6FB6]/5 border border-[#3B6FB6]/20 text-xs text-[#20252D] space-y-1.5">
        <div className="font-medium">Approved Workflow (Phase 3 API):</div>
        <p className="text-[#667085]">
          1. Submit {type} legal details &amp; registration info.<br />
          2. Record created in <code>PENDING</code> verification state.<br />
          3. Super Admin approves via <code>fn_record_verification</code>.<br />
          4. Creator receives scoped membership permissions.
        </p>
      </div>
      <div className="mt-5 text-center text-xs">
        <Link to="/login" className="text-[#315C75] font-medium hover:underline">Back to sign in</Link>
      </div>
    </AuthCard>
  );
}
