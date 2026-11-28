import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { carry, useAction, useLoad, today } from '../lib/hooks.js';
import { fmtCents, lineCalc, sumCents } from '../lib/money.js';
import { ErrorBox, Field, Loading, Page } from '../components/ui.jsx';
import { DOC_LABEL } from './Documents.jsx';

const blankLine = () => ({ account_id: '', description: '', qty: '1', unit_price: '', tax_code: '', price_includes_tax: false, tax_recoverable: true });

export default function DocumentEditor() {
  const { id } = useParams(); const [sp] = useSearchParams(); const nav = useNavigate();
  const { tenant } = useTenant(); const tid = tenant.id;
  const [h, setH] = useState(null);                      // header
  const [lines, setLines] = useState([blankLine()]);
  const act = useAction();

  const refs = useLoad(async () => {
    const [contacts, accounts, existing, related] = await Promise.all([
      api(`${T(tid)}/contacts`, { query: { limit: 200 } }),
      api(`${T(tid)}/accounts`),
      id ? api(`${T(tid)}/documents/${id}`) : null,
      sp.get('related') ? api(`${T(tid)}/documents/${sp.get('related')}`) : null,
    ]);
    return { contacts, accounts: accounts.filter(a => !a.is_control && !a.hidden), existing, related };
  }, [tid, id]);

  const type = refs.data?.existing?.type ?? sp.get('type') ?? 'invoice';
  const sales = type === 'invoice' || type === 'credit_note';
  const isNote = type === 'credit_note' || type === 'debit_note';

  // initialise form once references are loaded
  useEffect(() => {
    const d = refs.data; if (!d || h) return;
    const e = d.existing, r = d.related;
    if (e) {
      setH({ contact_id: e.contact_id, supply_date: e.supply_date ?? '', issue_date: e.issue_date ?? '', due_date: e.due_date ?? '', currency: e.currency, fx_rate: e.fx_rate, external_ref: e.external_ref ?? '', memo: e.memo ?? '', related_document_id: e.related_document_id ?? '' });
      setLines(e.lines.map(l => ({ account_id: l.account_id, description: l.description ?? '', qty: l.qty, unit_price: l.unit_price, tax_code: l.tax_code ?? '', price_includes_tax: l.price_includes_tax, tax_recoverable: l.tax_recoverable })));
    } else {
      setH({ contact_id: r?.contact_id ?? '', supply_date: today(), issue_date: today(), due_date: '', currency: r?.currency ?? 'MVR', fx_rate: r?.fx_rate ?? '1', external_ref: '', memo: '', related_document_id: r?.id ?? '' });
    }
  }, [refs.data, h]);

  const rateDate = h?.supply_date || h?.issue_date || today();
  const taxCodes = useLoad(() => api(`${T(tid)}/tax-codes`, { query: { on: rateDate } }), [tid, rateDate]);
  const rates = useMemo(() => Object.fromEntries((taxCodes.data ?? []).map(c => [c.code, c.rate_on ?? '0'])), [taxCodes.data]);

  const preview = lines.map(l => lineCalc({ qty: l.qty, price: l.unit_price, rate: rates[l.tax_code] ?? '0', incl: l.price_includes_tax }));
  const tot = ['net', 'tax', 'gross'].map(k => sumCents(preview.map(p => p?.[k] ?? 0n)));

  if (refs.error) return <Page title="Document"><ErrorBox error={refs.error} /></Page>;
  if (refs.loading || !h) return <Loading />;
  const contacts = refs.data.contacts.filter(c => c.is_active && (c.type === 'both' || (sales ? c.type === 'customer' : c.type === 'vendor')));
  const accounts = refs.data.accounts;
  const defaultAcct = accounts.find(a => a.type === (sales ? 'income' : 'expense'))?.id ?? '';
  const setHF = (k) => (e) => setH({ ...h, [k]: e.target.value });
  const setL = (i, k) => (e) => setLines(ls => ls.map((l, j) => j === i ? { ...l, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value } : l));
  const acctOptions = (
    <>{['income', 'expense', 'asset', 'liability', 'equity'].map(t => <optgroup key={t} label={t}>{accounts.filter(a => a.type === t).map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</optgroup>)}</>
  );
  const body = () => ({
    ...(id ? {} : { type }), contact_id: h.contact_id, supply_date: h.supply_date || null, issue_date: h.issue_date || null, due_date: h.due_date || null,
    currency: h.currency, fx_rate: String(h.fx_rate || '1'), external_ref: h.external_ref || null, memo: h.memo || null, related_document_id: h.related_document_id || null,
    lines: lines.map(l => ({ account_id: l.account_id || defaultAcct, description: l.description || null, qty: l.qty, unit_price: l.unit_price, tax_code: l.tax_code || null, price_includes_tax: l.price_includes_tax, tax_recoverable: l.tax_recoverable })),
  });
  const save = (post) => (e) => { e.preventDefault(); act.run(async () => {
    const d = id ? await api(`${T(tid)}/documents/${id}`, { method: 'PUT', body: body() }) : await api(`${T(tid)}/documents`, { method: 'POST', body: body() });
    if (post) {
      try { await api(`${T(tid)}/documents/${d.id}/post`, { method: 'POST' }); }
      catch (err) { nav(`/documents/${d.id}`, { state: carry(err) }); return; }
    }
    nav(`/documents/${d.id}`);
  }); };

  return (
    <Page title={`${id ? 'Edit' : 'New'} ${DOC_LABEL[type].toLowerCase()}`}>
      <form onSubmit={save(false)}>
        <div className="card">
          <div className="grid">
            <Field label={sales ? 'Customer' : 'Supplier'}>
              <select required value={h.contact_id} onChange={setHF('contact_id')}><option value="">Select…</option>{contacts.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </Field>
            <Field label="Supply date" hint="Decides the GST rate"><input type="date" required value={h.supply_date} onChange={setHF('supply_date')} /></Field>
            <Field label="Issue date"><input type="date" required value={h.issue_date} onChange={setHF('issue_date')} /></Field>
            {!isNote && <Field label="Due date"><input type="date" value={h.due_date} onChange={setHF('due_date')} /></Field>}
            <Field label="Currency"><select value={h.currency} onChange={e => setH({ ...h, currency: e.target.value, fx_rate: e.target.value === 'MVR' ? '1' : h.fx_rate })}><option>MVR</option><option>USD</option></select></Field>
            {h.currency !== 'MVR' && <Field label="Rate to MVR" hint="Fixed for this document"><input inputMode="decimal" value={h.fx_rate} onChange={setHF('fx_rate')} /></Field>}
            {type === 'bill' && <Field label="Supplier's invoice no."><input value={h.external_ref} onChange={setHF('external_ref')} /></Field>}
            {isNote && <Field label="Against"><input readOnly value={refs.data.related ? `${refs.data.related.number} (${refs.data.related.contact_name})` : h.related_document_id} /></Field>}
          </div>
        </div>

        <h2>Lines</h2>
        <div className="table-wrap"><table className="lines">
          <thead><tr><th>Account</th><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th><th>Tax</th><th title="Price already includes tax">Incl.</th>{!sales && <th title="Input tax recoverable">Recov.</th>}<th className="num">Net</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={i}>
              <td style={{ minWidth: 190 }}><select value={l.account_id || defaultAcct} onChange={setL(i, 'account_id')} aria-label={`Account ${i + 1}`}>{acctOptions}</select></td>
              <td><input value={l.description} onChange={setL(i, 'description')} aria-label={`Description ${i + 1}`} /></td>
              <td className="num" style={{ width: 80 }}><input inputMode="decimal" value={l.qty} onChange={setL(i, 'qty')} aria-label={`Qty ${i + 1}`} /></td>
              <td className="num" style={{ width: 120 }}><input inputMode="decimal" required value={l.unit_price} onChange={setL(i, 'unit_price')} aria-label={`Unit price ${i + 1}`} /></td>
              <td style={{ width: 185 }}><select value={l.tax_code} onChange={setL(i, 'tax_code')} aria-label={`Tax ${i + 1}`}><option value="">No tax</option>{(taxCodes.data ?? []).map(c => <option key={c.id} value={c.code}>{c.code}{c.treatment === 'standard' ? ` ${Number(c.rate_on)}%` : ''}</option>)}</select></td>
              <td><input type="checkbox" checked={l.price_includes_tax} onChange={setL(i, 'price_includes_tax')} aria-label={`Tax inclusive ${i + 1}`} /></td>
              {!sales && <td><input type="checkbox" checked={l.tax_recoverable} onChange={setL(i, 'tax_recoverable')} /></td>}
              <td className="num">{preview[i] ? fmtCents(preview[i].net) : '—'}</td>
              <td>{lines.length > 1 && <button type="button" className="link" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}>✕</button>}</td>
            </tr>))}
          </tbody>
          <tfoot>
            <tr><td colSpan={sales ? 7 : 8} className="num">Net (estimate)</td><td className="num">{fmtCents(tot[0])}</td><td /></tr>
            <tr><td colSpan={sales ? 7 : 8} className="num">Tax (estimate)</td><td className="num">{fmtCents(tot[1])}</td><td /></tr>
            <tr><td colSpan={sales ? 7 : 8} className="num">Total ({h.currency})</td><td className="num">{fmtCents(tot[2])}</td><td /></tr>
          </tfoot>
        </table></div>
        <p className="muted">Tax shown is a preview at the rate in force on the supply date. The ledger recalculates and fixes the rate when the document is posted.</p>
        <button type="button" onClick={() => setLines(ls => [...ls, blankLine()])}>+ Add line</button>
        <Field label="Notes"><input value={h.memo} onChange={setHF('memo')} /></Field>
        <ErrorBox error={act.error} />
        <div className="actions"><button className="primary" disabled={act.busy}>Save draft</button>
          <button type="button" disabled={act.busy} onClick={save(true)}>Save &amp; post</button>
          <button type="button" className="link" onClick={() => nav(-1)}>Cancel</button></div>
      </form>
    </Page>
  );
}
