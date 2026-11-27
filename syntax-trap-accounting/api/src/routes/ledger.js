import { Router } from 'express';
import { z } from 'zod';
import {
  route, parse, uuid, isoDate, money, posMoney, currency, created, noContent, page,
  requireTenant, requireRow, accountId, taxCodeId, rows, one,
} from '../http.js';
import { notFound, badRequest } from '../errors.js';

const str = z.string().max(500);

// ------------------------------------------------------------------ documents
const docLine = z.object({
  account_id: uuid.optional(), account_code: z.string().optional(),
  description: str.nullish(),
  qty: money.default('1'), unit_price: money,
  tax_code: z.string().nullish(),
  price_includes_tax: z.boolean().default(false),
  tax_recoverable: z.boolean().default(true),
}).refine(l => l.account_id || l.account_code, { message: 'account_id or account_code required' });

const docBody = z.object({
  contact_id: uuid,
  supply_date: isoDate.nullish(), issue_date: isoDate.nullish(), due_date: isoDate.nullish(),
  currency: currency.default('MVR'), fx_rate: money.default('1'),
  related_document_id: uuid.nullish(), external_ref: str.nullish(), memo: str.nullish(),
  lines: z.array(docLine).min(1).max(500),
});
const docCreate = docBody.extend({ type: z.enum(['invoice', 'credit_note', 'bill', 'debit_note']) });

