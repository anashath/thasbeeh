import { Router } from 'express';
import { z } from 'zod';
import { route, parse, uuid, isoDate, basisQ, requireTenant, rows, toCsv } from '../http.js';

const range = z.object({ from: isoDate, to: isoDate, basis: basisQ, format: z.enum(['json', 'csv']).default('json') })
  .refine(v => v.from <= v.to, { message: 'from must not be after to' });

export function reportRoutes(pool) {
  const r = Router();
  const R = '/tenants/:tid/reports';
  const out = (q, data, name) => q.format === 'csv'
    ? { __csv: toCsv(data), filename: `${name}-${q.from ?? q.as_at ?? 'report'}.csv` }
    : data;

  const ranged = (path, name, sql, extra = z.object({}), withAccount = false) => r.get(`${R}/${path}`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const q = parse(range.and(extra), req.query);
    const params = [req.params.tid, q.from, q.to, q.basis, ...(withAccount ? [q.account_id ?? null] : [])];
    return out(q, await rows(c, sql, params), name);
  }));

  ranged('trial-balance', 'trial-balance', `select * from report_trial_balance($1, $2, $3, $4)`);
  ranged('profit-and-loss', 'profit-and-loss', `select * from report_profit_and_loss($1, $2, $3, $4)`);
  ranged('gl', 'general-ledger', `select * from report_gl_detail($1, $2, $3, $4, $5)`, z.object({ account_id: uuid.optional() }), true);

  r.get(`${R}/balance-sheet`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const q = parse(z.object({ as_at: isoDate, basis: basisQ, format: z.enum(['json', 'csv']).default('json') }), req.query);
    return out(q, await rows(c, `select * from report_balance_sheet($1, $2, $3)`, [req.params.tid, q.as_at, q.basis]), 'balance-sheet');
  }));

  r.get(`${R}/ageing/:kind`, route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const k = parse(z.enum(['ar', 'ap']), req.params.kind);
    const q = parse(z.object({ as_at: isoDate, format: z.enum(['json', 'csv']).default('json') }), req.query);
    return out(q, await rows(c, `select * from report_ageing($1, $2, $3)`, [req.params.tid, q.as_at, k]), `${k}-ageing`);
  }));

  // MIRA 205/206 working schedule + statements. Data is final; the CSV here is a generic
  // flat export, NOT yet the MIRAconnect upload layout (template not available yet).
  const mira = z.object({ from: isoDate, to: isoDate, format: z.enum(['json', 'csv']).default('json') });
  for (const [path, fn] of [['mira/schedule', 'report_mira_schedule'], ['mira/output-statement', 'report_mira_output_statement'],
                            ['mira/input-statement', 'report_mira_input_statement'], ['compliance/invoice-issue', 'report_invoice_issue_compliance']]) {
    r.get(`${R}/${path}`, route(pool, async ({ c, req }) => {
      await requireTenant(c, req.params.tid);
      const q = parse(mira, req.query);
      return out(q, await rows(c, `select * from ${fn}($1, $2, $3)`, [req.params.tid, q.from, q.to]), path.replace('/', '-'));
    }));
  }
  return r;
}
