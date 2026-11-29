import { BookMarked, Download, Feather, ListTree, Sparkles } from 'lucide-react';
import { useAuth } from '../auth';
import { PageHeader } from '../components/Shell';

const coming = [
  { icon: Feather, title: 'Write', text: 'Books, chapters and scenes in a rich Markdown editor, with book-wide find and replace.' },
  { icon: ListTree, title: 'Plan', text: 'Character sheets, worldbuilding, and outlines from Snowflake to Save the Cat.' },
  { icon: Download, title: 'Export and back up', text: 'Markdown export by book or chapter, plus full zip backups you can restore.' },
  { icon: Sparkles, title: 'AI help', text: 'Summaries, a knowledge tree of your book, and writing help from the models you choose.' },
];

export function LibraryPage() {
  const { me } = useAuth();
  const first = me?.user.displayName.split(' ')[0];
  return (
    <>
      <PageHeader title="Library" description={`Welcome${first ? `, ${first}` : ''}. Your books will live here.`} />
      <div className="rounded-2xl border border-dashed border-border bg-surface px-6 py-12 text-center">
        <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
          <BookMarked className="size-7" />
        </div>
        <h2 className="font-serif text-2xl font-semibold">No books yet</h2>
        <p className="mx-auto mt-2 max-w-md text-[15px] text-muted">
          This is the foundation release: accounts, security and the app itself. Creating books arrives in the next update.
        </p>
      </div>
      <h2 className="mt-10 mb-4 text-sm font-semibold tracking-wide text-muted uppercase">Coming next</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {coming.map(({ icon: Icon, title, text }) => (
          <div key={title} className="flex gap-4 rounded-2xl border border-border bg-surface p-5">
            <Icon className="mt-0.5 size-5 shrink-0 text-accent" />
            <div>
              <h3 className="font-medium">{title}</h3>
              <p className="mt-1 text-sm text-muted">{text}</p>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