async function writeDocLines(c, tid, docId, lines) {
  let n = 0;
  for (const l of lines) {
    n += 1;
    await c.query(
      `insert into document_lines (document_id, tenant_id, line_no, account_id, description, qty, unit_price,
                                   tax_code_id, price_includes_tax, tax_recoverable)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [docId, tid, n, await accountId(c, tid, l), l.description ?? null, l.qty, l.unit_price,
       await taxCodeId(c, tid, l.tax_code), l.price_includes_tax, l.tax_recoverable]);
  }
}

async function getDocument(c, tid, id) {
  const d = await one(c, `
    select d.*, ct.name as contact_name, ct.tin as contact_tin,
           document_gross(d.id) as gross,
           case when d.status = 'posted' and d.type in ('invoice','bill') then document_outstanding(d.id) end as outstanding,
           je.number as journal_number
      from documents d join contacts ct on ct.id = d.contact_id
      left join journal_entries je on je.id = d.journal_entry_id
     where d.id = $1 and d.tenant_id = $2`, [id, tid]);
  if (!d) throw notFound('document');
  d.lines = await rows(c, `
    select dl.*, a.code as account_code, a.name as account_name, tc.code as tax_code
      from document_lines dl join accounts a on a.id = dl.account_id
      left join tax_codes tc on tc.id = dl.tax_code_id
     where dl.document_id = $1 order by dl.line_no`, [id]);
  return d;
}

// ------------------------------------------------------------------ payments
const payBody = z.object({
  contact_id: uuid, bank_account_id: uuid, date: isoDate, amount: posMoney,
  currency: currency.default('MVR'), fx_rate: money.default('1'), memo: str.nullish(),
  allocations: z.array(z.object({ document_id: uuid, amount: posMoney })).max(200).default([]),
});
async function writeAllocations(c, tid, payId, allocs) {
  for (const a of allocs) {
    await c.query(`insert into payment_allocations (payment_id, tenant_id, document_id, amount) values ($1,$2,$3,$4)`,
      [payId, tid, a.document_id, a.amount]);
  }
}
async function getPayment(c, tid, id) {
  const p = await one(c, `select p.*, ct.name as contact_name, je.number as journal_number
      from payments p left join contacts ct on ct.id = p.contact_id
      left join journal_entries je on je.id = p.journal_entry_id
     where p.id = $1 and p.tenant_id = $2`, [id, tid]);
  if (!p) throw notFound('payment');
  p.allocations = await rows(c, `select pa.id, pa.document_id, d.number as document_number, pa.amount
      from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = $1 order by d.number`, [id]);
  return p;
}

// ------------------------------------------------------------------ journals
const jLine = z.object({
  account_id: uuid.optional(), account_code: z.string().optional(),
  contact_id: uuid.nullish(), description: str.nullish(),
  debit: money.default('0'), credit: money.default('0'),
  currency: currency.optional(), fx_rate: money.optional(), amount_fx: money.optional(),
  tax_code: z.string().nullish(),
}).refine(l => l.account_id || l.account_code, { message: 'account_id or account_code required' })
  .refine(l => (Number(l.debit) > 0) !== (Number(l.credit) > 0), { message: 'a line has either a debit or a credit, not both/neither' });
const jBody = z.object({ date: isoDate, memo: str.nullish(), lines: z.array(jLine).min(1).max(1000) });

async function writeJournalLines(c, tid, entryId, lines) {
  let n = 0;
  for (const l of lines) {
    n += 1;
    await c.query(
      `insert into journal_lines (entry_id, tenant_id, line_no, account_id, contact_id, debit, credit,
                                  currency, fx_rate, amount_fx, tax_code_id, description)
       values ($1,$2,$3,$4,$5,$6,$7, coalesce($8, (select base_currency from tenants where id = $2)), coalesce($9::numeric, 1), $10, $11, $12)`,
      [entryId, tid, n, await accountId(c, tid, l), l.contact_id ?? null, l.debit, l.credit,
       l.currency ?? null, l.fx_rate ?? null, l.amount_fx ?? null, await taxCodeId(c, tid, l.tax_code), l.description ?? null]);
  }
}
async function getJournal(c, tid, id) {
  const e = await one(c, `select * from journal_entries where id = $1 and tenant_id = $2`, [id, tid]);
  if (!e) throw notFound('journal entry');
  e.lines = await rows(c, `select jl.*, a.code as account_code, a.name as account_name
      from journal_lines jl join accounts a on a.id = jl.account_id where jl.entry_id = $1 order by jl.line_no`, [id]);
  return e;
}

export function ledgerRoutes(pool) {
  const r = Router();
  const T = '/tenants/:tid';

  // =============================================================== documents
  r.get(`${T}/documents`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const { limit, offset } = page(req);
    const p = [req.params.tid]; let w = 'd.tenant_id = $1';
    for (const [q, col, op] of [['type', 'd.type', '='], ['status', 'd.status', '='], ['contact_id', 'd.contact_id', '='],
                                ['from', 'd.issue_date', '>='], ['to', 'd.issue_date', '<=']]) {
      if (req.query[q]) { p.push(req.query[q]); w += ` and ${col} ${op} $${p.length}`; }
    }
    return rows(c, `select d.id, d.type, d.number, d.external_ref, d.status, d.contact_id, ct.name as contact_name,
             d.supply_date, d.issue_date, d.due_date, d.currency, d.fx_rate, d.related_document_id,
             document_gross(d.id) as gross,
             case when d.status = 'posted' and d.type in ('invoice','bill') then document_outstanding(d.id) end as outstanding
        from documents d join contacts ct on ct.id = d.contact_id
       where ${w} order by d.issue_date desc nulls first, d.number desc nulls first limit ${limit} offset ${offset}`, p);
  }));

  r.post(`${T}/documents`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const b = parse(docCreate, req.body);
    const d = await one(c, `insert into documents (tenant_id, type, contact_id, supply_date, issue_date, due_date, currency, fx_rate,
                                                   related_document_id, external_ref, memo)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [req.params.tid, b.type, b.contact_id, b.supply_date ?? null, b.issue_date ?? null, b.due_date ?? null, b.currency, b.fx_rate,
       b.related_document_id ?? null, b.external_ref ?? null, b.memo ?? null]);
    await writeDocLines(c, req.params.tid, d.id, b.lines);
    return created(await getDocument(c, req.params.tid, d.id));
  }));

  r.get(`${T}/documents/:id`, route(pool, async ({ c, req }) => getDocument(c, req.params.tid, req.params.id)));

  r.put(`${T}/documents/:id`, route(pool, async ({ c, req }) => {      // drafts only (RLS + trigger enforce it)
    await requireRow(c, 'documents', req.params.id, req.params.tid, 'document');
    const b = parse(docBody, req.body);
    const u = await c.query(`update documents set contact_id=$3, supply_date=$4, issue_date=$5, due_date=$6, currency=$7, fx_rate=$8,
                                    related_document_id=$9, external_ref=$10, memo=$11
                              where id=$1 and tenant_id=$2`,
      [req.params.id, req.params.tid, b.contact_id, b.supply_date ?? null, b.issue_date ?? null, b.due_date ?? null, b.currency, b.fx_rate,
       b.related_document_id ?? null, b.external_ref ?? null, b.memo ?? null]);
    if (!u.rowCount) throw badRequest('only draft documents can be edited');
    await c.query(`delete from document_lines where document_id = $1`, [req.params.id]);
    await writeDocLines(c, req.params.tid, req.params.id, b.lines);
    return getDocument(c, req.params.tid, req.params.id);
  }));

  r.delete(`${T}/documents/:id`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'documents', req.params.id, req.params.tid, 'document');
    const out = await c.query(`delete from documents where id = $1 and tenant_id = $2`, [req.params.id, req.params.tid]);
    if (!out.rowCount) throw badRequest('only draft documents can be deleted; void or issue a credit note instead');
    return noContent();
  }));

  r.post(`${T}/documents/:id/post`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'documents', req.params.id, req.params.tid, 'document');
    const { entry } = await one(c, `select post_document($1) as entry`, [req.params.id]);
    return { journal_entry_id: entry, document: await getDocument(c, req.params.tid, req.params.id) };
  }));

  r.post(`${T}/documents/:id/void`, route(pool, async ({ c, req }) => {      // = reverse the document's journal entry
    const { date } = parse(z.object({ date: isoDate.optional() }), req.body ?? {});
    const d = await one(c, `select journal_entry_id from documents where id = $1 and tenant_id = $2 and status = 'posted'`, [req.params.id, req.params.tid]);
    if (!d) throw notFound('posted document');
    const { rev } = await one(c, `select reverse_entry($1, coalesce($2::date, current_date)) as rev`, [d.journal_entry_id, date ?? null]);
    return { reversal_entry_id: rev, document: await getDocument(c, req.params.tid, req.params.id) };
  }));

  // =============================================================== payments
  r.get(`${T}/payments`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const { limit, offset } = page(req);
    const p = [req.params.tid]; let w = 'p.tenant_id = $1';
    for (const [q, col, op] of [['type', 'p.type', '='], ['status', 'p.status', '='], ['contact_id', 'p.contact_id', '='],
                                ['from', 'p.date', '>='], ['to', 'p.date', '<=']]) {
      if (req.query[q]) { p.push(req.query[q]); w += ` and ${col} ${op} $${p.length}`; }
    }
    return rows(c, `select p.*, ct.name as contact_name,
             p.amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0) as unallocated
        from payments p left join contacts ct on ct.id = p.contact_id
       where ${w} order by p.date desc, p.number desc nulls first limit ${limit} offset ${offset}`, p);
  }));
  r.post(`${T}/payments`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const b = parse(payBody.extend({ type: z.enum(['receipt', 'payment']) }), req.body);
    const p = await one(c, `insert into payments (tenant_id, type, contact_id, bank_account_id, date, amount, currency, fx_rate, memo)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [req.params.tid, b.type, b.contact_id, b.bank_account_id, b.date, b.amount, b.currency, b.fx_rate, b.memo ?? null]);
    await writeAllocations(c, req.params.tid, p.id, b.allocations);
    return created(await getPayment(c, req.params.tid, p.id));
  }));
  r.get(`${T}/payments/:id`, route(pool, async ({ c, req }) => getPayment(c, req.params.tid, req.params.id)));
  r.put(`${T}/payments/:id`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'payments', req.params.id, req.params.tid, 'payment');
    const b = parse(payBody, req.body);
    const u = await c.query(`update payments set contact_id=$3, bank_account_id=$4, date=$5, amount=$6, currency=$7, fx_rate=$8, memo=$9
                              where id=$1 and tenant_id=$2`,
      [req.params.id, req.params.tid, b.contact_id, b.bank_account_id, b.date, b.amount, b.currency, b.fx_rate, b.memo ?? null]);
    if (!u.rowCount) throw badRequest('only draft payments can be edited');
    await c.query(`delete from payment_allocations where payment_id = $1`, [req.params.id]);
    await writeAllocations(c, req.params.tid, req.params.id, b.allocations);
    return getPayment(c, req.params.tid, req.params.id);
  }));
  r.delete(`${T}/payments/:id`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'payments', req.params.id, req.params.tid, 'payment');
    const out = await c.query(`delete from payments where id = $1 and tenant_id = $2`, [req.params.id, req.params.tid]);
    if (!out.rowCount) throw badRequest('only draft payments can be deleted; reverse it instead');
    return noContent();
  }));
  r.post(`${T}/payments/:id/post`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'payments', req.params.id, req.params.tid, 'payment');
    const { entry } = await one(c, `select post_payment($1) as entry`, [req.params.id]);
    return { journal_entry_id: entry, payment: await getPayment(c, req.params.tid, req.params.id) };
  }));
  r.post(`${T}/payments/:id/void`, route(pool, async ({ c, req }) => {
    const { date } = parse(z.object({ date: isoDate.optional() }), req.body ?? {});
    const p = await one(c, `select journal_entry_id from payments where id = $1 and tenant_id = $2 and status = 'posted'`, [req.params.id, req.params.tid]);
    if (!p) throw notFound('posted payment');
    const { rev } = await one(c, `select reverse_entry($1, coalesce($2::date, current_date)) as rev`, [p.journal_entry_id, date ?? null]);
    return { reversal_entry_id: rev, payment: await getPayment(c, req.params.tid, req.params.id) };
  }));

  // =============================================================== manual journals
  r.get(`${T}/journals`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const { limit, offset } = page(req);
    const p = [req.params.tid]; let w = 'e.tenant_id = $1';
    for (const [q, col, op] of [['status', 'e.status', '='], ['source', 'e.source', '='], ['from', 'e.date', '>='], ['to', 'e.date', '<=']]) {
      if (req.query[q]) { p.push(req.query[q]); w += ` and ${col} ${op} $${p.length}`; }
    }
    return rows(c, `select e.*, (select sum(debit) from journal_lines where entry_id = e.id) as total
        from journal_entries e where ${w} order by e.date desc, e.number desc nulls first limit ${limit} offset ${offset}`, p);
  }));
  r.post(`${T}/journals`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const b = parse(jBody, req.body);
    const e = await one(c, `insert into journal_entries (tenant_id, date, memo) values ($1,$2,$3) returning id`, [req.params.tid, b.date, b.memo ?? null]);
    await writeJournalLines(c, req.params.tid, e.id, b.lines);
    return created(await getJournal(c, req.params.tid, e.id));
  }));
  r.get(`${T}/journals/:id`, route(pool, async ({ c, req }) => getJournal(c, req.params.tid, req.params.id)));
  r.put(`${T}/journals/:id`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'journal_entries', req.params.id, req.params.tid, 'journal entry');
    const b = parse(jBody, req.body);
    const u = await c.query(`update journal_entries set date = $3, memo = $4 where id = $1 and tenant_id = $2`,
      [req.params.id, req.params.tid, b.date, b.memo ?? null]);
    if (!u.rowCount) throw badRequest('only draft manual journals can be edited');
    await c.query(`delete from journal_lines where entry_id = $1`, [req.params.id]);
    await writeJournalLines(c, req.params.tid, req.params.id, b.lines);
    return getJournal(c, req.params.tid, req.params.id);
  }));
  r.delete(`${T}/journals/:id`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'journal_entries', req.params.id, req.params.tid, 'journal entry');
    const out = await c.query(`delete from journal_entries where id = $1 and tenant_id = $2`, [req.params.id, req.params.tid]);
    if (!out.rowCount) throw badRequest('only draft manual journals can be deleted; reverse a posted one instead');
    return noContent();
  }));
  r.post(`${T}/journals/:id/post`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'journal_entries', req.params.id, req.params.tid, 'journal entry');
    await c.query(`select post_journal_entry($1)`, [req.params.id]);
    return getJournal(c, req.params.tid, req.params.id);
  }));
  r.post(`${T}/journals/:id/reverse`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'journal_entries', req.params.id, req.params.tid, 'journal entry');
    const { date } = parse(z.object({ date: isoDate.optional() }), req.body ?? {});
    const { rev } = await one(c, `select reverse_entry($1, coalesce($2::date, current_date)) as rev`, [req.params.id, date ?? null]);
    return { reversal_entry_id: rev, reversal: await getJournal(c, req.params.tid, rev), original: await getJournal(c, req.params.tid, req.params.id) };
  }));

  return r;
}
