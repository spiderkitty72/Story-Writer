import { useState, type FormEvent } from 'react';
import { ApiError, post, type Me } from '../api';
import { useAuth } from '../auth';
import { AuthLayout } from '../components/AuthLayout';
import { Alert, Button, Field } from '../components/ui';

export function SetupPage() {
  const { setMe } = useAuth();
  const [form, setForm] = useState({ token: '', username: '', displayName: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (form.password !== form.confirm) return setError('The passwords do not match.');
    setBusy(true);
    try {
      const { confirm: _c, ...body } = form;
      setMe(await post<Me>('/api/setup', body));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Setup failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Welcome to Story Writer"
      subtitle="Create the admin account. You'll add everyone else from the Admin page."
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field
          label="Setup token"
          value={form.token}
          onChange={set('token')}
          autoComplete="off"
          required
          hint="Printed in the server logs on first start (docker compose logs app)."
        />
        <Field label="Username" value={form.username} onChange={set('username')} autoComplete="username" required />
        <Field label="Display name" value={form.displayName} onChange={set('displayName')} autoComplete="name" required />
        <Field label="Email (optional)" type="email" value={form.email} onChange={set('email')} autoComplete="email" />
        <Field
          label="Password"
          type="password"
          value={form.password}
          onChange={set('password')}
          autoComplete="new-password"
          required
          minLength={12}
          hint="At least 12 characters. A short sentence works well."
        />
        <Field label="Confirm password" type="password" value={form.confirm} onChange={set('confirm')} autoComplete="new-password" required />
        {error && <Alert>{error}</Alert>}
        <Button type="submit" loading={busy} className="mt-1 w-full">
          Create admin account
        </Button>
      </form>
    </AuthLayout>
  );
}
