import { BookOpen, LogOut, Settings, Shield } from 'lucide-react';
import { NavLink, Outlet } from 'react-router';
import { useAuth } from '../auth';
import { cx, Logo } from './ui';

export function Shell() {
  const { me, logout } = useAuth();
  const isAdmin = me?.user.role === 'admin';
  const items = [
    { to: '/', label: 'Library', icon: BookOpen, end: true },
    { to: '/settings', label: 'Settings', icon: Settings },
    ...(isAdmin ? [{ to: '/admin', label: 'Admin', icon: Shield }] : []),
  ];

  return (
    <div className="flex min-h-dvh">
      {/* Sidebar: tablets and desktops */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-border bg-surface px-3 py-4 md:flex">
        <div className="mb-6 flex items-center gap-2.5 px-2">
          <Logo className="size-8" />
          <span className="font-serif text-lg font-semibold tracking-tight">Story Writer</span>
        </div>
        <nav className="flex flex-col gap-1" aria-label="Main">
          {items.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cx(
                  'flex h-10 items-center gap-3 rounded-lg px-3 text-[15px] font-medium transition-colors',
                  isActive ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-text',
                )
              }
            >
              <Icon className="size-[18px]" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto border-t border-border pt-3">
          <div className="flex items-center gap-3 px-2 py-1">
            <Avatar name={me?.user.displayName ?? ''} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{me?.user.displayName}</p>
              <p className="truncate text-xs text-muted">@{me?.user.username}</p>
            </div>
            <button onClick={() => void logout()} className="rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-text" aria-label="Sign out" title="Sign out">
              <LogOut className="size-[18px]" />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar: phones */}
        <header className="pt-safe sticky top-0 z-10 border-b border-border bg-bg/90 backdrop-blur md:hidden">
          <div className="flex h-14 items-center gap-2.5 px-4">
            <Logo className="size-7" />
            <span className="font-serif text-lg font-semibold tracking-tight">Story Writer</span>
            <button onClick={() => void logout()} className="ml-auto rounded-lg p-2 text-muted hover:bg-surface-2" aria-label="Sign out">
              <LogOut className="size-5" />
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 pt-6 pb-28 sm:px-6 md:px-10 md:pt-10 md:pb-12">
          <Outlet />
        </main>

        {/* Bottom tabs: phones */}
        <nav className="pb-safe fixed inset-x-0 bottom-0 z-10 border-t border-border bg-surface/95 backdrop-blur md:hidden" aria-label="Main">
          <div className="flex">
            {items.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  cx('flex h-16 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium', isActive ? 'text-accent' : 'text-muted')
                }
              >
                <Icon className="size-[22px]" />
                {label}
              </NavLink>
            ))}
          </div>
        </nav>
      </div>
    </div>
  );
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  return (
    <span className={cx('inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent', className)}>
      {initials || '?'}
    </span>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4 md:mb-8">
      <div>
        <h1 className="font-serif text-3xl font-semibold tracking-tight md:text-4xl">{title}</h1>
        {description && <p className="mt-2 text-[15px] text-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}
