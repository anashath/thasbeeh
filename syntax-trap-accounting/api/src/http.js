import { z } from 'zod';
import { withUser, one, rows } from './db.js';
import { HttpError, notFound } from './errors.js';

export const uuid = z.string().uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
export const money = z.union([z.number(), z.string()])
  .transform(v => String(v).trim())
  .refine(v => /^-?\d+(\.\d+)?$/.test(v), 'expected a decimal number');
export const posMoney = money.refine(v => Number(v) > 0, 'must be positive');
export const currency = z.string().regex(/^[A-Z]{3}$/);
export const basisQ = z.enum(['accrual', 'cash']).default('accrual');

export const created = (body) => ({ __status: 201, body });
export const noContent = () => ({ __status: 204, body: null });

/** Wraps an async handler: runs it as the user inside one transaction and sends JSON. */
export const route = (pool, handler) => async (req, res, next) => {
  try {
    uuidParams(req);
    const out = await withUser(pool, req.claims, (c) => handler({ c, req }));
    if (out && out.__status) {
      return out.__status === 204 ? res.status(204).end() : res.status(out.__status).json(out.body);
    }
    if (out && out.__csv) {
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="${out.filename}"`);
      return res.send(out.__csv);
    }
    res.json(out);
  } catch (e) { next(e); }
};

function uuidParams(req) {
  for (const [k, v] of Object.entries(req.params)) {
    if (/(^|_)(id|tid)$/i.test(k) && !uuid.safeParse(v).success) throw new HttpError(400, `${k} must be a UUID`, 'bad_request');
  }
}

/** Tenant-scoped row guard: an id from another tenant (even one this user can access) is a 404. */
export async function requireRow(c, table, id, tenantId, what = table) {
  const r = await one(c, `select 1 as ok from ${table} where id = $1 and tenant_id = $2`, [id, tenantId]);
  if (!r) throw notFound(what);
}

/** The signed-in user must at least see the tenant (RLS) — otherwise 404, not 403, to avoid leaking existence. */
export async function requireTenant(c, tenantId) {
  const r = await one(c, `select id from tenants where id = $1`, [tenantId]);
  if (!r) throw notFound('tenant');
}

export const parse = (schema, data) => schema.parse(data);

export function page(req, max = 200) {
  const limit = Math.min(Math.max(parseInt(req.query.limit ?? '50', 10) || 50, 1), max);
  const offset = Math.max(parseInt(req.query.offset ?? '0', 10) || 0, 0);
  return { limit, offset };
}

export async function accountId(c, tid, { account_id, account_code }) {
  if (account_id) return account_id;
  const r = await one(c, `select id from accounts where tenant_id = $1 and code = $2`, [tid, account_code]);
  if (!r) throw new HttpError(400, `unknown account code ${account_code}`, 'bad_request');
  return r.id;
}
export async function taxCodeId(c, tid, code) {
  if (!code) return null;
  const r = await one(c, `select id from tax_codes where code = $1 and (tenant_id is null or tenant_id = $2)
                           order by tenant_id nulls last limit 1`, [code, tid]);
  if (!r) throw new HttpError(400, `unknown tax code ${code}`, 'bad_request');
  return r.id;
}

export function toCsv(rowsIn, columns) {
  const cols = columns ?? (rowsIn[0] ? Object.keys(rowsIn[0]) : []);
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s) && isNaN(Number(s))) s = "'" + s;       // spreadsheet formula injection guard
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rowsIn.map(r => cols.map(k => esc(r[k])).join(','))].join('\r\n') + '\r\n';
}
export { rows, one };
