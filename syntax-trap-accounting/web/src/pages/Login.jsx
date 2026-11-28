import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { ErrorBox, Field } from '../components/ui.jsx';

export default function Login() {
  const { session, signIn, configured } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [error, setError] = useState(null); const [busy, setBusy] = useState(false);
  if (session) return <Navigate to="/" replace />;
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await signIn(email, password); nav('/'); } catch (err) { setError(err); } finally { setBusy(false); }
  };
  return (
    <form className="login card" onSubmit={submit}>
      <h1>Syntax Trap Accounting</h1>
      <p className="muted">Sign in to your books.</p>
      {!configured && <ErrorBox error={{ message: 'VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set.' }} />}
      <Field label="Email"><input type="email" required autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} /></Field>
      <Field label="Password"><input type="password" required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
      <ErrorBox error={error && { message: error.message }} />
      <button className="primary" disabled={busy || !configured}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  );
}
