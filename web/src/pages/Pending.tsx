import { useState, type FormEvent } from 'react';
import { ApiError, post } from '../api';
import { useAuth } from '../auth';
import { AuthLayout } from '../components/AuthLayout';
import { TwoFactorSetup } from '../components/TwoFactorSetup';
import { Alert, Button, Field } from '../components/ui';

export function ChangePasswordForm({ onDone, temporary }: { onDone: () => void; temporary?: boolean }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (next !== confirm) return setError('The new passwords do not match.');
    setBusy(true);
    try {
      await post('/api/auth/password', { currentPassword: current, newPassword: next });
      setCurrent('');
      setNext('');
      setConfirm('');
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change password.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field
        label={temporary ? 'Temporary password' : 'Current password'}
        type="password"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
        autoComplete="current-password"
        required
      />
      <Field label="New password" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={12} required hint="At least 12 characters." />
      <Field label="Confirm new password" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" loading={busy}>Change password</Button>
    </form>
  );
}

export function PendingPage() {
  const { me, refresh, logout } = useAuth();
  const footer = (
    <button className="underline-offset-2 hover:underline" onClick={() => void logout()}>
      Sign out
    </button>
  );
  if (me?.pending === 'password') {
    return (
      <AuthLayout title="Choose a new password" subtitle={`Hi ${me.user.displayName}. Replace the temporary password your admin gave you.`} footer={footer}>
        <ChangePasswordForm temporary onDone={() => void refresh()} />
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Set up two-factor" subtitle="Your admin requires two-factor authentication on this server." footer={footer}>
      <TwoFactorSetup onDone={() => void refresh()} />
    </AuthLayout>
  );
}
