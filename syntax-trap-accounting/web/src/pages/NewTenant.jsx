import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useTenant } from '../lib/tenant.jsx';
import { useAction, today } from '../lib/hooks.js';
import { ErrorBox, Field, Page } from '../components/ui.jsx';

export default function NewTenant() {
  const { firms, reload, select } = useTenant();
  const [sp] = useSearchParams(); const nav = useNavigate();
  const adminFirms = firms.filter(f => f.role !== 'firm_viewer');
  const [f, setF] = useState({
    name: '', tin: '', sector: 'services', gst_registered: true, gst_ggst: true, gst_tgst: false,
    filing_frequency: 'monthly', fiscal_year_start_month: 1, firm_id: sp.get('firm') ?? '', access_level: 'full', opening_date: today(),
  });
  const { busy, error, run } = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const submit = (e) => { e.preventDefault(); run(async () => {
    const t = await api('/tenants', { method: 'POST', body: {
      ...f, tin: f.tin || null, firm_id: f.firm_id || null, fiscal_year_start_month: Number(f.fiscal_year_start_month),
      gst_ggst: f.gst_registered && f.gst_ggst, gst_tgst: f.gst_registered && f.gst_tgst } });
    await reload(); select(t.id); nav('/');
  }); };
  return (
    <Page title="New company" narrow>
      <form onSubmit={submit} className="card">
        <Field label="Company name"><input required value={f.name} onChange={set('name')} /></Field>
        <Field label="TIN"><input value={f.tin} onChange={set('tin')} /></Field>
        <Field label="Chart of accounts" hint="Cloned from the sector template; you can add accounts later.">
          <select value={f.sector} onChange={set('sector')}><option value="services">Services</option><option value="retail">Retail &amp; trading</option><option value="fnb">Food &amp; beverage</option></select>
        </Field>
        <label><input type="checkbox" checked={f.gst_registered} onChange={set('gst_registered')} /> GST registered</label>
        {f.gst_registered && <div className="grid" style={{ marginTop: '.5rem' }}>
          <label><input type="checkbox" checked={f.gst_ggst} onChange={set('gst_ggst')} /> GGST (general)</label>
          <label><input type="checkbox" checked={f.gst_tgst} onChange={set('gst_tgst')} /> TGST (tourism)</label>
        </div>}
        <div className="grid" style={{ marginTop: '.9rem' }}>
          <Field label="Return frequency"><select value={f.filing_frequency} onChange={set('filing_frequency')}><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option></select></Field>
          <Field label="Financial year starts in month"><input type="number" min="1" max="12" value={f.fiscal_year_start_month} onChange={set('fiscal_year_start_month')} /></Field>
          <Field label="Books open from"><input type="date" value={f.opening_date} onChange={set('opening_date')} /></Field>
        </div>
        {adminFirms.length > 0 && <div className="grid">
          <Field label="Onboard under firm"><select value={f.firm_id} onChange={set('firm_id')}><option value="">— none (I own it) —</option>{adminFirms.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          {f.firm_id && <Field label="Firm access level" hint="full = accountant · review = view + lock · read = view">
            <select value={f.access_level} onChange={set('access_level')}><option value="full">Full</option><option value="review">Review</option><option value="read">Read</option></select></Field>}
        </div>}
        <ErrorBox error={error} />
        <button className="primary" disabled={busy}>{busy ? 'Creating…' : 'Create company'}</button>
      </form>
    </Page>
  );
}
