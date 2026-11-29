import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, get, post, setCsrfToken, type Me, type User } from './api';
import { applyTheme } from './theme';

type AuthState = {
  me: Me | null;
  loading: boolean;
  needsSetup: boolean;
  refresh: () => Promise<void>;
  setMe: (me: Me | null) => void;
  updateUser: (u: User) => void;
  logout: () => Promise<void>;
};

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);

  const setMe = useCallback((m: Me | null) => {
    setMeState(m);
    setCsrfToken(m?.csrfToken ?? '');
    if (m) applyTheme(m.user.theme);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setMe(await get<Me>('/api/auth/me'));
      setNeedsSetup(false);
    } catch (err) {
      setMe(null);
      if (err instanceof ApiError && err.status === 401) {
        const s = await get<{ needsSetup: boolean }>('/api/setup/status').catch(() => ({ needsSetup: false }));
        setNeedsSetup(s.needsSetup);
      }
    } finally {
      setLoading(false);
    }
  }, [setMe]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    await post('/api/auth/logout').catch(() => {});
    setMe(null);
  }, [setMe]);

  const updateUser = useCallback(
    (u: User) => setMeState((m) => (m ? { ...m, user: u } : m)),
    [],
  );

  return <Ctx.Provider value={{ me, loading, needsSetup, refresh, setMe, updateUser, logout }}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}
