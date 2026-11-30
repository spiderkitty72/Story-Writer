import { Check, Copy, MoreHorizontal, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, del, get, patch, post } from '../api';
import { useAuth } from '../auth';
import { Avatar, PageHeader } from '../components/Shell';
import { Alert, Badge, Button, Card, Field, Modal, Segmented, Toggle } from '../components/ui';

type AdminUser = {
  id: string;
  username: string;
  email: string | null;
  displayName: string;
  role: 'admin' | 'user';
  totpEnabled: boolean;
  disabled: boolean;
  mustChangePassword: boolean;
  lockedUntil: string | null;
  createdAt: string;
  lastLoginAt: string | null;
};

export function AdminPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  // Bumped after every change so the activity log reloads too.
  const [version, setVersion] = useState(0);
  const load = useCallback(() => {
    setVersion((v) => v + 1);
    void get<{ users: AdminUser[] }>('/api/admin/users').then((r) => setUsers(r.users));
  }, []);
  useEffect(load, [load]);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<AdminUser | null>(null);

  return (
    <>
      <PageHeader
        title="Admin"
        description="Create accounts and manage who can use this server."
        actions={
          <Button onClick={() => setCreating(true)}>
            <UserPlus className="size-4" /> New user
          </Button>
        }
      />
      <div className="flex flex-col gap-6">
        <Card title="Users" description={`${users.length} account${users.length === 1 ? '' : 's'}`}>
          <ul className="-mx-2 divide-y divide-border">
            {users.map((u) => (
              <li key={u.id}>
                <button onClick={() => setSelected(u)} className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-left hover:bg-surface-2">
                  <Avatar name={u.displayName} />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-[15px] font-medium">
                      <span className="truncate">{u.displayName}</span>
                      {u.role === 'admin' && <Badge tone="accent">Admin</Badge>}
                      {u.disabled && <Badge tone="danger">Disabled</Badge>}
                      {u.lockedUntil && <Badge tone="danger">Locked</Badge>}
                      {u.mustChangePassword && !u.disabled && <Badge>Temporary password</Badge>}
                      {u.totpEnabled && <Badge tone="success">2FA</Badge>}
                    </p>
                    <p className="truncate text-sm text-muted">
                      @{u.username}
                      {u.email ? ` · ${u.email}` : ''} · {u.lastLoginAt ? `last seen ${new Date(u.lastLoginAt).toLocaleDateString()}` : 'never signed in'}
                    </p>
                  </div>
                  <MoreHorizontal className="size-5 text-muted" />
                </button>
              </li>
            ))}
          </ul>
        </Card>
        <ServerSettings />
        <AiHostsCard />
        <AuditLog key={version} />
      </div>
      <Modal open={creating} onClose={() => setCreating(false)} title="New user">
        <CreateUser onCreated={load} onClose={() => setCreating(false)} />
      </Modal>
      <Modal open={!!selected} onClose={() => setSelected(null)} title={selected?.displayName ?? ''}>
        {selected && (
          <UserActions
            user={selected}
            onChanged={(u) => {
              load();
              if (u) setSelected(u);
              else setSelected(null);
            }}
          />
        )}
      </Modal>
    </>
  );
}

function TempPassword({ password, who }: { password: string; who: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <Alert tone="success">Give {who} this temporary password. They'll choose their own when they first sign in. It won't be shown again.</Alert>
      <div className="flex items-center gap-2 rounded-xl bg-surface-2 p-3">
        <code className="flex-1 font-mono text-[15px] break-all">{password}</code>
        <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard?.writeText(password).then(() => setCopied(true))}>
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        </Button>
      </div>
    </div>
  );
}

function CreateUser({ onCreated, onClose }: { onCreated: () => void; onClose: () => void }) {
  const [form, setForm] = useState({ username: '', displayName: '', email: '' });
  const [role, setRole] = useState<'user' | 'admin'>('user');
  const [result, setResult] = useState<{ password: string; name: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await post<{ temporaryPassword: string; user: AdminUser }>('/api/admin/users', { ...form, role });
      setResult({ password: r.temporaryPassword, name: r.user.displayName });
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create user.');
    } finally {
      setBusy(false);
    }
  }

  if (result)
    return (
      <div className="flex flex-col gap-4">
        <TempPassword password={result.password} who={result.name} />
        <Button onClick={onClose}>Done</Button>
      </div>
    );
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Username" value={form.username} onChange={set('username')} autoCapitalize="none" autoComplete="off" required />
      <Field label="Display name" value={form.displayName} onChange={set('displayName')} required />
      <Field label="Email (optional)" type="email" value={form.email} onChange={set('email')} autoComplete="off" />
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Role</span>
        <Segmented label="Role" value={role} onChange={setRole} options={[{ value: 'user', label: 'Writer' }, { value: 'admin', label: 'Admin' }]} />
      </div>
      <p className="text-sm text-muted">A temporary password is generated for you to pass on.</p>
      {error && <Alert>{error}</Alert>}
      <Button type="submit" loading={busy}>Create user</Button>
    </form>
  );
}

