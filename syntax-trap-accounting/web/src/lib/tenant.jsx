import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { useAuth } from './auth.jsx';

const RANK = { viewer: 1, clerk: 2, accountant: 3, owner: 4 };
const KEY = 'st.tenant';
const Ctx = createContext(null);
export const useTenant = () => useContext(Ctx);

export function TenantProvider({ children }) {
  const { session } = useAuth();
  const [me, setMe] = useState(null);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(() => { try { return localStorage.getItem(KEY); } catch { return null; } });

  const reload = useCallback(async () => {
    try { setError(null); setMe(await api('/me')); } catch (e) { setError(e); }
  }, []);
  useEffect(() => { if (session) reload(); else setMe(null); }, [session, reload]);

  const tenant = useMemo(() => me?.tenants.find(t => t.id === selected) ?? me?.tenants[0] ?? null, [me, selected]);
  const select = (id) => { setSelected(id); try { localStorage.setItem(KEY, id); } catch { /* private mode */ } };
  const can = (min) => !!tenant && (RANK[tenant.role] ?? 0) >= RANK[min];

  return <Ctx.Provider value={{ me, tenant, tenants: me?.tenants ?? [], firms: me?.firms ?? [], error, loading: !!session && !me && !error, select, reload, can, canLock: !!tenant?.can_lock }}>
    {children}
  </Ctx.Provider>;
}
