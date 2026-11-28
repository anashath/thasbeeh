import { useState } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { api, download, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useAction, useLoad, today } from '../lib/hooks.js';
import { fmt } from '../lib/money.js';
import { ErrorBox, Field, Loading, Page, Empty } from '../components/ui.jsx';

const yearStart = () => `${today().slice(0, 4)}-01-01`;
export const REPORTS = {
  'trial-balance': { label: 'Trial balance', path: 'trial-balance', mode: 'range', basis: true },
  'profit-and-loss': { label: 'Profit & loss', path: 'profit-and-loss', mode: 'range', basis: true },
  'balance-sheet': { label: 'Balance sheet', path: 'balance-sheet', mode: 'asat', basis: true },
  'gl': { label: 'General ledger', path: 'gl', mode: 'range', basis: true },
  'ageing-ar': { label: 'Receivables ageing', path: 'ageing/ar', mode: 'asat' },
  'ageing-ap': { label: 'Payables ageing', path: 'ageing/ap', mode: 'asat' },
  'mira-schedule': { label: 'MIRA 205/206 schedule', path: 'mira/schedule', mode: 'range', note: 'Whole-MVR totals by taxable period and activity. Export format is generic until the MIRAconnect template is wired in.' },
  'mira-output': { label: 'Output tax statement', path: 'mira/output-statement', mode: 'range' },
  'mira-input': { label: 'Input tax statement', path: 'mira/input-statement', mode: 'range' },
  compliance: { label: 'Late invoices', path: 'compliance/invoice-issue', mode: 'range', note: 'Invoices issued more than the allowed number of days after supply. Flag only — posting is never blocked.' },
};
const HIDE = new Set(['account_id', 'document_id', 'contact_id', 'id']);
const NUMERIC = /^(opening|debit|credit|closing|amount|running_balance|net|tax|rate|not_due|d\d.*|unapplied|total|standard_sales|zero_sales|exempt_sales|output_tax|taxable_purchases|input_tax|net_payable)$/;

export default function Reports() {
  const { name = 'trial-balance' } = useParams(); const r = REPORTS[name] ?? REPORTS['trial-balance'];
  const { tenant } = useTenant(); const tid = tenant.id;
  const [from, setFrom] = useState(yearStart()); const [to, setTo] = useState(today()); const [basis, setBasis] = useState('accrual');
  const q = { ...(r.mode === 'asat' ? { as_at: to } : { from, to }), ...(r.basis ? { basis } : {}) };
  const { data, error, loading } = useLoad(() => api(`${T(tid)}/reports/${r.path}`, { query: q }), [tid, name, from, to, basis]);
  const dl = useAction();
  const cols = data?.[0] ? Object.keys(data[0]).filter(k => !HIDE.has(k)) : [];
  return (
    <Page title="Reports" actions={<button disabled={dl.busy || !data?.length} onClick={() => dl.run(() => download(`${T(tid)}/reports/${r.path}`, q, `${name}.csv`))}>Download CSV</button>}>
      <div className="tabs">{Object.entries(REPORTS).map(([k, v]) => <NavLink key={k} to={`/reports/${k}`} className={k === name ? 'active' : ''}>{v.label}</NavLink>)}</div>
      <div className="filters">
        {r.mode === 'range' && <Field label="From"><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field>}
        <Field label={r.mode === 'asat' ? 'As at' : 'To'}><input type="date" value={to} onChange={e => setTo(e.target.value)} /></Field>
        {r.basis && <Field label="Basis"><select value={basis} onChange={e => setBasis(e.target.value)}><option value="accrual">Accrual</option><option value="cash">Cash</option></select></Field>}
      </div>
      {r.note && <p className="muted">{r.note}</p>}
      <ErrorBox error={error || dl.error} />
      {loading ? <Loading /> : !data?.length ? <Empty>No data for this selection.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr>{cols.map(c => <th key={c} className={NUMERIC.test(c) ? 'num' : ''}>{c.replace(/_/g, ' ')}</th>)}</tr></thead>
          <tbody>{data.map((row, i) => <tr key={i}>{cols.map(c => <td key={c} className={NUMERIC.test(c) ? 'num' : ''}>{NUMERIC.test(c) && row[c] !== null ? fmt(row[c]) : row[c] ?? ''}</td>)}</tr>)}</tbody>
        </table></div>)}
    </Page>
  );
}
