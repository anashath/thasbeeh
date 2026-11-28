import { useCallback, useEffect, useRef, useState } from 'react';

/** Load data; re-runs when deps change. Stale responses are ignored. */
export function useLoad(fn, deps) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const run = useCallback(async () => {
    const id = ++seq.current;
    setState(s => ({ ...s, loading: true }));
    try { const data = await fn(); if (id === seq.current) setState({ data, error: null, loading: false }); }
    catch (error) { if (id === seq.current) setState({ data: null, error, loading: false }); }
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { run(); }, [run]);
  return { ...state, reload: run };
}

/** Wrap an action: tracks busy + error so buttons can't be double-clicked. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = useCallback(async (fn) => {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { setError(e); return undefined; } finally { setBusy(false); }
  }, []);
  return { busy, error, run, clear: () => setError(null) };
}

export const today = () => new Date().toISOString().slice(0, 10);
export const monthStart = () => today().slice(0, 8) + '01';

/** Create-then-post flows: if posting is refused the draft already exists, so go to it and show why. */
export const carry = (e) => ({ postError: { message: e.message, status: e.status, issues: e.issues } });
