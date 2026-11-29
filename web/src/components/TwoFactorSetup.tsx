import { Check, Copy, Download } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, post } from '../api';
import { Alert, Button, Field } from './ui';

type Step = { kind: 'password' } | { kind: 'scan'; secret: string; qr: string } | { kind: 'codes'; codes: string[] };

/** Password → scan QR → confirm code → show recovery codes. */
export function TwoFactorSetup({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  if (step.kind === 'password') {
    return (
      <form
        className="flex flex-col gap-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void run(async () => {
            const r = await post<{ secret: string; qrDataUrl: string }>('/api/auth/2fa/setup', { password });
            setStep({ kind: 'scan', secret: r.secret, qr: r.qrDataUrl });
          });
        }}
      >
        <p className="text-sm text-muted">Confirm your password to start. You'll need an authenticator app such as Aegis, 2FAS, Google Authenticator or 1Password.</p>
        <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        {error && <Alert>{error}</Alert>}
        <Button type="submit" loading={busy}>Continue</Button>
      </form>
    );
  }

  if (step.kind === 'scan') {
    return (
      <form
        className="flex flex-col gap-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void run(async () => {
            const r = await post<{ recoveryCodes: string[] }>('/api/auth/2fa/enable', { code });
            setStep({ kind: 'codes', codes: r.recoveryCodes });
          });
        }}
      >
        <p className="text-sm text-muted">Scan this code with your authenticator app, then enter the 6-digit code it shows.</p>
        <div className="flex justify-center">
          <img src={step.qr} alt="QR code for your authenticator app" className="size-48 rounded-xl border border-border bg-white p-2" />
        </div>
        <details className="text-sm text-muted">
          <summary className="cursor-pointer">Can't scan? Enter this key instead</summary>
          <code className="mt-2 block break-all rounded-lg bg-surface-2 p-2 font-mono text-xs text-text">{step.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
        </details>
        <Field label="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={8} required autoFocus />
        {error && <Alert>{error}</Alert>}
        <Button type="submit" loading={busy}>Turn on two-factor</Button>
      </form>
    );
  }

  return <RecoveryCodes codes={step.codes} onDone={onDone} />;
}

export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');
  return (
    <div className="flex flex-col gap-4">
      <Alert tone="success">Two-factor authentication is on.</Alert>
      <p className="text-sm text-muted">
        Save these recovery codes somewhere safe. Each one works once if you lose your device. They won't be shown again.
      </p>
      <ul className="grid grid-cols-2 gap-2 rounded-xl bg-surface-2 p-3 font-mono text-sm">
        {codes.map((c) => (
          <li key={c} className="text-center">{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="secondary"
          className="flex-1"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => setCopied(true));
          }}
        >
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <a
          className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-border bg-surface px-4 text-[15px] font-medium hover:bg-surface-2"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(`Story Writer recovery codes\n\n${text}\n`)}`}
          download="story-writer-recovery-codes.txt"
        >
          <Download className="size-4" /> Download
        </a>
      </div>
      <Button type="button" onClick={onDone}>I've saved them</Button>
    </div>
  );
}
