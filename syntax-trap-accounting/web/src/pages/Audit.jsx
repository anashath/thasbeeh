import { useState } from 'react';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useLoad } from '../lib/hooks.js';
import { Empty, ErrorBox, Field, Loading, Page } from '../components/ui.jsx';

const TABLES = ['', 'journal_entries', 'journal_lines', 'documents', 'document_lines', 'payments', 'payment_allocations', 'contacts', 'accounts', 'fiscal_periods', 'bank_accounts', 'bank_transactions', 'tenant_users', 'tenants'];

function Diff({ a }) {
  if (a.action !== 'UPDATE') return <pre>{JSON.stringify(a.new_data ?? a.old_data, null, 1)}</pre>;
  const keys = Object.keys(a.new_data).filter(k => JSON.stringify(a.new_data[k]) !== JSON.stringify(a.old_data[k]));
  return <pre>{keys.map(k => `${k}: ${JSON.stringify(a.old_data[k])} → ${JSON.stringify(a.new_data[k])}`).join('\n') || '(no field changes)'}</pre>;
}

export default function Audit() {
  const { tenant } = useTenant(); const [table, setTable] = useState(''); const [rowId, setRowId] = useState('');
  const { data, error, loading } = useLoad(() => api(`${T(tenant.id)}/audit`, { query: { table, row_id: rowId.trim(), limit: 200 } }), [tenant.id, table, rowId]);
  return (
    <Page title="Audit log">
      <p className="muted">Written by the database itself on every change; it cannot be edited or deleted by anyone.</p>
      <div className="filters"><Field label="Table"><select value={table} onChange={e => setTable(e.target.value)}>{TABLES.map(t => <option key={t} value={t}>{t || 'All'}</option>)}</select></Field>
        <Field label="Row id"><input value={rowId} onChange={e => setRowId(e.target.value)} placeholder="uuid" /></Field></div>
      <ErrorBox error={error} />
      {loading ? <Loading /> : !data?.length ? <Empty>No entries.</Empty> : <div className="table-wrap"><table><thead><tr><th>When</th><th>Table</th><th>Action</th><th>By</th><th>Change</th></tr></thead>
        <tbody>{data.map(a => <tr key={a.id}><td className="num">{new Date(a.at).toLocaleString()}</td><td>{a.table_name}</td><td>{a.action}</td><td title={a.actor}>{a.actor ? a.actor.slice(0, 8) : 'system'}</td>
          <td><details><summary>{a.row_id?.slice(0, 8)}…</summary><Diff a={a} /></details></td></tr>)}</tbody></table></div>}
    </Page>
  );
}
