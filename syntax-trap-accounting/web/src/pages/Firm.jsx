import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useLoad } from '../lib/hooks.js';
import { ErrorBox, Loading, Page, Table } from '../components/ui.jsx';

const ACCESS = { full: 'Full (accountant)', review: 'Review (view + lock)', read: 'Read only' };

function FirmClients({ firm }) {
  const { select } = useTenant(); const nav = useNavigate();
  const { data, error, loading } = useLoad(() => api(`/firms/${firm.id}/clients`), [firm.id]);
  return (
    <section>
      <h2>{firm.name} <span className="muted">· {firm.role.replace('firm_', '')}</span></h2>
      <ErrorBox error={error} />
      {loading ? <Loading /> : <Table rows={data.clients} empty="No client companies yet." onRow={c => { select(c.tenant_id); nav('/'); }} cols={[
        { key: 'name', label: 'Client' }, { key: 'tin', label: 'TIN' },
        { key: 'gst', label: 'GST', render: c => c.gst_registered ? [c.gst_ggst && 'GGST', c.gst_tgst && 'TGST'].filter(Boolean).join(' + ') : 'not registered' },
        { key: 'filing_frequency', label: 'Returns' }, { key: 'access_level', label: 'Your access', render: c => ACCESS[c.access_level] },
        { key: 'since', label: 'Since' }, { key: 'o', label: '', render: () => <span className="link">open →</span> }]} />}
    </section>
  );
}

export default function Firm() {
  const { firms } = useTenant();
  return (
    <Page title="Firm panel" actions={firms.some(f => f.role !== 'firm_viewer') && <Link className="btn primary" to={`/new-tenant?firm=${firms.find(f => f.role !== 'firm_viewer').id}`}>Onboard client</Link>}>
      <p className="muted">Click a client to switch into its books. What you can do there depends on your access level.</p>
      {firms.map(f => <FirmClients key={f.id} firm={f} />)}
    </Page>
  );
}
