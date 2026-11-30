import { useRef, useState, type FormEvent } from 'react';
import { ApiError, post, type Me } from '../api';
import { useAuth } from '../auth';
import { AuthLayout } from '../components/AuthLayout';
import { Alert, Button, Field } from '../components/ui';

export function LoginPage() {
  const { setMe } = useAuth();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      setMe(await post<Me>('/api/auth/login', { login, password, ...(needCode ? { code } : {}) }));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'totp_required') {
        setNeedCode(true);
        setTimeout(() => codeRef.current?.focus(), 0);
      } else {
        setError(err instanceof ApiError ? err.message : 'Sign-in failed.');
        if (needCode) setCode('');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Story Writer" subtitle="Sign in to keep writing." footer="Accounts are created by your server's admin.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {!needCode ? (
          <>
            <Field label="Username or email" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" required autoFocus />
            <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </>
        ) : (
          <>
            <p className="text-sm text-muted">Enter the 6-digit code from your authenticator app, or one of your recovery codes.</p>
            <Field
              ref={codeRef}
              label="Authentication code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="text"
              autoComplete="one-time-code"
              required
            />
          </>
        )}
        {error && <Alert>{error}</Alert>}
        <Button type="submit" loading={busy} className="mt-1 w-full">
          {needCode ? 'Verify' : 'Sign in'}
        </Button>
        {needCode && (
          <Button type="button" variant="ghost" onClick={() => (setNeedCode(false), setCode(''), setError(''))}>
            Back
          </Button>
        )}
      </form>
    </AuthLayout>
  );
}
