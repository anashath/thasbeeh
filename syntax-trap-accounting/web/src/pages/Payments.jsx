import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useLoad } from '../lib/hooks.js';
import { Badge, ErrorBox, Loading, Page, Table } from '../components/ui.jsx';

export default function Payments() {
  const { tenant, can } = useTenant(); const nav = useNavigate();
  const [sp, setSp] = useSearchParams(); const type = sp.get('type') === 'payment' ? 'payment' : 'receipt';
  const { data, error, loading } = useLoad(() => api(`${T(tenant.id)}/payments`, { query: { type, limit: 200 } }), [tenant.id, type]);
  return (
    <Page title="Payments" actions={can('clerk') && <Link className="btn primary" to={`/payments/new?type=${type}`}>{type === 'receipt' ? 'Receive payment' : 'Pay supplier'}</Link>}>
      <div className="tabs">
        <a href="#" className={type === 'receipt' ? 'active' : ''} onClick={e => { e.preventDefault(); setSp({ type: 'receipt' }); }}>Receipts</a>
        <a href="#" className={type === 'payment' ? 'active' : ''} onClick={e => { e.preventDefault(); setSp({ type: 'payment' }); }}>Supplier payments</a>
      </div>
      <ErrorBox error={error} />
      {loading ? <Loading /> : <Table rows={data} onRow={r => nav(`/payments/${r.id}`)} empty="No payments yet." cols={[
        { key: 'number', label: 'No.', render: r => r.number ?? <span className="muted">draft</span> },
        { key: 'date', label: 'Date' }, { key: 'contact_name', label: 'Contact' }, { key: 'currency', label: 'Cur.' },
        { key: 'amount', label: 'Amount', num: true }, { key: 'unallocated', label: 'On account', num: true },
        { key: 'status', label: 'Status', render: r => <Badge status={r.status} /> }]} />}
    </Page>
  );
}
