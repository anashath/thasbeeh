import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { createClient } from '@supabase/supabase-js';
import { setTokenProvider } from './api.js';

const url = import.meta.env?.VITE_SUPABASE_URL, key = import.meta.env?.VITE_SUPABASE_ANON_KEY;
export const supabase = url && key ? createClient(url, key) : null;

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children, client = supabase }) {
  const [session, setSession] = useState(undefined);       // undefined = still loading
  useEffect(() => {
    if (!client) { setSession(null); return undefined; }
    client.auth.getSession().then(({ data }) => setSession(data.session ?? null));
    const { data: sub } = client.auth.onAuthStateChange((_e, s) => setSession(s ?? null));
    return () => sub.subscription.unsubscribe();
  }, [client]);
  useEffect(() => {
    setTokenProvider(async () => (client ? (await client.auth.getSession()).data.session?.access_token ?? null : null));
  }, [client]);
  const value = useMemo(() => ({
    session, configured: !!client,
    signIn: async (email, password) => { const { error } = await client.auth.signInWithPassword({ email, password }); if (error) throw error; },
    signOut: () => client?.auth.signOut(),
  }), [session, client]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
