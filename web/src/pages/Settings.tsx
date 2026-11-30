import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, del, get, patch, post, type Theme, type User } from '../api';
import { useAuth } from '../auth';
import { PageHeader } from '../components/Shell';
import { RecoveryCodes, TwoFactorSetup } from '../components/TwoFactorSetup';
import { Alert, Badge, Button, Card, Field, Modal, Segmented } from '../components/ui';
import { applyTheme } from '../theme';
import { ChangePasswordForm } from './Pending';
import { AiSettingsCards } from './AiSettings';

export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" />
      <div className="flex flex-col gap-6">
        <ProfileCard />
        <AppearanceCard />
        <AiSettingsCards />
        <PasswordCard />
        <TwoFactorCard />
        <SessionsCard />
      </div>
    </>
  );
}

function ProfileCard() {
  const { me, updateUser } = useAuth();
  const [name, setName] = useState(me!.user.displayName);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await patch<{ user: User }>('/api/auth/preferences', { displayName: name });
      updateUser(r.user);
      setMsg({ tone: 'success', text: 'Saved.' });
    } catch (err) {
      setMsg({ tone: 'danger', text: err instanceof ApiError ? err.message : 'Could not save.' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Profile" description={`Signed in as @${me!.user.username}${me!.user.email ? ` · ${me!.user.email}` : ''}`}>
      <form onSubmit={save} className="flex flex-col gap-4 sm:flex-row sm:items-end">
        <Field label="Display name" value={name} onChange={(e) => setName(e.target.value)} className="flex-1" required />
        <Button type="submit" loading={busy} variant="secondary">Save</Button>
      </form>
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
    </Card>
  );
}

function AppearanceCard() {
  const { me, updateUser } = useAuth();
  const [theme, setTheme] = useState<Theme>(me!.user.theme);
  const choose = (t: Theme) => {
    setTheme(t);
    applyTheme(t);
    void patch<{ user: User }>('/api/auth/preferences', { theme: t }).then((r) => updateUser(r.user)).catch(() => {});
  };
  return (
    <Card title="Appearance" description="System follows your device's light or dark setting.">
      <Segmented
        label="Theme"
        value={theme}
        onChange={choose}
        options={[
          { value: 'system', label: 'System', icon: <Monitor className="size-4" /> },
          { value: 'light', label: 'Light', icon: <Sun className="size-4" /> },
          { value: 'dark', label: 'Dark', icon: <Moon className="size-4" /> },
        ]}
      />
    </Card>
  );
}

function PasswordCard() {
  const [done, setDone] = useState(false);
  return (
    <Card title="Password" description="Changing your password signs you out on every other device.">
      <div className="max-w-sm">
        <ChangePasswordForm onDone={() => setDone(true)} />
        {done && <div className="mt-3"><Alert tone="success">Password changed.</Alert></div>}
      </div>
    </Card>
  );
}

function TwoFactorCard() {
  const { me, refresh } = useAuth();
  const [status, setStatus] = useState<{ enabled: boolean; recoveryCodesLeft: number } | null>(null);
  const [mode, setMode] = useState<'setup' | 'disable' | 'codes' | null>(null);
  const load = () => void get<{ enabled: boolean; recoveryCodesLeft: number }>('/api/auth/2fa/status').then(setStatus).catch(() => {});
  useEffect(load, []);
  const close = () => {
    setMode(null);
    load();
    void refresh();
  };

  return (
    <Card
      title="Two-factor authentication"
      description="Ask for a code from your phone when you sign in."
      actions={status && (status.enabled ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>)}
    >
      {status?.enabled ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-sm text-muted">{status.recoveryCodesLeft} of 10 recovery codes left.</p>
          <Button variant="secondary" onClick={() => setMode('codes')}>New recovery codes</Button>
          {!me?.require2fa && <Button variant="danger" onClick={() => setMode('disable')}>Turn off</Button>}
        </div>
      ) : (
        <Button onClick={() => setMode('setup')}>Set up two-factor</Button>
      )}
      <Modal open={mode === 'setup'} onClose={close} title="Set up two-factor">
        <TwoFactorSetup onDone={close} />
      </Modal>
      <Modal open={mode === 'disable'} onClose={close} title="Turn off two-factor">
        <DisableTwoFactor onDone={close} />
      </Modal>
      <Modal open={mode === 'codes'} onClose={close} title="New recovery codes">
        <RegenerateCodes onDone={close} />
      </Modal>
    </Card>
  );
}

function DisableTwoFactor({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        post('/api/auth/2fa/disable', { password, code })
          .then(onDone)
          .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed.'))
          .finally(() => setBusy(false));
      }}
    >
      <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
      <Field label="Code or recovery code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" required />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" variant="danger" loading={busy}>Turn off two-factor</Button>
    </form>
  );
}

function RegenerateCodes({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        post<{ recoveryCodes: string[] }>('/api/auth/2fa/recovery-codes', { password })
          .then((r) => setCodes(r.recoveryCodes))
          .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed.'))
          .finally(() => setBusy(false));
      }}
    >
      <p className="text-sm text-muted">Your old recovery codes will stop working.</p>
      <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" loading={busy}>Generate new codes</Button>
    </form>
  );
}

type SessionRow = { id: string; current: boolean; createdAt: string; lastSeenAt: string; ip: string | null; userAgent: string | null };

function SessionsCard() {
  const { setMe } = useAuth();
  const [rows, setRows] = useState<SessionRow[]>([]);
  const load = () => void get<{ sessions: SessionRow[] }>('/api/auth/sessions').then((r) => setRows(r.sessions)).catch(() => {});
  useEffect(load, []);
  return (
    <Card
      title="Signed-in devices"
      description="Sign out anywhere you don't recognise."
      actions={
        <Button variant="secondary" size="sm" onClick={() => void post('/api/auth/logout-all').then(() => setMe(null))}>
          Sign out everywhere
        </Button>
      }
    >
      <ul className="divide-y divide-border">
        {rows.map((s) => (
          <li key={s.id} className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">
                {describeAgent(s.userAgent)} {s.current && <Badge tone="accent">This device</Badge>}
              </p>
              <p className="text-xs text-muted">
                {s.ip ?? 'Unknown IP'} · last active {new Date(s.lastSeenAt).toLocaleString()}
              </p>
            </div>
            {!s.current && (
              <Button variant="ghost" size="sm" onClick={() => void del(`/api/auth/sessions/${s.id}`).then(load)}>
                Sign out
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function describeAgent(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}
