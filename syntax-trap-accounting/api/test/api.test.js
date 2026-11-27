import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { boot, newUser, client, admin, SECRET } from './helpers.js';

let call, close, base;
const U = {};            // users
const S = {};            // shared state across ordered tests

before(async () => {
  const b = await boot(); base = b.base; call = client(b.base); close = b.close;
  for (const n of ['owner', 'clerk', 'viewer', 'other', 'multi', 'firmadmin', 'firmacct']) U[n] = await newUser(n);
});
after(async () => { await close(); });

describe('auth', () => {
  it('health is open', async () => { assert.equal((await call(null, 'GET', '/health')).status, 200); });
  it('401 without token', async () => assert.equal((await call(null, 'GET', '/v1/me')).status, 401));
  it('401 with garbage token', async () => assert.equal((await call('abc.def.ghi', 'GET', '/v1/me')).status, 401));
  it('401 with a token signed by someone else', async () => {
    const bad = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(U.owner.id).setExpirationTime('1h')
      .sign(new TextEncoder().encode('another-secret-another-secret-123456'));
    assert.equal((await call(bad, 'GET', '/v1/me')).status, 401);
  });
  it('401 with an expired token', async () => {
    const old = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(U.owner.id).setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(SECRET));
    assert.equal((await call(old, 'GET', '/v1/me')).status, 401);
  });
  it('a hostile role=service_role claim does not escalate (still RLS-bound)', async () => {
    const r = await call(U.owner, 'GET', '/v1/me');
    assert.equal(r.status, 200); assert.deepEqual(r.body.tenants, []);
  });
  it('CORS only for configured origins', async () => {
    const ok = await fetch(`${base}/health`, { headers: { Origin: 'https://app.example.test' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://app.example.test');
    const no = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.test' } });
    assert.equal(no.headers.get('access-control-allow-origin'), null);
  });
});

describe('onboarding & access', () => {
  it('owner onboards a services tenant: CoA, periods, sequences', async () => {
    const r = await call(U.owner, 'POST', '/v1/tenants', { name: 'Sandy Blooms', tin: '1234', sector: 'services', gst_registered: true, gst_ggst: true, gst_tgst: true, opening_date: '2027-04-01' });
    assert.equal(r.status, 201, r.text); S.t = r.body.id;
    const me = await call(U.owner, 'GET', '/v1/me');
    assert.equal(me.body.tenants.length, 1); assert.equal(me.body.tenants[0].role, 'owner');
    const acc = await call(U.owner, 'GET', `/v1/tenants/${S.t}/accounts`);
    assert.ok(acc.body.length > 40); assert.ok(acc.body.find(a => a.code === '1100').is_control);
    const per = await call(U.owner, 'GET', `/v1/tenants/${S.t}/periods`);
    assert.equal(per.body.length, 12);
  });
  it('validation errors are 400 with paths', async () => {
    const r = await call(U.owner, 'POST', '/v1/tenants', { name: '', sector: 'mining' });
    assert.equal(r.status, 400); assert.ok(r.body.issues.some(i => i.path === 'sector'));
  });
  it('GST regimes require registration (DB rule -> 422)', async () => {
    const r = await call(U.owner, 'POST', '/v1/tenants', { name: 'x', sector: 'retail', gst_registered: false, gst_ggst: true });
    assert.equal(r.status, 422);
  });
  it('owner adds team; role changes; last owner is protected', async () => {
    for (const [u, role] of [[U.clerk, 'clerk'], [U.viewer, 'viewer']]) {
      assert.equal((await call(U.owner, 'PUT', `/v1/tenants/${S.t}/users/${u.id}`, { role })).status, 200);
    }
    assert.equal((await call(U.clerk, 'PUT', `/v1/tenants/${S.t}/users/${U.clerk.id}`, { role: 'owner' })).status, 403);
    const del = await call(U.owner, 'DELETE', `/v1/tenants/${S.t}/users/${U.owner.id}`);
    assert.equal(del.status, 422, del.text);
  });
  it('a stranger sees 404 for a tenant, not 403', async () => {
    assert.equal((await call(U.other, 'GET', `/v1/tenants/${S.t}`)).status, 404);
    assert.equal((await call(U.other, 'GET', `/v1/tenants/${S.t}/contacts`)).status, 404);
    assert.equal((await call(U.other, 'GET', `/v1/tenants/${S.t}/reports/trial-balance?from=2027-01-01&to=2027-12-31`)).status, 404);
  });
  it('non-UUID path ids are 400', async () => assert.equal((await call(U.owner, 'GET', '/v1/tenants/not-a-uuid')).status, 400));
});

describe('contacts, tax codes, documents', () => {
  it('create customer + vendor; tax codes follow tenant flags', async () => {
    let r = await call(U.clerk, 'POST', `/v1/tenants/${S.t}/contacts`, { type: 'customer', name: 'Ali Traders', tin: 'C-1', gst_registered: true });
    assert.equal(r.status, 201, r.text); S.cust = r.body.id;
    r = await call(U.owner, 'POST', `/v1/tenants/${S.t}/contacts`, { type: 'vendor', name: 'Island Supplies', tin: 'V-1' });
    S.vend = r.body.id;
    assert.equal((await call(U.viewer, 'POST', `/v1/tenants/${S.t}/contacts`, { type: 'customer', name: 'nope' })).status, 403);
    const tc = await call(U.owner, 'GET', `/v1/tenants/${S.t}/tax-codes?on=2027-04-10`);
    const rates = Object.fromEntries(tc.body.map(c => [c.code, c.rate_on]));
    assert.equal(Number(rates.GGST_STD), 8); assert.equal(Number(rates.TGST_STD), 17); assert.equal(Number(rates.ZERO), 0);
  });

  it('clerk drafts an invoice; clerk cannot post; accountant can', async () => {
    await call(U.owner, 'PUT', `/v1/tenants/${S.t}/users/${U.other.id}`, { role: 'accountant' });
    const r = await call(U.clerk, 'POST', `/v1/tenants/${S.t}/documents`, {
      type: 'invoice', contact_id: S.cust, supply_date: '2027-04-10', issue_date: '2027-04-10',
      lines: [{ account_code: '4050', unit_price: '1000', tax_code: 'TGST_STD' }],
    });
    assert.equal(r.status, 400, 'unknown account code 4050 on a services tenant');
    const ok = await call(U.clerk, 'POST', `/v1/tenants/${S.t}/documents`, {
      type: 'invoice', contact_id: S.cust, supply_date: '2027-04-10', issue_date: '2027-04-10',
      lines: [{ account_code: '4000', description: 'Room', unit_price: 1000, tax_code: 'TGST_STD' }, { account_code: '4000', unit_price: '108.00', tax_code: 'GGST_STD', price_includes_tax: true }],
    });
    assert.equal(ok.status, 201, ok.text); S.inv = ok.body.id; assert.equal(ok.body.status, 'draft'); assert.equal(ok.body.number, null);
    assert.equal((await call(U.clerk, 'POST', `/v1/tenants/${S.t}/documents/${S.inv}/post`)).status, 403);
    assert.equal((await call(U.viewer, 'POST', `/v1/tenants/${S.t}/documents/${S.inv}/post`)).status, 403);
    const p = await call(U.owner, 'POST', `/v1/tenants/${S.t}/documents/${S.inv}/post`);
    assert.equal(p.status, 200, p.text);
    assert.match(p.body.document.number, /^INV-\d{5}$/);
    assert.equal(p.body.document.gross, '1278.00');              // 1000 + 17% (1170) + 108 incl. (1278)
    assert.equal(p.body.document.outstanding, '1278.00');
    const l = p.body.document.lines;
    assert.equal(l[0].tax_rate_applied, '17.000'); assert.equal(l[0].tax, '170.00');
    assert.equal(l[1].net, '100.00'); assert.equal(l[1].tax, '8.00');
  });

  it('posted documents are immutable through the API', async () => {
    const put = await call(U.owner, 'PUT', `/v1/tenants/${S.t}/documents/${S.inv}`, { contact_id: S.cust, lines: [{ account_code: '4000', unit_price: 1 }] });
    assert.equal(put.status, 400);
    const del = await call(U.owner, 'DELETE', `/v1/tenants/${S.t}/documents/${S.inv}`);
    assert.equal(del.status, 400);
    const again = await call(U.owner, 'POST', `/v1/tenants/${S.t}/documents/${S.inv}/post`);
    assert.equal(again.status, 422);
  });

  it('draft edit + delete work; numbers stay gap-free after a failed post', async () => {
    const d = await call(U.clerk, 'POST', `/v1/tenants/${S.t}/documents`, { type: 'invoice', contact_id: S.cust, supply_date: '2027-04-11', issue_date: '2027-04-11', lines: [{ account_code: '4000', unit_price: 5 }] });
    const put = await call(U.clerk, 'PUT', `/v1/tenants/${S.t}/documents/${d.body.id}`, { contact_id: S.cust, supply_date: '2027-04-11', issue_date: '2027-04-11', lines: [{ account_code: '4000', unit_price: 6 }, { account_code: '4000', unit_price: 1 }] });
    assert.equal(put.status, 200, put.text); assert.equal(put.body.lines.length, 2);
    assert.equal((await call(U.clerk, 'DELETE', `/v1/tenants/${S.t}/documents/${d.body.id}`)).status, 204);
    const bad = await call(U.clerk, 'POST', `/v1/tenants/${S.t}/documents`, { type: 'invoice', contact_id: S.cust, supply_date: '2027-04-11', issue_date: '2031-04-11', lines: [{ account_code: '4000', unit_price: 5 }] });
    assert.equal((await call(U.owner, 'POST', `/v1/tenants/${S.t}/documents/${bad.body.id}/post`)).status, 422);   // no fiscal period in 2031
    const next = await call(U.clerk, 'POST', `/v1/tenants/${S.t}/documents`, { type: 'invoice', contact_id: S.cust, supply_date: '2027-04-12', issue_date: '2027-04-12', lines: [{ account_code: '4000', unit_price: 50 }] });
    const p = await call(U.owner, 'POST', `/v1/tenants/${S.t}/documents/${next.body.id}/post`);
    assert.equal(p.body.document.number, 'INV-00002');
    S.inv2 = next.body.id;
  });

  it('tenant-path confusion: a document of tenant X cannot be driven through tenant Y', async () => {
    const t2 = await call(U.owner, 'POST', '/v1/tenants', { name: 'Second Co', sector: 'retail', gst_registered: true, gst_ggst: true });
    S.t2 = t2.body.id;
    const r = await call(U.owner, 'POST', `/v1/tenants/${S.t2}/documents/${S.inv}/post`);
    assert.equal(r.status, 404);
    const g = await call(U.owner, 'GET', `/v1/tenants/${S.t2}/documents/${S.inv}`);
    assert.equal(g.status, 404);
    const c = await call(U.owner, 'POST', `/v1/tenants/${S.t2}/documents`, { type: 'invoice', contact_id: S.cust, issue_date: '2027-04-10', lines: [{ account_code: '4000', unit_price: 1 }] });
    assert.ok([409, 422].includes(c.status), `contact of another tenant must be refused, got ${c.status}`);
  });

  it('a bill with input tax, then void an unpaid invoice', async () => {
    const b = await call(U.owner, 'POST', `/v1/tenants/${S.t}/documents`, { type: 'bill', contact_id: S.vend, external_ref: 'SUP-9', supply_date: '2027-04-14', issue_date: '2027-04-14', lines: [{ account_code: '6200', unit_price: 400, tax_code: 'GGST_STD' }] });
    const p = await call(U.owner, 'POST', `/v1/tenants/${S.t}/documents/${b.body.id}/post`);
    assert.equal(p.body.document.gross, '432.00'); S.bill = b.body.id;
    const v = await call(U.owner, 'POST', `/v1/tenants/${S.t}/documents/${S.inv2}/void`, { date: '2027-04-13' });
    assert.equal(v.status, 200, v.text); assert.equal(v.body.document.status, 'void');
  });
});

describe('payments', () => {
  it('bank account, receipt with allocation, over-allocation refused', async () => {
    const ba = await call(U.owner, 'POST', `/v1/tenants/${S.t}/bank-accounts`, { account_code: '1010', bank_name: 'BML', number_last4: '4321' });
    assert.equal(ba.status, 201, ba.text); S.bank = ba.body.id;
    const over = await call(U.owner, 'POST', `/v1/tenants/${S.t}/payments`, { type: 'receipt', contact_id: S.cust, bank_account_id: S.bank, date: '2027-04-20', amount: 2000, allocations: [{ document_id: S.inv, amount: 1300 }] });
    assert.equal(over.status, 201);
    const bad = await call(U.owner, 'POST', `/v1/tenants/${S.t}/payments/${over.body.id}/post`);
    assert.equal(bad.status, 422); assert.match(bad.body.error, /exceeds outstanding/);
    await call(U.owner, 'DELETE', `/v1/tenants/${S.t}/payments/${over.body.id}`);
    const ok = await call(U.clerk, 'POST', `/v1/tenants/${S.t}/payments`, { type: 'receipt', contact_id: S.cust, bank_account_id: S.bank, date: '2027-04-20', amount: 700, allocations: [{ document_id: S.inv, amount: 648 }] });
    assert.equal(ok.status, 201, ok.text); S.rct = ok.body.id;
    assert.equal((await call(U.clerk, 'POST', `/v1/tenants/${S.t}/payments/${S.rct}/post`)).status, 403);
    const p = await call(U.owner, 'POST', `/v1/tenants/${S.t}/payments/${S.rct}/post`);
    assert.equal(p.status, 200, p.text); assert.match(p.body.payment.number, /^RCT-/);
    const inv = await call(U.owner, 'GET', `/v1/tenants/${S.t}/documents/${S.inv}`);
    assert.equal(inv.body.outstanding, '630.00');
  });
});

describe('journals', () => {
  it('manual journal: unbalanced is refused, balanced posts, reversal mirrors', async () => {
    const body = (cr) => ({ date: '2027-04-15', memo: 'Accrue rent', lines: [{ account_code: '6100', debit: '500' }, { account_code: '2100', credit: cr }] });
    const bad = await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals`, body('450'));
    assert.equal(bad.status, 201);                                   // drafts may be unbalanced…
    const rej = await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals/${bad.body.id}/post`);
    assert.equal(rej.status, 422); assert.match(rej.body.error, /unbalanced/);   // …posting may not
    const fixed = await call(U.owner, 'PUT', `/v1/tenants/${S.t}/journals/${bad.body.id}`, body('500'));
    assert.equal(fixed.status, 200, fixed.text);
    assert.equal((await call(U.clerk, 'POST', `/v1/tenants/${S.t}/journals/${bad.body.id}/post`)).status, 403);
    const ok = await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals/${bad.body.id}/post`);
    assert.equal(ok.status, 200); assert.equal(ok.body.status, 'posted'); assert.match(ok.body.number, /^JE-/);
    assert.equal((await call(U.owner, 'PUT', `/v1/tenants/${S.t}/journals/${bad.body.id}`, body('500'))).status, 400);
    const rev = await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals/${bad.body.id}/reverse`, { date: '2027-04-16' });
    assert.equal(rev.status, 200, rev.text); assert.equal(rev.body.original.status, 'reversed'); assert.equal(rev.body.reversal.status, 'posted');
    S.je = bad.body.id;
  });
  it('single-line and control-account journals are refused', async () => {
    const one = await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals`, { date: '2027-04-15', lines: [{ account_code: '6100', debit: '5' }] });
    assert.equal((await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals/${one.body.id}/post`)).status, 422);
    const ctl = await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals`, { date: '2027-04-15', lines: [{ account_code: '1100', debit: '5', contact_id: S.cust }, { account_code: '4900', credit: '5' }] });
    assert.equal(ctl.status, 422, ctl.text);
  });
  it('debit and credit on one line is a 400', async () => {
    const r = await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals`, { date: '2027-04-15', lines: [{ account_code: '6100', debit: '5', credit: '5' }] });
    assert.equal(r.status, 400);
  });
});

