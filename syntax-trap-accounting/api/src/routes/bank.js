import { Router } from 'express';
import { z } from 'zod';
import { route, parse, uuid, isoDate, money, currency, created, page, requireTenant, requireRow, accountId, rows, one } from '../http.js';
import { notFound, badRequest } from '../errors.js';
import { mappingSchema, mapStatement } from '../csv.js';

export function bankRoutes(pool) {
  const r = Router();
  const T = '/tenants/:tid';

  r.get(`${T}/bank-accounts`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    return rows(c, `select ba.*, a.code as account_code, a.name as account_name,
             (select count(*) from bank_transactions bt where bt.bank_account_id = ba.id
                and bt.matched_payment_id is null and bt.matched_journal_line_id is null)::int as unmatched
        from bank_accounts ba join accounts a on a.id = ba.account_id where ba.tenant_id = $1 order by ba.bank_name`, [req.params.tid]);
  }));
  r.post(`${T}/bank-accounts`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const b = parse(z.object({
      account_id: uuid.optional(), account_code: z.string().optional(), bank_name: z.string().min(1),
      currency: currency.default('MVR'), number_last4: z.string().max(4).nullish(), csv_mapping: mappingSchema.nullish(),
    }), req.body);
    const acc = await accountId(c, req.params.tid, b);
    return created(await one(c, `insert into bank_accounts (tenant_id, account_id, bank_name, currency, number_last4, csv_mapping)
        values ($1,$2,$3,$4,$5,$6) returning *`, [req.params.tid, acc, b.bank_name, b.currency, b.number_last4 ?? null, b.csv_mapping ?? null]));
  }));
  r.put(`${T}/bank-accounts/:id/csv-mapping`, route(pool, async ({ c, req }) => {
    const m = parse(mappingSchema, req.body);
    const out = await one(c, `update bank_accounts set csv_mapping = $3 where id = $1 and tenant_id = $2 returning *`, [req.params.id, req.params.tid, m]);
    if (!out) throw notFound('bank account');
    return out;
  }));

  // Import: either `csv` text + mapping (body, or the account's saved mapping) or pre-parsed `rows`.
  r.post(`${T}/bank-accounts/:id/import`, route(pool, async ({ c, req }) => {
    const ba = await one(c, `select * from bank_accounts where id = $1 and tenant_id = $2`, [req.params.id, req.params.tid]);
    if (!ba) throw notFound('bank account');
    const b = parse(z.object({
      filename: z.string().max(255).nullish(), csv: z.string().max(5_000_000).optional(),
      mapping: mappingSchema.optional(), save_mapping: z.boolean().default(false),
      rows: z.array(z.object({ date: isoDate, description: z.string().max(500).default(''), amount: money, running_balance: money.nullish() })).max(20000).optional(),
    }).refine(x => x.csv || x.rows, { message: 'give csv or rows' }), req.body);

    let parsed = b.rows ?? null, errors = [];
    if (!parsed) {
      const mapping = b.mapping ?? (ba.csv_mapping ? mappingSchema.parse(ba.csv_mapping) : null);
      if (!mapping) throw badRequest('no column mapping: send `mapping` or save one on the bank account');
      try { ({ rows: parsed, errors } = mapStatement(b.csv, mapping)); } catch (e) { throw badRequest(e.message); }
      if (b.save_mapping && b.mapping) await c.query(`update bank_accounts set csv_mapping = $2 where id = $1`, [ba.id, b.mapping]);
    }
    if (!parsed.length) { const e = badRequest('no importable rows'); e.details = errors; throw e; }

    const batch = await one(c, `insert into bank_import_batches (tenant_id, bank_account_id, filename, imported_by)
        values ($1,$2,$3, auth.uid()) returning id`, [req.params.tid, ba.id, b.filename ?? null]);
    let inserted = 0;
    for (const x of parsed) {
      const res = await c.query(`insert into bank_transactions (tenant_id, bank_account_id, date, description, amount, running_balance, import_batch_id)
          values ($1,$2,$3,$4,$5,$6,$7) on conflict (bank_account_id, dedupe_key) do nothing`,
        [req.params.tid, ba.id, x.date, x.description, x.amount, x.running_balance ?? null, batch.id]);
      inserted += res.rowCount;
    }
    await c.query(`update bank_import_batches set row_count = $2 where id = $1`, [batch.id, inserted]);
    return created({ batch_id: batch.id, parsed: parsed.length, inserted, duplicates: parsed.length - inserted, errors });
  }));

  r.get(`${T}/bank-transactions`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const { limit, offset } = page(req, 500);
    const p = [req.params.tid]; let w = 'bt.tenant_id = $1';
    if (req.query.bank_account_id) { p.push(req.query.bank_account_id); w += ` and bt.bank_account_id = $${p.length}`; }
    if (req.query.matched === 'false') w += ' and bt.matched_payment_id is null and bt.matched_journal_line_id is null';
    if (req.query.matched === 'true') w += ' and (bt.matched_payment_id is not null or bt.matched_journal_line_id is not null)';
    for (const [q, op] of [['from', '>='], ['to', '<=']]) if (req.query[q]) { p.push(req.query[q]); w += ` and bt.date ${op} $${p.length}`; }
    return rows(c, `select bt.id, bt.bank_account_id, bt.date, bt.description, bt.amount, bt.running_balance, bt.import_batch_id,
                           bt.matched_payment_id, bt.matched_journal_line_id
        from bank_transactions bt where ${w} order by bt.date desc, bt.id limit ${limit} offset ${offset}`, p);
  }));

  // Suggestions for manual matching: posted payments on the same account with exactly the same signed amount.
  r.get(`${T}/bank-transactions/:id/candidates`, route(pool, async ({ c, req }) => {
    const bt = await one(c, `select * from bank_transactions where id = $1 and tenant_id = $2`, [req.params.id, req.params.tid]);
    if (!bt) throw notFound('bank transaction');
    return rows(c, `select p.id, p.type, p.number, p.date, p.amount, p.currency, ct.name as contact_name
        from payments p left join contacts ct on ct.id = p.contact_id
       where p.tenant_id = $1 and p.bank_account_id = $2 and p.status = 'posted'
         and (case when p.type = 'receipt' then p.amount else -p.amount end) = $3
         and not exists (select 1 from bank_transactions x where x.matched_payment_id = p.id)
       order by abs(p.date - $4::date) limit 20`, [req.params.tid, bt.bank_account_id, bt.amount, bt.date]);
  }));

  r.post(`${T}/bank-transactions/:id/match`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'bank_transactions', req.params.id, req.params.tid, 'bank transaction');
    const b = parse(z.object({ payment_id: uuid.optional(), journal_line_id: uuid.optional() }), req.body);
    await c.query(`select match_bank_transaction($1, $2, $3)`, [req.params.id, b.payment_id ?? null, b.journal_line_id ?? null]);
    return one(c, `select * from bank_transactions where id = $1`, [req.params.id]);
  }));
  r.post(`${T}/bank-transactions/:id/unmatch`, route(pool, async ({ c, req }) => {
    await requireRow(c, 'bank_transactions', req.params.id, req.params.tid, 'bank transaction');
    await c.query(`select unmatch_bank_transaction($1)`, [req.params.id]);
    return one(c, `select * from bank_transactions where id = $1`, [req.params.id]);
  }));
  return r;
}
