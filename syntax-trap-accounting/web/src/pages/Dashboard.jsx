import { Link } from 'react-router-dom';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useLoad, today, monthStart } from '../lib/hooks.js';
import { fmt, parseDec, centsToStr, sumCents } from '../lib/money.js';
import { ErrorBox, Loading, Page } from '../components/ui.jsx';

const total = (rows) => centsToStr(sumCents(rows.map(r => parseDec(r.total, 2) ?? 0n)));

export default function Dashboard() {
  const { tenant } = useTenant();
  const { data, error, loading } = useLoad(async () => {
    const t = T(tenant.id);
    const [ar, ap, drafts, banks, late] = await Promise.all([
      api(`${t}/reports/ageing/ar`, { query: { as_at: today() } }),
      api(`${t}/reports/ageing/ap`, { query: { as_at: today() } }),
      api(`${t}/documents`, { query: { status: 'draft', limit: 200 } }),
      api(`${t}/bank-accounts`),
      api(`${t}/reports/compliance/invoice-issue`, { query: { from: monthStart(), to: today() } }),
    ]);
    return { ar: total(ar), ap: total(ap), drafts: drafts.length, unmatched: banks.reduce((s, b) => s + b.unmatched, 0), late: late.length,
             overdue: ar.reduce((s, r) => s + (parseDec(r.d1_30, 2) ?? 0n) + (parseDec(r.d31_60, 2) ?? 0n) + (parseDec(r.d61_90, 2) ?? 0n) + (parseDec(r.d90_plus, 2) ?? 0n), 0n) };
  }, [tenant.id]);
  return (
    <Page title={tenant.name} actions={<>
      <Link className="btn primary" to="/documents/new?type=invoice">New invoice</Link>
      <Link className="btn" to="/documents/new?type=bill">New bill</Link>
      <Link className="btn" to="/payments/new?type=receipt">Receive payment</Link>
    </>}>
      <ErrorBox error={error} />
      {loading && <Loading />}
      {data && <div className="cards">
        <Link className="card" to="/reports/ageing-ar"><div className="label">Customers owe you</div><div className="big num">MVR {fmt(data.ar)}</div><div className="muted">overdue {fmt(centsToStr(data.overdue))}</div></Link>
        <Link className="card" to="/reports/ageing-ap"><div className="label">You owe suppliers</div><div className="big num">MVR {fmt(data.ap)}</div></Link>
        <Link className="card" to="/sales"><div className="label">Draft documents</div><div className="big">{data.drafts}</div></Link>
        <Link className="card" to="/bank"><div className="label">Bank lines to match</div><div className="big">{data.unmatched}</div></Link>
        <Link className="card" to="/reports/compliance"><div className="label">Invoices issued late this month</div><div className={data.late ? 'big warn' : 'big'}>{data.late}</div></Link>
      </div>}
      <p className="muted">Basis: accrual · amounts in MVR as of {today()}. Figures come straight from the ledger.</p>
    </Page>
  );
}
