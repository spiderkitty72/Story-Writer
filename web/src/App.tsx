import { Navigate, Route, Routes } from 'react-router';
import { useAuth } from './auth';
import { BookRoot } from './book/BookRoot';
import { Shell } from './components/Shell';
import { Spinner } from './components/ui';
import { AdminPage } from './pages/Admin';
import { LibraryPage } from './pages/Library';
import { LoginPage } from './pages/Login';
import { PendingPage } from './pages/Pending';
import { SettingsPage } from './pages/Settings';
import { SetupPage } from './pages/Setup';

export function App() {
  const { me, loading, needsSetup } = useAuth();
  if (loading)
    return (
      <div className="flex min-h-dvh items-center justify-center text-muted">
        <Spinner />
      </div>
    );
  if (!me) return needsSetup ? <SetupPage /> : <LoginPage />;
  if (me.pending) return <PendingPage />;
  return (
    <Routes>
      <Route path="books/:bookId/*" element={<BookRoot />} />
      <Route element={<Shell />}>
        <Route index element={<LibraryPage />} />
        <Route path="settings" element={<SettingsPage />} />
        {me.user.role === 'admin' && <Route path="admin" element={<AdminPage />} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
