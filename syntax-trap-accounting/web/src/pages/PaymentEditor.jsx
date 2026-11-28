import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { carry, useAction, useLoad, today } from '../lib/hooks.js';
import { cmp, fmt, parseDec, centsToStr, sumCents } from '../lib/money.js';
import { ErrorBox, Field, Loading, Page } from '../components/ui.jsx';

export default function PaymentEditor() {
  const { id } = useParams(); const [sp] = useSearchParams(); const nav = useNavigate();
  const { tenant } = useTenant(); const tid = tenant.id; const act = useAction();
  const refs = useLoad(async () => {
    const [contacts, banks, existing] = await Promise.all([api(`${T(tid)}/contacts`, { query: { limit: 200 } }), api(`${T(tid)}/bank-accounts`), id ? api(`${T(tid)}/payments/${id}`) : null]);
    return { contacts, banks, existing };
  }, [tid, id]);
  const type = refs.data?.existing?.type ?? (sp.get('type') === 'payment' ? 'payment' : 'receipt');
  const receipt = type === 'receipt';
  const [h, setH] = useState(null); const [alloc, setAlloc] = useState({});
  useEffect(() => {
    const d = refs.data; if (!d || h) return;
    const e = d.existing;
    setH(e ? { contact_id: e.contact_id ?? '', bank_account_id: e.bank_account_id, date: e.date, amount: e.amount, currency: e.currency, fx_rate: e.fx_rate, memo: e.memo ?? '' }
           : { contact_id: '', bank_account_id: d.banks[0]?.id ?? '', date: today(), amount: '', currency: d.banks[0]?.currency ?? 'MVR', fx_rate: '1', memo: '' });
    if (e) setAlloc(Object.fromEntries(e.allocations.map(a => [a.document_id, a.amount])));
  }, [refs.data, h]);
  const open = useLoad(async () => h?.contact_id ? api(`${T(tid)}/documents`, { query: { contact_id: h.contact_id, status: 'posted', type: receipt ? 'invoice' : 'bill', limit: 200 } }) : [], [tid, h?.contact_id, receipt]);

  if (refs.error) return <Page title="Payment"><ErrorBox error={refs.error} /></Page>;
  if (refs.loading || !h) return <Loading />;
  const docs = (open.data ?? []).filter(d => d.currency === h.currency && cmp(d.outstanding, '0') > 0);
  const allocated = sumCents(Object.values(alloc).map(v => parseDec(v, 2) ?? 0n));
  const amt = parseDec(h.amount, 2) ?? 0n;
  const over = allocated > amt;
  const banks = refs.data.banks;
  const set = (k) => (e) => setH({ ...h, [k]: e.target.value });
  const pickBank = (e) => { const b = banks.find(x => x.id === e.target.value); setH({ ...h, bank_account_id: b.id, currency: b.currency, fx_rate: b.currency === 'MVR' ? '1' : h.fx_rate }); setAlloc({}); };
  const autoAlloc = () => { let left = amt; const out = {}; for (const d of docs) { if (left <= 0n) break; const o = parseDec(d.outstanding, 2); const t = o < left ? o : left; out[d.id] = centsToStr(t); left -= t; } setAlloc(out); };
  const save = (post) => (e) => { e.preventDefault(); act.run(async () => {
    const body = { ...(id ? {} : { type }), contact_id: h.contact_id, bank_account_id: h.bank_account_id, date: h.date, amount: h.amount, currency: h.currency, fx_rate: String(h.fx_rate || '1'), memo: h.memo || null,
      allocations: Object.entries(alloc).filter(([, v]) => (parseDec(v, 2) ?? 0n) > 0n).map(([document_id, amount]) => ({ document_id, amount })) };
    const p = id ? await api(`${T(tid)}/payments/${id}`, { method: 'PUT', body }) : await api(`${T(tid)}/payments`, { method: 'POST', body });
    if (post) {
      try { await api(`${T(tid)}/payments/${p.id}/post`, { method: 'POST' }); }
      catch (err) { nav(`/payments/${p.id}`, { state: carry(err) }); return; }
    }
    nav(`/payments/${p.id}`);
  }); };
  const contacts = refs.data.contacts.filter(c => c.is_active && (c.type === 'both' || (receipt ? c.type === 'customer' : c.type === 'vendor')));
  return (
    <Page title={receipt ? 'Receive payment' : 'Pay supplier'}>
      <form onSubmit={save(false)}>
        <div className="card"><div className="grid">
          <Field label={receipt ? 'Customer' : 'Supplier'}><select required value={h.contact_id} onChange={e => { setH({ ...h, contact_id: e.target.value }); setAlloc({}); }}><option value="">Select…</option>{contacts.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label={receipt ? 'Deposit to' : 'Pay from'}><select required value={h.bank_account_id} onChange={pickBank}>{banks.map(b => <option key={b.id} value={b.id}>{b.bank_name} {b.number_last4 ? `…${b.number_last4}` : ''} ({b.currency})</option>)}</select></Field>
          <Field label="Date"><input type="date" required value={h.date} onChange={set('date')} /></Field>
          <Field label={`Amount (${h.currency})`}><input required inputMode="decimal" value={h.amount} onChange={set('amount')} /></Field>
          {h.currency !== 'MVR' && <Field label="Rate to MVR"><input inputMode="decimal" value={h.fx_rate} onChange={set('fx_rate')} /></Field>}
        </div></div>
        <h2>Apply to {receipt ? 'invoices' : 'bills'}</h2>
        {!h.contact_id ? <p className="muted">Choose a {receipt ? 'customer' : 'supplier'} to see open items.</p> : open.loading ? <Loading /> : !docs.length ? <p className="muted">No open {h.currency} items. The whole amount will be held on account.</p> : (
          <div className="table-wrap"><table><thead><tr><th>No.</th><th>Date</th><th>Due</th><th className="num">Outstanding</th><th className="num">Apply</th></tr></thead>
            <tbody>{docs.map(d => <tr key={d.id}><td>{d.number}</td><td>{d.issue_date}</td><td>{d.due_date}</td><td className="num">{fmt(d.outstanding)}</td>
              <td className="num"><input inputMode="decimal" style={{ width: 120, textAlign: 'right' }} aria-label={`Apply to ${d.number}`} value={alloc[d.id] ?? ''} onChange={e => setAlloc({ ...alloc, [d.id]: e.target.value })} /></td></tr>)}</tbody></table></div>)}
        <p>Applied <strong>{fmt(centsToStr(allocated))}</strong> of {fmt(centsToStr(amt))} · on account <span className={over ? 'bal-bad' : ''}>{fmt(centsToStr(amt - allocated))}</span> {over && <span className="bal-bad">— applied exceeds the payment</span>}</p>
        {docs.length > 0 && <button type="button" onClick={autoAlloc}>Auto-apply oldest first</button>}
        <Field label="Reference / memo"><input value={h.memo} onChange={set('memo')} /></Field>
        <ErrorBox error={act.error} />
        <div className="actions"><button className="primary" disabled={act.busy || over}>Save draft</button><button type="button" disabled={act.busy || over} onClick={save(true)}>Save &amp; post</button></div>
      </form>
    </Page>
  );
}
