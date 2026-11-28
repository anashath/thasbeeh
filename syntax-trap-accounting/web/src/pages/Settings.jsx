import { useEffect, useState } from 'react';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useAction, useLoad } from '../lib/hooks.js';
import { ErrorBox, Field, Loading, Page, Table, roleLabel } from '../components/ui.jsx';

export default function Settings() {
  const { tenant, can, reload } = useTenant(); const tid = tenant.id; const owner = can('owner');
  const [f, setF] = useState(null); const act = useAction(); const [saved, setSaved] = useState(false);
  useEffect(() => { setF({ name: tenant.name, tin: tenant.tin ?? '', gst_registered: tenant.gst_registered, gst_ggst: tenant.gst_ggst, gst_tgst: tenant.gst_tgst, filing_frequency: tenant.filing_frequency }); }, [tenant]);
  const users = useLoad(() => api(`${T(tid)}/users`), [tid]);
  const [nu, setNu] = useState({ user_id: '', role: 'clerk' });
  if (!f) return <Loading />;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = (e) => { e.preventDefault(); setSaved(false); act.run(async () => { await api(`${T(tid)}`, { method: 'PATCH', body: { ...f, tin: f.tin || null, gst_ggst: f.gst_registered && f.gst_ggst, gst_tgst: f.gst_registered && f.gst_tgst } }); await reload(); setSaved(true); }); };
  const setRole = (u, role) => act.run(async () => { await api(`${T(tid)}/users/${u}`, { method: 'PUT', body: { role } }); users.reload(); });
  const remove = (u) => window.confirm('Remove this user?') && act.run(async () => { await api(`${T(tid)}/users/${u}`, { method: 'DELETE' }); users.reload(); });
  return (
    <Page title="Settings" narrow>
      <form className="card" onSubmit={save}>
        <Field label="Company name"><input required disabled={!owner} value={f.name} onChange={set('name')} /></Field>
        <Field label="TIN"><input disabled={!owner} value={f.tin} onChange={set('tin')} /></Field>
        <label><input type="checkbox" disabled={!owner} checked={f.gst_registered} onChange={set('gst_registered')} /> GST registered</label>
        {f.gst_registered && <div className="grid" style={{ margin: '.5rem 0' }}><label><input type="checkbox" disabled={!owner} checked={f.gst_ggst} onChange={set('gst_ggst')} /> GGST</label><label><input type="checkbox" disabled={!owner} checked={f.gst_tgst} onChange={set('gst_tgst')} /> TGST</label></div>}
        <Field label="Return frequency"><select disabled={!owner} value={f.filing_frequency} onChange={set('filing_frequency')}><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option></select></Field>
        <ErrorBox error={act.error} />{saved && <p className="ok">Saved.</p>}
        {owner ? <button className="primary" disabled={act.busy}>Save</button> : <p className="muted">Only an owner can change company settings.</p>}
      </form>
      <h2>People with direct access</h2>
      <p className="muted">Firm staff get access through the firm panel instead. Add someone by their user id (Supabase Auth).</p>
      {users.loading ? <Loading /> : <Table rows={users.data.map(u => ({ ...u, id: u.user_id }))} cols={[
        { key: 'user_id', label: 'User id', render: u => <code>{u.user_id}</code> },
        { key: 'role', label: 'Role', render: u => owner ? <select value={u.role} onChange={e => setRole(u.user_id, e.target.value)}>{Object.entries(roleLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select> : roleLabel[u.role] },
        ...(owner ? [{ key: 'x', label: '', render: u => <button className="link" onClick={() => remove(u.user_id)}>remove</button> }] : [])]} />}
      {owner && <form className="filters" style={{ marginTop: '1rem' }} onSubmit={e => { e.preventDefault(); act.run(async () => { await api(`${T(tid)}/users/${nu.user_id.trim()}`, { method: 'PUT', body: { role: nu.role } }); setNu({ ...nu, user_id: '' }); users.reload(); }); }}>
        <Field label="User id"><input required value={nu.user_id} onChange={e => setNu({ ...nu, user_id: e.target.value })} placeholder="uuid" /></Field>
        <Field label="Role"><select value={nu.role} onChange={e => setNu({ ...nu, role: e.target.value })}>{Object.entries(roleLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <button className="primary" disabled={act.busy}>Add / change</button></form>}
    </Page>
  );
}
