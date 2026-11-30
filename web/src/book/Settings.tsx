import { Archive, Download, LogOut, Trash2, UserPlus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, del, get, patch, post } from '../api';
import { useAuth } from '../auth';
import { Checkbox, Select, TextArea } from '../components/menu';
import { Avatar } from '../components/Shell';
import { Alert, Badge, Button, Card, Field, Segmented } from '../components/ui';
import type { BookSummary } from '../lib/types';
import { useBook } from './context';

export function BookSettingsPage() {
  const { book } = useBook();
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 md:py-10">
        <h1 className="font-serif text-3xl font-semibold tracking-tight">Book</h1>
        <DetailsCard />
        <ExportCard />
        <SharingCard />
        {book.role === 'owner' && <DangerCard />}
      </div>
    </div>
  );
}

function DetailsCard() {
  const { book, canEdit, setBook } = useBook();
  const [f, setF] = useState({ title: book.title, subtitle: book.subtitle ?? '', authorName: book.authorName ?? '', description: book.description ?? '' });
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await patch<{ book: BookSummary }>(`/api/books/${book.id}`, f);
      setBook(r.book);
      setMsg({ tone: 'success', text: 'Saved.' });
    } catch (err) {
      setMsg({ tone: 'danger', text: err instanceof ApiError ? err.message : 'Could not save.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Details" description="Used on the title page when you export.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required disabled={!canEdit} />
        <Field label="Subtitle" value={f.subtitle} onChange={(e) => setF({ ...f, subtitle: e.target.value })} disabled={!canEdit} />
        <Field label="Author name" value={f.authorName} onChange={(e) => setF({ ...f, authorName: e.target.value })} disabled={!canEdit} />
        <TextArea label="Description" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} rows={3} disabled={!canEdit} />
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {canEdit && (
          <div>
            <Button type="submit" loading={busy}>Save details</Button>
          </div>
        )}
      </form>
    </Card>
  );
}

function ExportCard() {
  const { book } = useBook();
  const [format, setFormat] = useState<'single' | 'chapters'>('single');
  const [o, setO] = useState({ titlePage: true, toc: false, sceneTitles: false, synopses: false });
  const q = new URLSearchParams({
    format,
    titlePage: o.titlePage ? '1' : '0',
    toc: o.toc ? '1' : '0',
    sceneTitles: o.sceneTitles ? '1' : '0',
    synopses: o.synopses ? '1' : '0',
  });
  const linkCls = 'inline-flex h-10 items-center justify-center gap-2 rounded-lg px-4 text-[15px] font-medium';
  return (
    <Card title="Export and back up">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Markdown export</span>
          <Segmented
            label="Export format"
            value={format}
            onChange={setFormat}
            options={[
              { value: 'single', label: 'One file' },
              { value: 'chapters', label: 'File per chapter' },
            ]}
          />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Checkbox label="Title page" checked={o.titlePage} onChange={(v) => setO({ ...o, titlePage: v })} />
          {format === 'single' && <Checkbox label="Table of contents" checked={o.toc} onChange={(v) => setO({ ...o, toc: v })} />}
          <Checkbox label="Scene titles as headings" checked={o.sceneTitles} onChange={(v) => setO({ ...o, sceneTitles: v })} />
          <Checkbox label="Include synopses" checked={o.synopses} onChange={(v) => setO({ ...o, synopses: v })} />
        </div>
        <div>
          <a href={`/api/books/${book.id}/export?${q}`} download className={`${linkCls} bg-accent text-accent-contrast hover:bg-accent-hover`}>
            <Download className="size-4" /> Download {format === 'single' ? '.md' : '.zip of .md files'}
          </a>
        </div>
        <div className="mt-2 border-t border-border pt-4">
          <p className="text-sm font-medium">Full backup</p>
          <p className="mt-1 text-sm text-muted">
            A .zip with every chapter and scene as Markdown plus all details as JSON. Restore it from the Library with “Import backup”.
          </p>
          <a href={`/api/books/${book.id}/backup`} download className={`${linkCls} mt-3 border border-border bg-surface hover:bg-surface-2`}>
            <Archive className="size-4" /> Download backup
          </a>
        </div>
      </div>
    </Card>
  );
}

type Member = { userId: string; username: string; displayName: string; role: 'owner' | 'editor' | 'viewer' };

function SharingCard() {
  const { book } = useBook();
  const { me } = useAuth();
  const navigate = useNavigate();
  const isOwner = book.role === 'owner';
  const [members, setMembers] = useState<Member[]>([]);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<'editor' | 'viewer'>('editor');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => void get<{ members: Member[] }>(`/api/books/${book.id}/members`).then((r) => setMembers(r.members));
  useEffect(load, [book.id]);
  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed.');
    }
  };
  return (
    <Card title="Sharing" description="Editors can write and change the book. Viewers can read and export it.">
      <ul className="-mx-1 mb-4 divide-y divide-border">
        {members.map((m) => (
          <li key={m.userId} className="flex flex-wrap items-center gap-3 px-1 py-2.5">
            <Avatar name={m.displayName} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-medium">
                {m.displayName} {m.userId === me?.user.id && <span className="text-muted">(you)</span>}
              </p>
              <p className="text-xs text-muted">@{m.username}</p>
            </div>
            {m.role === 'owner' ? (
              <Badge tone="accent">Owner</Badge>
            ) : isOwner ? (
              <div className="flex items-center gap-2">
                <select
                  aria-label={`Role for ${m.displayName}`}
                  value={m.role}
                  onChange={(e) => void act(() => patch(`/api/books/${book.id}/members/${m.userId}`, { role: e.target.value }))}
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-sm"
                >
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                </select>
                <Button size="sm" variant="ghost" onClick={() => void act(() => del(`/api/books/${book.id}/members/${m.userId}`))}>
                  Remove
                </Button>
              </div>
            ) : (
              <Badge>{m.role === 'editor' ? 'Editor' : 'Viewer'}</Badge>
            )}
          </li>
        ))}
      </ul>
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      {isOwner ? (
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            await act(() => post(`/api/books/${book.id}/members`, { username, role }));
            setUsername('');
            setBusy(false);
          }}
        >
          <Field label="Add by username" value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" className="flex-1" required />
          <Select label="Role" value={role} onChange={(e) => setRole(e.target.value as 'editor' | 'viewer')} options={[{ value: 'editor', label: 'Editor' }, { value: 'viewer', label: 'Viewer' }]} />
          <Button type="submit" loading={busy}>
            <UserPlus className="size-4" /> Share
          </Button>
        </form>
      ) : (
        <Button
          variant="secondary"
          onClick={() =>
            window.confirm('Leave this book? The owner can add you again.') &&
            void act(async () => {
              await del(`/api/books/${book.id}/members/${me!.user.id}`);
              navigate('/');
            })
          }
        >
          <LogOut className="size-4" /> Leave this book
        </Button>
      )}
    </Card>
  );
}

function DangerCard() {
  const { book } = useBook();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  return (
    <Card title="Delete book" description="Deletes every chapter, scene and saved version. Download a backup first if you might want it back.">
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await del(`/api/books/${book.id}`, { confirmTitle: confirm });
            navigate('/');
          } catch (err) {
            setError(err instanceof ApiError ? err.message : 'Failed.');
          }
        }}
      >
        <Field label={`Type “${book.title}” to confirm`} value={confirm} onChange={(e) => setConfirm(e.target.value)} className="flex-1" />
        <Button type="submit" variant="danger" disabled={confirm.trim() !== book.title.trim()}>
          <Trash2 className="size-4" /> Delete
        </Button>
      </form>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
    </Card>
  );
}
