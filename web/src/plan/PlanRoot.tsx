import { BookUser, Flag, GanttChart, LayoutGrid, StickyNote, type LucideIcon } from 'lucide-react';
import { Navigate, NavLink, Route, Routes } from 'react-router';
import { cx } from '../components/ui';
import { useBook } from '../book/context';
import { CodexPage } from './Codex';
import { CorkboardPage } from './Corkboard';
import { MethodsPage } from './Methods';
import { NotesPage } from './Notes';
import { TimelinePage } from './Timeline';

const TABS: { to: string; label: string; icon: LucideIcon }[] = [
  { to: 'codex', label: 'Codex', icon: BookUser },
  { to: 'methods', label: 'Structure', icon: Flag },
  { to: 'timeline', label: 'Timeline', icon: GanttChart },
  { to: 'corkboard', label: 'Corkboard', icon: LayoutGrid },
  { to: 'notes', label: 'Notes', icon: StickyNote },
];

export function PlanRoot() {
  const { book } = useBook();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <nav aria-label="Planning" className="flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-surface px-2 [scrollbar-width:none]">
        {TABS.map((t) => (
          <NavLink
            key={t.to}
            to={`/books/${book.id}/plan/${t.to}`}
            className={({ isActive }) =>
              cx(
                '-mb-px inline-flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-medium',
                isActive ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-text',
              )
            }
          >
            <t.icon className="size-4" />
            {t.label}
          </NavLink>
        ))}
      </nav>
      <div className="min-h-0 flex-1">
        <Routes>
          <Route index element={<Navigate to={`/books/${book.id}/plan/codex`} replace />} />
          <Route path="codex" element={<CodexPage />} />
          <Route path="codex/:entityId" element={<CodexPage />} />
          <Route path="methods" element={<MethodsPage />} />
          <Route path="methods/:planId" element={<MethodsPage />} />
          <Route path="timeline" element={<TimelinePage />} />
          <Route path="corkboard" element={<CorkboardPage />} />
          <Route path="notes" element={<NotesPage />} />
          <Route path="notes/:noteId" element={<NotesPage />} />
          <Route path="*" element={<Navigate to={`/books/${book.id}/plan/codex`} replace />} />
        </Routes>
      </div>
    </div>
  );
}
