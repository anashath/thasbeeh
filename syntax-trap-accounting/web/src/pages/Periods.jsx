import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useAction, useLoad, today } from '../lib/hooks.js';
import { Badge, ErrorBox, Loading, Page, Table } from '../components/ui.jsx';

export default function Periods() {
  const { tenant, can, canLock } = useTenant(); const tid = tenant.id;
  const { data, error, loading, reload } = useLoad(() => api(`${T(tid)}/periods`), [tid]);
  const act = useAction();
  const set = (p, status) => act.run(async () => { await api(`${T(tid)}/periods/${p.id}/status`, { method: 'POST', body: { status } }); reload(); });
  const ensure = () => act.run(async () => { const last = data?.at(-1)?.end_date; const d = last ? new Date(last + 'T00:00:00Z') : new Date(); d.setUTCDate(d.getUTCDate() + 1); await api(`${T(tid)}/periods/ensure-year`, { method: 'POST', body: { date: d.toISOString().slice(0, 10) } }); reload(); });
  return (
    <Page title="Fiscal periods" actions={can('accountant') && <button disabled={act.busy} onClick={ensure}>Add next financial year</button>}>
      <p className="muted">Nothing can be posted into a locked or closed period — including by other users, the API, or the database directly.</p>
      <ErrorBox error={error || act.error} />
      {loading ? <Loading /> : <Table rows={data} cols={[
        { key: 'start_date', label: 'From' }, { key: 'end_date', label: 'To' }, { key: 'status', label: 'Status', render: p => <Badge status={p.status} /> },
        ...(canLock ? [{ key: 'a', label: '', render: p => <span className="actions">
          {p.status === 'open' && <button disabled={act.busy} onClick={() => set(p, 'locked')}>Lock</button>}
          {p.status === 'locked' && <><button disabled={act.busy} onClick={() => set(p, 'open')}>Reopen</button>{can('accountant') && <button className="danger" disabled={act.busy} onClick={() => window.confirm('Close this period?') && set(p, 'closed')}>Close</button>}</>}
          {p.status === 'closed' && can('owner') && <button disabled={act.busy} onClick={() => set(p, 'locked')}>Unclose</button>}</span> }] : [])]} />}
      <p className="muted">Today is {today()}.</p>
    </Page>
  );
}
