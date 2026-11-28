import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useLoad } from '../lib/hooks.js';
import { Badge, ErrorBox, Loading, Page, Table } from '../components/ui.jsx';

export const DOC_LABEL = { invoice: 'Invoice', credit_note: 'Credit note', bill: 'Bill', debit_note: 'Debit note' };
const KINDS = { sales: ['invoice', 'credit_note'], purchases: ['bill', 'debit_note'] };

export default function Documents({ kind }) {
  const { tenant, can } = useTenant();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const types = KINDS[kind]; const type = types.includes(sp.get('type')) ? sp.get('type') : types[0];
  const status = sp.get('status') ?? '';
  const { data, error, loading } = useLoad(() => api(`${T(tenant.id)}/documents`, { query: { type, status: status || undefined, limit: 200 } }), [tenant.id, type, status]);
  return (
    <Page title={kind === 'sales' ? 'Sales' : 'Purchases'} actions={can('clerk') && <Link className="btn primary" to={`/documents/new?type=${type}`}>New {DOC_LABEL[type].toLowerCase()}</Link>}>
      <div className="tabs">
        {types.map(t => <a key={t} href="#" className={t === type ? 'active' : ''} onClick={e => { e.preventDefault(); setSp({ type: t }); }}>{DOC_LABEL[t]}s</a>)}
        <select aria-label="Status" value={status} onChange={e => setSp({ type, ...(e.target.value ? { status: e.target.value } : {}) })}>
          <option value="">Any status</option><option value="draft">Draft</option><option value="posted">Posted</option><option value="void">Void</option>
        </select>
      </div>
      <ErrorBox error={error} />
      {loading ? <Loading /> : <Table rows={data} onRow={r => nav(`/documents/${r.id}`)} empty={`No ${DOC_LABEL[type].toLowerCase()}s yet.`} cols={[
        { key: 'number', label: 'No.', render: r => r.number ?? <span className="muted">draft</span> },
        { key: 'contact_name', label: type === 'invoice' || type === 'credit_note' ? 'Customer' : 'Supplier' },
        { key: 'issue_date', label: 'Date' }, { key: 'due_date', label: 'Due' },
        { key: 'currency', label: 'Cur.' },
        { key: 'gross', label: 'Total', num: true },
        ...(types[0] === type ? [{ key: 'outstanding', label: 'Outstanding', num: true }] : []),
        { key: 'status', label: 'Status', render: r => <Badge status={r.status} /> },
      ]} />}
    </Page>
  );
}
