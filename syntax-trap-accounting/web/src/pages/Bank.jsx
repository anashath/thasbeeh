import { useState } from 'react';
import { api, T } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useAction, useLoad } from '../lib/hooks.js';
import { ErrorBox, Field, Loading, Page, Table } from '../components/ui.jsx';

const DEFAULT_MAP = { date: 'Date', date_format: 'DD/MM/YYYY', description: 'Description', amount: 'Amount', debit: '', credit: '', balance: '', skip_rows: 0 };

export default function Bank() {
  const { tenant, can } = useTenant(); const tid = tenant.id;
  const banks = useLoad(() => api(`${T(tid)}/bank-accounts`), [tid]);
  const [sel, setSel] = useState('');
  const bank = banks.data?.find(b => b.id === sel) ?? banks.data?.[0];
  const [show, setShow] = useState('unmatched');
  const txns = useLoad(async () => bank ? api(`${T(tid)}/bank-transactions`, { query: { bank_account_id: bank.id, matched: show === 'unmatched' ? 'false' : 'true', limit: 300 } }) : [], [tid, bank?.id, show]);
  const act = useAction();
  const [cands, setCands] = useState(null);    // { txn, list }
  const [imp, setImp] = useState(null);        // { csv, mapping, filename, result }
  const [newBank, setNewBank] = useState(null);

  if (banks.loading) return <Loading />;
  const reloadAll = () => { banks.reload(); txns.reload(); };
  const openCands = (t) => act.run(async () => setCands({ txn: t, list: await api(`${T(tid)}/bank-transactions/${t.id}/candidates`) }));
  const match = (t, paymentId) => act.run(async () => { await api(`${T(tid)}/bank-transactions/${t.id}/match`, { method: 'POST', body: { payment_id: paymentId } }); setCands(null); reloadAll(); });
  const unmatch = (t) => act.run(async () => { await api(`${T(tid)}/bank-transactions/${t.id}/unmatch`, { method: 'POST' }); reloadAll(); });
  const readFile = async (e) => { const f = e.target.files[0]; if (!f) return; setImp({ csv: await f.text(), filename: f.name, mapping: { ...DEFAULT_MAP, ...(bank?.csv_mapping ?? {}) }, useSaved: !!bank?.csv_mapping, save: true, result: null }); };
  const doImport = (e) => { e.preventDefault(); act.run(async () => {
    const m = imp.mapping; const clean = { date: m.date, date_format: m.date_format, description: m.description, skip_rows: Number(m.skip_rows) || 0, delimiter: m.delimiter || ',', ...(m.balance ? { balance: m.balance } : {}), ...(m.amount ? { amount: m.amount } : { debit: m.debit, credit: m.credit }) };
    const result = await api(`${T(tid)}/bank-accounts/${bank.id}/import`, { method: 'POST', body: { filename: imp.filename, csv: imp.csv, ...(imp.useSaved ? {} : { mapping: clean, save_mapping: imp.save }) } });
    setImp({ ...imp, result }); reloadAll();
  }); };
  const setM = (k) => (e) => setImp({ ...imp, mapping: { ...imp.mapping, [k]: e.target.value } });
  const addBank = (e) => { e.preventDefault(); act.run(async () => { await api(`${T(tid)}/bank-accounts`, { method: 'POST', body: { account_code: newBank.account_code, bank_name: newBank.bank_name, currency: newBank.currency, number_last4: newBank.number_last4 || null } }); setNewBank(null); banks.reload(); }); };

  return (
    <Page title="Bank" actions={can('accountant') && <button onClick={() => setNewBank({ bank_name: '', account_code: '1010', currency: 'MVR', number_last4: '' })}>Add bank account</button>}>
      <ErrorBox error={banks.error || txns.error || act.error} />
      {newBank && <form className="card" onSubmit={addBank} style={{ marginBottom: '1rem' }}><div className="grid">
        <Field label="Bank"><input required value={newBank.bank_name} onChange={e => setNewBank({ ...newBank, bank_name: e.target.value })} placeholder="BML, MIB…" /></Field>
        <Field label="Ledger account code" hint="1010 MVR · 1020 USD"><input required value={newBank.account_code} onChange={e => setNewBank({ ...newBank, account_code: e.target.value })} /></Field>
        <Field label="Currency"><select value={newBank.currency} onChange={e => setNewBank({ ...newBank, currency: e.target.value })}><option>MVR</option><option>USD</option></select></Field>
        <Field label="Last 4 digits"><input maxLength={4} value={newBank.number_last4} onChange={e => setNewBank({ ...newBank, number_last4: e.target.value })} /></Field></div>
        <div className="actions"><button className="primary" disabled={act.busy}>Add</button><button type="button" onClick={() => setNewBank(null)}>Cancel</button></div></form>}
      {!banks.data?.length ? <p className="empty">No bank accounts yet.</p> : <>
        <div className="filters">
          <Field label="Account"><select value={bank?.id ?? ''} onChange={e => { setSel(e.target.value); setCands(null); setImp(null); }}>{banks.data.map(b => <option key={b.id} value={b.id}>{b.bank_name} {b.number_last4 ? `…${b.number_last4}` : ''} ({b.currency}) — {b.unmatched} to match</option>)}</select></Field>
          <Field label="Show"><select value={show} onChange={e => setShow(e.target.value)}><option value="unmatched">To match</option><option value="matched">Matched</option></select></Field>
          {can('clerk') && <Field label="Import statement (CSV)"><input type="file" accept=".csv,text/csv" onChange={readFile} /></Field>}
        </div>
        {imp && <form className="card" onSubmit={doImport} style={{ marginBottom: '1rem' }}>
          <strong>{imp.filename}</strong>
          {bank.csv_mapping && <label style={{ display: 'block', margin: '.5rem 0' }}><input type="checkbox" checked={imp.useSaved} onChange={e => setImp({ ...imp, useSaved: e.target.checked })} /> Use this account's saved column mapping</label>}
          {!imp.useSaved && <><p className="muted">Type the column headings exactly as in the file's header row.</p>
            <div className="grid">
              <Field label="Date column"><input required value={imp.mapping.date} onChange={setM('date')} /></Field>
              <Field label="Date format"><select value={imp.mapping.date_format} onChange={setM('date_format')}>{['DD/MM/YYYY', 'YYYY-MM-DD', 'MM/DD/YYYY', 'DD-MM-YYYY', 'DD-MMM-YYYY'].map(f => <option key={f}>{f}</option>)}</select></Field>
              <Field label="Description column"><input required value={imp.mapping.description} onChange={setM('description')} /></Field>
              <Field label="Amount column (signed)" hint="or use Debit + Credit"><input value={imp.mapping.amount} onChange={setM('amount')} /></Field>
              <Field label="Debit column (out)"><input value={imp.mapping.debit} onChange={setM('debit')} /></Field>
              <Field label="Credit column (in)"><input value={imp.mapping.credit} onChange={setM('credit')} /></Field>
              <Field label="Balance column"><input value={imp.mapping.balance} onChange={setM('balance')} /></Field>
              <Field label="Junk rows above header"><input type="number" min="0" value={imp.mapping.skip_rows} onChange={setM('skip_rows')} /></Field></div>
            <label><input type="checkbox" checked={imp.save} onChange={e => setImp({ ...imp, save: e.target.checked })} /> Remember this mapping for the account</label></>}
          {imp.result && <p className="ok">Imported {imp.result.inserted} new, {imp.result.duplicates} already present{imp.result.errors.length ? `, ${imp.result.errors.length} unreadable (rows ${imp.result.errors.map(e => e.row).join(', ')})` : ''}.</p>}
          <div className="actions" style={{ marginTop: '.6rem' }}><button className="primary" disabled={act.busy}>Import</button><button type="button" onClick={() => setImp(null)}>Close</button></div></form>}
        {cands && <div className="card" style={{ marginBottom: '1rem' }}><strong>Match {cands.txn.date} · {cands.txn.description} · {cands.txn.amount}</strong>
          {!cands.list.length ? <p className="muted">No posted payment with exactly this amount on this account. Post the receipt/payment first, or match a journal line via the API.</p> :
            <Table rows={cands.list} cols={[{ key: 'number', label: 'No.' }, { key: 'date', label: 'Date' }, { key: 'contact_name', label: 'Contact' }, { key: 'amount', label: 'Amount', num: true }, { key: 'a', label: '', render: c => <button className="primary" disabled={act.busy} onClick={() => match(cands.txn, c.id)}>Match</button> }]} />}
          <button className="link" onClick={() => setCands(null)}>close</button></div>}
        {txns.loading ? <Loading /> : <Table rows={txns.data} empty={show === 'unmatched' ? 'Everything is matched. 🎉' : 'Nothing matched yet.'} cols={[
          { key: 'date', label: 'Date' }, { key: 'description', label: 'Description' }, { key: 'amount', label: 'Amount', num: true }, { key: 'running_balance', label: 'Balance', num: true },
          ...(can('clerk') ? [{ key: 'a', label: '', render: t => show === 'unmatched' ? <button onClick={() => openCands(t)}>Match…</button> : <button className="link" onClick={() => unmatch(t)}>unmatch</button> }] : [])]} />}
      </>}
    </Page>
  );
}
