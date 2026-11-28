import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useAction, useLoad, today } from '../lib/hooks.js';
import { Badge, ErrorBox, Loading, Money, Page, Table } from '../components/ui.jsx';
import { DOC_LABEL } from './Documents.jsx';

export default function DocumentView() {
  const { id } = useParams(); const { tenant, can } = useTenant(); const nav = useNavigate();
  const { data: d, error, loading, reload } = useLoad(() => api(`${T(tenant.id)}/documents/${id}`), [tenant.id, id]);
  const act = useAction(); const carried = useLocation().state?.postError;
  if (loading) return <Loading />;
  if (error) return <Page title="Document"><ErrorBox error={error} /></Page>;
  const sales = d.type === 'invoice' || d.type === 'credit_note';
  const doit = (path, method = 'POST', body) => act.run(async () => { await api(`${T(tenant.id)}/documents/${id}${path}`, { method, body }); if (method === 'DELETE') nav(sales ? '/sales' : '/purchases'); else reload(); });
  return (
    <Page title={`${DOC_LABEL[d.type]} ${d.number ?? '(draft)'}`} actions={<>
      {d.status === 'draft' && can('clerk') && <Link className="btn" to={`/documents/${id}/edit`}>Edit</Link>}
      {d.status === 'draft' && can('accountant') && <button className="primary" disabled={act.busy} onClick={() => doit('/post')}>Post</button>}
      {d.status === 'draft' && can('clerk') && <button className="danger" disabled={act.busy} onClick={() => window.confirm('Delete this draft?') && doit('', 'DELETE')}>Delete</button>}
      {d.status === 'posted' && d.type === 'invoice' && can('clerk') && <Link className="btn" to={`/documents/new?type=credit_note&related=${id}`}>Credit note</Link>}
      {d.status === 'posted' && d.type === 'bill' && can('clerk') && <Link className="btn" to={`/documents/new?type=debit_note&related=${id}`}>Debit note</Link>}
      {d.status === 'posted' && can('accountant') && <button className="danger" disabled={act.busy} onClick={() => window.confirm('Void this document? Its journal entry will be reversed.') && doit('/void', 'POST', { date: today() > d.issue_date ? today() : d.issue_date })}>Void</button>}
    </>}>
      <ErrorBox error={act.error || carried} />
      {carried && !act.error && <p className="muted">Your draft was saved, but it was not posted.</p>}
      <div className="card"><div className="grid">
        <div><div className="muted">Status</div><Badge status={d.status} /></div>
        <div><div className="muted">{sales ? 'Customer' : 'Supplier'}</div>{d.contact_name}{d.contact_tin && <span className="muted"> · TIN {d.contact_tin}</span>}</div>
        <div><div className="muted">Issued</div>{d.issue_date}</div>
        <div><div className="muted">Supply / tax point</div>{d.supply_date}{d.tax_point && d.tax_point !== d.supply_date && <span> → {d.tax_point}</span>}</div>
        {d.due_date && <div><div className="muted">Due</div>{d.due_date}</div>}
        {d.currency !== 'MVR' && <div><div className="muted">Rate</div>1 {d.currency} = {d.fx_rate} MVR</div>}
        {d.external_ref && <div><div className="muted">Supplier ref</div>{d.external_ref}</div>}
        {d.journal_number && <div><div className="muted">Journal</div>{d.journal_number}</div>}
        {d.outstanding !== null && d.outstanding !== undefined && <div><div className="muted">Outstanding</div><strong><Money v={d.outstanding} /> {d.currency}</strong></div>}
      </div></div>
      <h2>Lines</h2>
      <Table rows={d.lines} cols={[
        { key: 'account_code', label: 'Account', render: l => `${l.account_code} · ${l.account_name}` }, { key: 'description', label: 'Description' },
        { key: 'qty', label: 'Qty', num: true }, { key: 'unit_price', label: 'Price', num: true },
        { key: 'tax_code', label: 'Tax', render: l => l.tax_code ? `${l.tax_code}${l.tax_rate_applied ? ` ${Number(l.tax_rate_applied)}%` : ''}` : '' },
        { key: 'net', label: 'Net', num: true }, { key: 'tax', label: 'Tax amt', num: true }, { key: 'gross', label: 'Gross', num: true }]} />
      {d.status !== 'draft' && <p><strong>Total {d.currency} <Money v={d.gross} /></strong></p>}
      {d.status === 'draft' && <p className="muted">Draft: tax and totals are fixed when the document is posted.</p>}
    </Page>
  );
}