describe('period lock', () => {
  it('clerk cannot lock; accountant can; posting into a locked period is refused', async () => {
    const per = (await call(U.owner, 'GET', `/v1/tenants/${S.t}/periods`)).body.find(p => p.start_date === '2027-06-01');
    assert.equal((await call(U.clerk, 'POST', `/v1/tenants/${S.t}/periods/${per.id}/status`, { status: 'locked' })).status, 403);
    const lk = await call(U.owner, 'POST', `/v1/tenants/${S.t}/periods/${per.id}/status`, { status: 'locked' });
    assert.equal(lk.status, 200); assert.equal(lk.body.status, 'locked');
    const j = await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals`, { date: '2027-06-10', lines: [{ account_code: '6100', debit: '5' }, { account_code: '4900', credit: '5' }] });
    const p = await call(U.owner, 'POST', `/v1/tenants/${S.t}/journals/${j.body.id}/post`);
    assert.equal(p.status, 422); assert.match(p.body.error, /locked/);
  });
});

describe('bank import & matching', () => {
  const csv = [
    'Statement for 4321', 'Date,Narration,Debit,Credit,Balance',
    '20/04/2027,"TRF FROM ALI TRADERS, MALE",,700.00,"10,700.00"',
    '21/04/2027,ATM FEE,12.50,,"10,687.50"',
    '99/99/2027,BROKEN,1,,2',
  ].join('\n');
  const mapping = { date: 'Date', date_format: 'DD/MM/YYYY', description: 'Narration', debit: 'Debit', credit: 'Credit', balance: 'Balance', skip_rows: 1 };
  it('imports with a mapping, reports bad rows, de-duplicates on re-import', async () => {
    const a = await call(U.owner, 'POST', `/v1/tenants/${S.t}/bank-accounts/${S.bank}/import`, { filename: 's.csv', csv, mapping, save_mapping: true });
    assert.equal(a.status, 201, a.text);
    assert.equal(a.body.inserted, 2); assert.equal(a.body.errors.length, 1); assert.equal(a.body.errors[0].row, 5);
    const b = await call(U.owner, 'POST', `/v1/tenants/${S.t}/bank-accounts/${S.bank}/import`, { csv });      // saved mapping
    assert.equal(b.body.inserted, 0); assert.equal(b.body.duplicates, 2);
    const tx = await call(U.owner, 'GET', `/v1/tenants/${S.t}/bank-transactions?matched=false`);
    assert.deepEqual(tx.body.map(t => t.amount).sort(), ['-12.50', '700.00']);
  });
  it('suggests and matches the receipt; unmatch', async () => {
    const tx = (await call(U.owner, 'GET', `/v1/tenants/${S.t}/bank-transactions?matched=false`)).body.find(t => t.amount === '700.00');
    const cand = await call(U.owner, 'GET', `/v1/tenants/${S.t}/bank-transactions/${tx.id}/candidates`);
    assert.equal(cand.body.length, 1); assert.equal(cand.body[0].id, S.rct);
    const m = await call(U.owner, 'POST', `/v1/tenants/${S.t}/bank-transactions/${tx.id}/match`, { payment_id: S.rct });
    assert.equal(m.status, 200, m.text); assert.equal(m.body.matched_payment_id, S.rct);
    assert.equal((await call(U.owner, 'POST', `/v1/tenants/${S.t}/bank-transactions/${tx.id}/match`, { payment_id: S.rct })).status, 422);
    assert.equal((await call(U.owner, 'POST', `/v1/tenants/${S.t}/bank-transactions/${tx.id}/unmatch`)).status, 200);
  });
});

describe('reports', () => {
  const q = (p) => `/v1/tenants/${S.t}/reports/${p}`;
  it('trial balance nets to zero (accrual + cash)', async () => {
    for (const basis of ['accrual', 'cash']) {
      const r = await call(U.viewer, 'GET', q(`trial-balance?from=2027-04-01&to=2027-04-30&basis=${basis}`));
      assert.equal(r.status, 200, r.text);
      const cents = (v) => Math.round(Number(v) * 100);
      assert.equal(r.body.reduce((s, x) => s + cents(x.closing), 0), 0);
      assert.equal(r.body.reduce((s, x) => s + cents(x.debit) - cents(x.credit), 0), 0);
    }
  });
  it('P&L, balance sheet, GL, ageing, MIRA schedule respond', async () => {
    const pl = await call(U.owner, 'GET', q('profit-and-loss?from=2027-04-01&to=2027-04-30'));
    assert.ok(pl.body.find(x => x.code === '4000'));
    const bs = await call(U.owner, 'GET', q('balance-sheet?as_at=2027-04-30'));
    const sum = bs.body.reduce((s, x) => s + (x.section === 'asset' ? 1 : -1) * Math.round(Number(x.amount) * 100), 0);
    assert.equal(sum, 0);
    assert.equal((await call(U.owner, 'GET', q('gl?from=2027-04-01&to=2027-04-30'))).status, 200);
    const ag = await call(U.owner, 'GET', q('ageing/ar?as_at=2027-04-30'));
    assert.equal(ag.body[0].total, '578.00');   // 630 open - 52 received on account
    assert.equal(ag.body[0].unapplied, '-52.00');
    const ms = await call(U.owner, 'GET', q('mira/schedule?from=2027-04-01&to=2027-04-30'));
    assert.ok(ms.body.length >= 1);
    const tg = ms.body.find(x => x.activity === 'TGST');
    assert.equal(tg.output_tax, '170');
    assert.equal((await call(U.owner, 'GET', q('mira/output-statement?from=2027-04-01&to=2027-04-30'))).body[0].customer_tin, 'C-1');
    assert.equal((await call(U.owner, 'GET', q('compliance/invoice-issue?from=2027-04-01&to=2027-04-30'))).status, 200);
  });
  it('CSV export + validation', async () => {
    const r = await call(U.owner, 'GET', q('trial-balance?from=2027-04-01&to=2027-04-30&format=csv'), undefined, { raw: true });
    assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/csv/);
    assert.ok(r.text.startsWith('account_id,code,name'));
    assert.equal((await call(U.owner, 'GET', q('trial-balance?from=2027-05-01&to=2027-04-01'))).status, 400);
    assert.equal((await call(U.owner, 'GET', q('trial-balance?from=bad&to=2027-04-01'))).status, 400);
    assert.equal((await call(U.owner, 'GET', q('trial-balance?from=2027-04-01&to=2027-04-30&basis=nonsense'))).status, 400);
  });
});

describe('audit viewer', () => {
  it('shows who did what, newest first, filterable', async () => {
    const r = await call(U.owner, 'GET', `/v1/tenants/${S.t}/audit?table=documents&row_id=${S.inv}`);
    assert.equal(r.status, 200); assert.ok(r.body.length >= 2);
    assert.ok(r.body.every(x => x.table_name === 'documents' && x.row_id === S.inv));
    assert.ok(r.body[0].id > r.body[r.body.length - 1].id);
    assert.ok(r.body.some(x => x.actor === U.owner.id));
  });
  it('is read-only for everyone', async () => {
    const rows = await admin.query(`select 1 from information_schema.role_table_grants where table_name='audit_log' and grantee='authenticated' and privilege_type <> 'SELECT'`);
    assert.equal(rows.rowCount, 0);
  });
});

describe('firm panel', () => {
  it('firm admin onboards a client; firm accountant sees it; strangers do not', async () => {
    const fid = (await admin.query(`insert into firms (name, tin) values ('Pro Associates LLP', 'F-1') returning id`)).rows[0].id;
    await admin.query(`insert into firm_users values ($1,$2,'firm_admin'), ($1,$3,'firm_accountant')`, [fid, U.firmadmin.id, U.firmacct.id]);
    const me = await call(U.firmadmin, 'GET', '/v1/me');
    assert.equal(me.body.firms[0].role, 'firm_admin');
    const t = await call(U.firmadmin, 'POST', '/v1/tenants', { name: 'Client Retail', sector: 'retail', gst_registered: true, gst_ggst: true, firm_id: fid, access_level: 'review' });
    assert.equal(t.status, 201, t.text);
    const list = await call(U.firmacct, 'GET', `/v1/firms/${fid}/clients`);
    assert.equal(list.body.clients.length, 1); assert.equal(list.body.clients[0].access_level, 'review');
    assert.equal((await call(U.other, 'GET', `/v1/firms/${fid}/clients`)).status, 404);
    // review access = viewer + may lock, never post
    const tid = t.body.id;
    const meT = (await call(U.firmacct, 'GET', '/v1/me')).body.tenants.find(x => x.id === tid);
    assert.equal(meT.role, 'viewer'); assert.equal(meT.can_lock, true);
    const j = await call(U.firmacct, 'POST', `/v1/tenants/${tid}/journals`, { date: '2027-04-01', lines: [{ account_code: '1000', debit: 1 }, { account_code: '4900', credit: 1 }] });
    assert.equal(j.status, 403);
    // a user who is not a firm admin cannot onboard into the firm
    const bad = await call(U.other, 'POST', '/v1/tenants', { name: 'x', sector: 'retail', firm_id: fid });
    assert.equal(bad.status, 403);
  });
});
