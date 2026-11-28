import { useState } from 'react';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useLoad, useAction } from '../lib/hooks.js';
import { ErrorBox, Field, Loading, Page, Table } from '../components/ui.jsx';

const blank = { type: 'customer', name: '', tin: '', gst_registered: false, email: '', phone: '' };

export default function Contacts() {
  const { tenant, can } = useTenant();
  const [q, setQ] = useState(''); const [type, setType] = useState('');
  const [form, setForm] = useState(null);
  const { data, error, loading, reload } = useLoad(() => api(`${T(tenant.id)}/contacts`, { query: { q, type, active: 'all', limit: 200 } }), [tenant.id, q, type]);
  const act = useAction();
  const save = (e) => { e.preventDefault(); act.run(async () => {
    const body = { type: form.type, name: form.name, tin: form.tin || null, gst_registered: form.gst_registered, email: form.email || null, phone: form.phone || null };
    if (form.id) await api(`${T(tenant.id)}/contacts/${form.id}`, { method: 'PATCH', body }); else await api(`${T(tenant.id)}/contacts`, { method: 'POST', body });
    setForm(null); reload();
  }); };
  const toggle = (c) => act.run(async () => { await api(`${T(tenant.id)}/contacts/${c.id}`, { method: 'PATCH', body: { is_active: !c.is_active } }); reload(); });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <Page title="Contacts" actions={can('clerk') && <button className="primary" onClick={() => setForm({ ...blank })}>New contact</button>}>
      <div className="filters">
        <Field label="Search"><input value={q} onChange={e => setQ(e.target.value)} placeholder="name or TIN" /></Field>
        <Field label="Type"><select value={type} onChange={e => setType(e.target.value)}><option value="">All</option><option value="customer">Customers</option><option value="vendor">Vendors</option></select></Field>
      </div>
      {form && <form className="card" onSubmit={save} style={{ marginBottom: '1rem' }}>
        <div className="grid">
          <Field label="Type"><select value={form.type} onChange={set('type')}><option value="customer">Customer</option><option value="vendor">Vendor</option><option value="both">Both</option></select></Field>
          <Field label="Name"><input required value={form.name} onChange={set('name')} /></Field>
          <Field label="TIN"><input value={form.tin ?? ''} onChange={set('tin')} /></Field>
          <Field label="Email"><input type="email" value={form.email ?? ''} onChange={set('email')} /></Field>
          <Field label="Phone"><input value={form.phone ?? ''} onChange={set('phone')} /></Field>
        </div>
        <label><input type="checkbox" checked={form.gst_registered} onChange={set('gst_registered')} /> GST registered</label>
        <div className="actions" style={{ marginTop: '.75rem' }}><button className="primary" disabled={act.busy}>Save</button><button type="button" onClick={() => setForm(null)}>Cancel</button></div>
      </form>}
      <ErrorBox error={error || act.error} />
      {loading ? <Loading /> : <Table rows={data} empty="No contacts yet." cols={[
        { key: 'name', label: 'Name', render: c => <>{c.name}{!c.is_active && <span className="muted"> (inactive)</span>}</> },
        { key: 'type', label: 'Type' }, { key: 'tin', label: 'TIN' }, { key: 'email', label: 'Email' },
        { key: 'gst_registered', label: 'GST', render: c => c.gst_registered ? '✓' : '' },
        ...(can('clerk') ? [{ key: 'a', label: '', render: c => <span className="actions"><button className="link" onClick={() => setForm(c)}>edit</button><button className="link" onClick={() => toggle(c)}>{c.is_active ? 'deactivate' : 'activate'}</button></span> }] : []),
      ]} />}
    </Page>
  );
}