function UserActions({ user, onChanged }: { user: AdminUser; onChanged: (u: AdminUser | null) => void }) {
  const { me } = useAuth();
  const self = me?.user.id === user.id;
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [temp, setTemp] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState('');

  async function act(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError('');
    setInfo('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed.');
    } finally {
      setBusy('');
    }
  }
  const update = (body: object) =>
    act('update', async () => {
      const r = await patch<{ user: AdminUser }>(`/api/admin/users/${user.id}`, body);
      onChanged(r.user);
    });

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        @{user.username}
        {user.email ? ` · ${user.email}` : ''} · joined {new Date(user.createdAt).toLocaleDateString()}
      </p>
      {temp && <TempPassword password={temp} who={user.displayName} />}
      {info && <Alert tone="success">{info}</Alert>}
      {error && <Alert>{error}</Alert>}
      <div className="flex items-center justify-between gap-4">
        <span className="text-sm font-medium">Admin</span>
        <Toggle label="Admin" checked={user.role === 'admin'} disabled={self || !!busy} onChange={(v) => void update({ role: v ? 'admin' : 'user' })} />
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-sm font-medium">Account enabled</span>
        <Toggle label="Account enabled" checked={!user.disabled} disabled={self || !!busy} onChange={(v) => void update({ disabled: !v })} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {user.lockedUntil && (
          <Button variant="secondary" loading={busy === 'update'} onClick={() => void update({ unlock: true })}>
            Unlock sign-in
          </Button>
        )}
        <Button
          variant="secondary"
          loading={busy === 'reset'}
          onClick={() =>
            void act('reset', async () => {
              const r = await post<{ temporaryPassword: string }>(`/api/admin/users/${user.id}/reset-password`);
              setTemp(r.temporaryPassword);
              onChanged({ ...user, mustChangePassword: true, lockedUntil: null });
            })
          }
        >
          Reset password
        </Button>
        {user.totpEnabled && (
          <Button
            variant="secondary"
            loading={busy === '2fa'}
            onClick={() =>
              void act('2fa', async () => {
                await post(`/api/admin/users/${user.id}/reset-2fa`);
                setInfo('Two-factor removed. They can set it up again after signing in.');
                onChanged({ ...user, totpEnabled: false });
              })
            }
          >
            Remove two-factor
          </Button>
        )}
        <Button
          variant="secondary"
          loading={busy === 'sessions'}
          onClick={() =>
            void act('sessions', async () => {
              await post(`/api/admin/users/${user.id}/revoke-sessions`);
              setInfo('Signed out on every device.');
            })
          }
        >
          Sign out everywhere
        </Button>
      </div>
      {!self && (
        <div className="border-t border-border pt-4">
          {confirmDelete ? (
            <div className="flex flex-col gap-3">
              <Alert>Delete {user.displayName}'s account? This can't be undone.</Alert>
              <div className="flex gap-2">
                <Button variant="secondary" className="flex-1" onClick={() => setConfirmDelete(false)}>Cancel</Button>
                <Button
                  variant="danger"
                  className="flex-1"
                  loading={busy === 'delete'}
                  onClick={() =>
                    void act('delete', async () => {
                      await del(`/api/admin/users/${user.id}`);
                      onChanged(null);
                    })
                  }
                >
                  Delete
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="danger" className="w-full" onClick={() => setConfirmDelete(true)}>Delete account</Button>
          )}
        </div>
      )}
    </div>
  );
}

function ServerSettings() {
  const { refresh } = useAuth();
  const [require2fa, setRequire2fa] = useState<boolean | null>(null);
  useEffect(() => void get<{ settings: { require2fa: boolean } }>('/api/admin/settings').then((r) => setRequire2fa(r.settings.require2fa)), []);
  return (
    <Card title="Security">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-[15px] font-medium">Require two-factor for everyone</p>
          <p className="text-sm text-muted">Users without it must set it up at their next sign-in.</p>
        </div>
        <Toggle
          label="Require two-factor"
          checked={!!require2fa}
          disabled={require2fa === null}
          onChange={(v) => {
            setRequire2fa(v);
            void patch('/api/admin/settings', { require2fa: v }).then(() => refresh());
          }}
        />
      </div>
    </Card>
  );
}

