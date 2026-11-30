import { BookPlus, Upload, Users } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError, get, post, upload } from '../api';
import { useAuth } from '../auth';
import { TextArea } from '../components/menu';
import { PageHeader } from '../components/Shell';
import { Alert, Badge, Button, Field, Modal, Spinner } from '../components/ui';
import { fmt, timeAgo, type BookSummary } from '../lib/types';

export function LibraryPage() {
  const { me } = useAuth();
  const navigate = useNavigate();
  const [books, setBooks] = useState<BookSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => void get<{ books: BookSummary[] }>('/api/books').then((r) => setBooks(r.books)).catch(() => setBooks([])), []);
  const first = me?.user.displayName.split(' ')[0];

  const onImport = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    setError('');
    try {
      const r = await upload<{ book: { id: string } }>('/api/books/import', file, 'application/zip');
      navigate(`/books/${r.book.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import failed.');
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <>
      <PageHeader
        title="Library"
        description={`Welcome back${first ? `, ${first}` : ''}.`}
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" loading={importing} onClick={() => fileRef.current?.click()}>
              <Upload className="size-4" /> <span className="hidden sm:inline">Import backup</span><span className="sm:hidden">Import</span>
            </Button>
            <Button onClick={() => setCreating(true)}>
              <BookPlus className="size-4" /> New book
            </Button>
            <input ref={fileRef} type="file" accept=".zip,application/zip" hidden onChange={(e) => void onImport(e.target.files?.[0])} />
          </div>
        }
      />
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {!books ? (
        <div className="flex justify-center py-16 text-muted"><Spinner /></div>
      ) : books.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface px-6 py-14 text-center">
          <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <BookPlus className="size-7" />
          </div>
          <h2 className="font-serif text-2xl font-semibold">Start your first book</h2>
          <p className="mx-auto mt-2 max-w-md text-[15px] text-muted">Give it a working title. You can change everything later.</p>
          <Button className="mt-6" onClick={() => setCreating(true)}>New book</Button>
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {books.map((b) => (
            <li key={b.id}>
              <Link
                to={`/books/${b.id}`}
                className="group flex h-full flex-col rounded-2xl border border-border bg-surface p-5 shadow-card transition hover:-translate-y-0.5 hover:border-accent/40"
              >
                <div className="mb-4 h-1.5 w-12 rounded-full bg-accent/70 transition-all group-hover:w-20" />
                <h2 className="font-serif text-xl leading-snug font-semibold">{b.title}</h2>
                {b.subtitle && <p className="mt-1 text-sm text-muted italic">{b.subtitle}</p>}
                <div className="mt-auto flex flex-wrap items-center gap-2 pt-6 text-xs text-muted">
                  <span>{fmt(b.wordCount ?? 0)} words</span>
                  <span>·</span>
                  <span>{b.chapterCount} chapter{b.chapterCount === 1 ? '' : 's'}</span>
                  <span>·</span>
                  <span>{timeAgo(b.updatedAt)}</span>
                  {b.role !== 'owner' && (
                    <Badge tone="accent">
                      <Users className="mr-1 size-3" />
                      {b.ownerName} · {b.role}
                    </Badge>
                  )}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Modal open={creating} onClose={() => setCreating(false)} title="New book">
        <NewBook onCreated={(id) => navigate(`/books/${id}`)} />
      </Modal>
    </>
  );
}

function NewBook({ onCreated }: { onCreated: (id: string) => void }) {
  const { me } = useAuth();
  const [f, setF] = useState({ title: '', subtitle: '', authorName: me?.user.displayName ?? '', description: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post<{ book: { id: string } }>('/api/books', f);
      onCreated(r.book.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the book.');
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required autoFocus />
      <Field label="Subtitle (optional)" value={f.subtitle} onChange={(e) => setF({ ...f, subtitle: e.target.value })} />
      <Field label="Author name" value={f.authorName} onChange={(e) => setF({ ...f, authorName: e.target.value })} />
      <TextArea label="What's it about? (optional)" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} rows={3} />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" loading={busy}>Create book</Button>
    </form>
  );
}
