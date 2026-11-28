import { Link, useNavigate } from 'react-router-dom';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useLoad } from '../lib/hooks.js';
import { Badge, ErrorBox, Loading, Page, Table } from '../components/ui.jsx';

export default function Journals() {
  const { tenant, can } = useTenant(); const nav = useNavigate();
  const { data, error, loading } = useLoad(() => api(`${T(tenant.id)}/journals`, { query: { limit: 200 } }), [tenant.id]);
  return (
    <Page title="Journals" actions={can('clerk') && <Link className="btn primary" to="/journals/new">New journal</Link>}>
      <ErrorBox error={error} />
      {loading ? <Loading /> : <Table rows={data} onRow={r => nav(`/journals/${r.id}`)} empty="No journals yet." cols={[
        { key: 'number', label: 'No.', render: r => r.number ?? <span className="muted">draft</span> }, { key: 'date', label: 'Date' }, { key: 'source', label: 'Source' },
        { key: 'memo', label: 'Memo' }, { key: 'total', label: 'Amount', num: true }, { key: 'status', label: 'Status', render: r => <Badge status={r.status} /> }]} />}
    </Page>
  );
}