/** Which addresses AI providers may be reached at. Cloud providers are always allowed. */
function AiHostsCard() {
  const [hosts, setHosts] = useState<string | null>(null);
  const [envHosts, setEnvHosts] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  useEffect(
    () =>
      void get<{ settings: { aiAllowedHosts?: string[] }; envAiHosts?: string[] }>('/api/admin/settings').then((r) => {
        setHosts((r.settings.aiAllowedHosts ?? []).join('\n'));
        setEnvHosts(r.envAiHosts ?? []);
      }),
    [],
  );
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      const list = (hosts ?? '').split(/[\s,]+/).map((h) => h.trim()).filter(Boolean);
      await patch('/api/admin/settings', { aiAllowedHosts: list });
      setMsg({ tone: 'success', text: 'Saved.' });
    } catch (err) {
      setMsg({ tone: 'danger', text: err instanceof ApiError ? err.message : 'Could not save.' });
    }
  };
  return (
    <Card
      title="AI hosts"
      description="Addresses users may point Ollama or OpenAI-compatible providers at, one per line, like 192.168.5.20:11434 or *.example.com. OpenAI, Gemini and Anthropic always work. Anything else is blocked so the server can't be used to probe your network."
    >
      <form onSubmit={save} className="flex flex-col gap-3">
        <textarea
          aria-label="Allowed AI hosts"
          rows={4}
          value={hosts ?? ''}
          disabled={hosts === null}
          onChange={(e) => setHosts(e.target.value)}
          placeholder={'192.168.5.20:11434\nopenrouter.ai'}
          className="rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm focus:border-accent focus:outline-none"
        />
        {envHosts.length > 0 && <p className="text-xs text-muted">Also allowed by AI_ALLOWED_HOSTS: {envHosts.join(', ')}</p>}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <div>
          <Button type="submit" size="sm" variant="secondary">Save hosts</Button>
        </div>
      </form>
    </Card>
  );
}

type Entry = { id: string; action: string; ip: string | null; createdAt: string; actor: string | null; target: string | null };

const LABELS: Record<string, string> = {
  'setup.admin_created': 'created the server',
  'auth.login': 'signed in',
  'auth.login_failed': 'failed sign-in',
  'auth.locked': 'account locked after failed sign-ins',
  'auth.logout': 'signed out',
  'auth.logout_all': 'signed out everywhere',
  'auth.password_changed': 'changed password',
  'auth.recovery_code_used': 'used a recovery code',
  'auth.2fa_enabled': 'turned on two-factor',
  'auth.2fa_disabled': 'turned off two-factor',
  'auth.recovery_codes_regenerated': 'made new recovery codes',
  'session.revoked': 'signed out a device',
  'admin.user_created': 'created user',
  'admin.user_updated': 'updated user',
  'admin.user_disabled': 'disabled user',
  'admin.user_enabled': 'enabled user',
  'admin.user_deleted': 'deleted a user',
  'admin.password_reset': 'reset password for',
  'admin.2fa_reset': 'removed two-factor for',
  'admin.sessions_revoked': 'signed out',
  'admin.settings_updated': 'changed server settings',
};

function AuditLog() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const load = (before?: string) =>
    void get<{ entries: Entry[]; next: string | null }>(`/api/admin/audit?limit=25${before ? `&before=${encodeURIComponent(before)}` : ''}`).then((r) => {
      setEntries((e) => (before ? [...e, ...r.entries] : r.entries));
      setNext(r.next);
    });
  useEffect(() => load(), []);
  return (
    <Card title="Activity" description="Sign-ins and admin actions on this server.">
      <ul className="divide-y divide-border">
        {entries.map((e) => (
          <li key={e.id} className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-baseline sm:gap-4">
            <span className="text-sm">
              <span className="font-medium">{e.actor ? `@${e.actor}` : e.target ? `@${e.target}` : 'Someone'}</span>{' '}
              {LABELS[e.action] ?? e.action}
              {e.actor && e.target && e.actor !== e.target ? <span className="font-medium"> @{e.target}</span> : null}
            </span>
            <span className="text-xs text-muted sm:ml-auto sm:shrink-0">
              {new Date(e.createdAt).toLocaleString()}
              {e.ip ? ` · ${e.ip}` : ''}
            </span>
          </li>
        ))}
      </ul>
      {next && (
        <Button variant="ghost" size="sm" className="mt-2" onClick={() => load(next)}>
          Show more
        </Button>
      )}
    </Card>
  );
}
