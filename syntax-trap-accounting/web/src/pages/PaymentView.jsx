import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useAction, useLoad, today } from '../lib/hooks.js';
import { Badge, ErrorBox, Loading, Money, Page, Table } from '../components/ui.jsx';

export default function PaymentView() {
  const { id } = useParams(); const { tenant, can } = useTenant(); const nav = useNavigate();
  const { data: p, error, loading, reload } = useLoad(() => api(`${T(tenant.id)}/payments/${id}`), [tenant.id, id]);
  const act = useAction(); const carried = useLocation().state?.postError;
  if (loading) return <Loading />;
  if (error) return <Page title="Payment"><ErrorBox error={error} /></Page>;
  const doit = (path, method = 'POST', body) => act.run(async () => { await api(`${T(tenant.id)}/payments/${id}${path}`, { method, body }); if (method === 'DELETE') nav('/payments'); else reload(); });
  return (
    <Page title={`${p.type === 'receipt' ? 'Receipt' : 'Payment'} ${p.number ?? '(draft)'}`} actions={<>
      {p.status === 'draft' && can('clerk') && <Link className="btn" to={`/payments/${id}/edit`}>Edit</Link>}
      {p.status === 'draft' && can('accountant') && <button className="primary" disabled={act.busy} onClick={() => doit('/post')}>Post</button>}
      {p.status === 'draft' && can('clerk') && <button className="danger" disabled={act.busy} onClick={() => window.confirm('Delete this draft?') && doit('', 'DELETE')}>Delete</button>}
      {p.status === 'posted' && can('accountant') && <button className="danger" disabled={act.busy} onClick={() => window.confirm('Void this payment? Its journal entry will be reversed and the invoices re-opened.') && doit('/void', 'POST', { date: today() > p.date ? today() : p.date })}>Void</button>}
    </>}>
      <ErrorBox error={act.error || carried} />
      {carried && !act.error && <p className="muted">Your draft was saved, but it was not posted.</p>}
      <div className="card"><div className="grid">
        <div><div className="muted">Status</div><Badge status={p.status} /></div>
        <div><div className="muted">Contact</div>{p.contact_name}</div><div><div className="muted">Date</div>{p.date}</div>
        <div><div className="muted">Amount</div><strong><Money v={p.amount} /> {p.currency}</strong></div>
        {p.currency !== 'MVR' && <div><div className="muted">Rate</div>{p.fx_rate}</div>}
        {p.journal_number && <div><div className="muted">Journal</div>{p.journal_number}</div>}
      </div></div>
      <h2>Applied to</h2>
      <Table rows={p.allocations} empty="Held on account — not applied to any document." cols={[{ key: 'document_number', label: 'Document' }, { key: 'amount', label: 'Amount', num: true }]} />
    </Page>
  );
}
