import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { carry, useAction, useLoad, today } from '../lib/hooks.js';
import { centsToStr, fmt, fmtCents, parseDec, sumCents } from '../lib/money.js';
import { Badge, ErrorBox, Field, Loading, Page, Table } from '../components/ui.jsx';

const blank = () => ({ account_id: '', debit: '', credit: '', description: '' });

export default function JournalEditor() {
  const { id } = useParams(); const nav = useNavigate(); const { tenant, can } = useTenant(); const tid = tenant.id;
  const act = useAction(); const carried = useLocation().state?.postError;
  const refs = useLoad(async () => {
    const [accounts, e] = await Promise.all([api(`${T(tid)}/accounts`), id ? api(`${T(tid)}/journals/${id}`) : null]);
    return { accounts: accounts.filter(a => !a.is_control && !a.hidden), e };
  }, [tid, id]);
  const [date, setDate] = useState(today()); const [memo, setMemo] = useState(''); const [lines, setLines] = useState([blank(), blank()]);
  useEffect(() => { const e = refs.data?.e; if (e?.status === 'draft') { setDate(e.date); setMemo(e.memo ?? ''); setLines(e.lines.map(l => ({ account_id: l.account_id, debit: l.debit === '0.00' ? '' : l.debit, credit: l.credit === '0.00' ? '' : l.credit, description: l.description ?? '' }))); } }, [refs.data]);

  if (refs.error) return <Page title="Journal"><ErrorBox error={refs.error} /></Page>;
  if (refs.loading) return <Loading />;
  const e = refs.data.e;

  if (e && e.status !== 'draft') {            // read-only view of a posted/reversed entry
    const doit = (path, body) => act.run(async () => { await api(`${T(tid)}/journals/${id}/${path}`, { method: 'POST', body }); refs.reload(); });
    return (
      <Page title={`Journal ${e.number}`} actions={<>{e.status === 'posted' && !e.reverses_id && can('accountant') && <button className="danger" disabled={act.busy} onClick={() => window.confirm('Reverse this entry?') && doit('reverse', { date: today() > e.date ? today() : e.date })}>Reverse</button>}</>}>
        <ErrorBox error={act.error} />
        <p><Badge status={e.status} /> {e.date} · {e.source}{e.memo ? ` · ${e.memo}` : ''}</p>
        <Table rows={e.lines} cols={[{ key: 'account_code', label: 'Account', render: l => `${l.account_code} · ${l.account_name}` }, { key: 'description', label: 'Description' }, { key: 'debit', label: 'Debit', num: true }, { key: 'credit', label: 'Credit', num: true }]} />
      </Page>
    );
  }

  const dr = sumCents(lines.map(l => parseDec(l.debit, 2) ?? 0n)), cr = sumCents(lines.map(l => parseDec(l.credit, 2) ?? 0n));
  const balanced = dr === cr && dr > 0n;
  const setL = (i, k) => (ev) => setLines(ls => ls.map((l, j) => j === i ? { ...l, [k]: ev.target.value, ...(k === 'debit' && ev.target.value ? { credit: '' } : {}), ...(k === 'credit' && ev.target.value ? { debit: '' } : {}) } : l));
  const body = () => ({ date, memo: memo || null, lines: lines.filter(l => l.account_id && (l.debit || l.credit)).map(l => ({ account_id: l.account_id, description: l.description || null, debit: l.debit || '0', credit: l.credit || '0' })) });
  const save = (post) => (ev) => { ev.preventDefault(); act.run(async () => {
    const j = id ? await api(`${T(tid)}/journals/${id}`, { method: 'PUT', body: body() }) : await api(`${T(tid)}/journals`, { method: 'POST', body: body() });
    if (post) {
      try { await api(`${T(tid)}/journals/${j.id}/post`, { method: 'POST' }); }
      catch (err) { nav(`/journals/${j.id}`, { replace: true, state: carry(err) }); if (id) refs.reload(); return; }
    }
    nav(`/journals/${j.id}`, { replace: true }); if (id) refs.reload();
  }); };
  const accounts = refs.data.accounts;
  return (
    <Page title={id ? 'Edit journal' : 'New journal'}>
      <form onSubmit={save(false)}>
        <div className="grid"><Field label="Date"><input type="date" required value={date} onChange={ev => setDate(ev.target.value)} /></Field><Field label="Memo"><input value={memo} onChange={ev => setMemo(ev.target.value)} /></Field></div>
        <div className="table-wrap"><table className="lines"><thead><tr><th>Account</th><th>Description</th><th className="num">Debit</th><th className="num">Credit</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => <tr key={i}>
            <td style={{ minWidth: 220 }}><select value={l.account_id} onChange={setL(i, 'account_id')} aria-label={`Account ${i + 1}`}><option value="">Select…</option>{accounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select></td>
            <td><input value={l.description} onChange={setL(i, 'description')} aria-label={`Description ${i + 1}`} /></td>
            <td className="num" style={{ width: 130 }}><input inputMode="decimal" value={l.debit} onChange={setL(i, 'debit')} aria-label={`Debit ${i + 1}`} /></td>
            <td className="num" style={{ width: 130 }}><input inputMode="decimal" value={l.credit} onChange={setL(i, 'credit')} aria-label={`Credit ${i + 1}`} /></td>
            <td>{lines.length > 2 && <button type="button" className="link" aria-label={`Remove line ${i + 1}`} onClick={() => setLines(ls => ls.filter((_, j) => j !== i))}>✕</button>}</td></tr>)}</tbody>
          <tfoot><tr><td colSpan={2} className="num">Totals</td><td className="num">{fmtCents(dr)}</td><td className="num">{fmtCents(cr)}</td><td /></tr></tfoot></table></div>
        <p role="status" className={balanced ? 'bal-ok' : 'bal-bad'}>{balanced ? 'Balanced ✓' : dr === cr ? 'Enter amounts' : `Out of balance by ${fmt(centsToStr(dr > cr ? dr - cr : cr - dr))}`}</p>
        <p className="muted">Receivables and payables (1100/2000) are posted by invoices, bills and payments only.</p>
        <button type="button" onClick={() => setLines(ls => [...ls, blank()])}>+ Add line</button>
        <ErrorBox error={act.error || carried} />
        {carried && !act.error && <p className="muted">Your draft was saved, but it was not posted.</p>}
        <div className="actions" style={{ marginTop: '1rem' }}><button className="primary" disabled={act.busy}>Save draft</button>
          {can('accountant') && <button type="button" disabled={act.busy || !balanced} onClick={save(true)}>Save &amp; post</button>}
          {id && <button type="button" className="danger" disabled={act.busy} onClick={() => window.confirm('Delete this draft?') && act.run(async () => { await api(`${T(tid)}/journals/${id}`, { method: 'DELETE' }); nav('/journals'); })}>Delete</button>}</div>
      </form>
    </Page>
  );
}
