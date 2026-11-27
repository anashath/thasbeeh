import { Router } from 'express';
import { z } from 'zod';
import { route, parse, uuid, isoDate, created, page, requireTenant, requireRow, rows, one } from '../http.js';
import { badRequest, notFound, HttpError } from '../errors.js';

async function assertNotLastOwner(c, tid, userId, newRole) {
  const cur = await one(c, `select role from tenant_users where tenant_id = $1 and user_id = $2`, [tid, userId]);
  if (cur?.role === 'owner' && newRole !== 'owner') {
    const { n } = await one(c, `select count(*)::int as n from tenant_users where tenant_id = $1 and role = 'owner'`, [tid]);
    if (n <= 1) throw new HttpError(422, 'a tenant must keep at least one owner', 'rule_violation');
  }
}

export function coreRoutes(pool) {
  const r = Router();

  // ---- who am I / what can I reach ----
  r.get('/me', route(pool, async ({ c, req }) => ({
    user_id: req.claims.sub,
    email: req.claims.email ?? null,
    tenants: await rows(c, `
      select t.id, t.name, t.tin, t.base_currency, t.gst_registered, t.gst_ggst, t.gst_tgst,
             t.filing_frequency, t.fiscal_year_start_month,
             user_tenant_role(t.id) as role, user_can_lock(t.id) as can_lock
        from tenants t order by t.name`),
    firms: await rows(c, `
      select f.id, f.name, f.tin, fu.role from firms f
        join firm_users fu on fu.firm_id = f.id and fu.user_id = auth.uid() order by f.name`),
  })));

  // ---- firm panel: client list (switch tenant = pick one of these) ----
  r.get('/firms/:fid/clients', route(pool, async ({ c, req }) => {
    const f = await one(c, `select id, name from firms where id = $1`, [req.params.fid]);
    if (!f) throw notFound('firm');
    return { firm: f, clients: await rows(c, `
      select t.id as tenant_id, t.name, t.tin, fc.access_level, fc.since,
             t.gst_registered, t.gst_ggst, t.gst_tgst, t.filing_frequency
        from firm_clients fc join tenants t on t.id = fc.tenant_id
       where fc.firm_id = $1 order by t.name`, [req.params.fid]) };
  }));

  // ---- onboarding: tenant + access + sequences + CoA clone + fiscal periods ----
  const onboardSchema = z.object({
    name: z.string().min(1).max(200),
    tin: z.string().max(40).nullish(),
    sector: z.enum(['retail', 'services', 'fnb']),
    gst_registered: z.boolean().default(false),
    gst_ggst: z.boolean().default(false),
    gst_tgst: z.boolean().default(false),
    filing_frequency: z.enum(['monthly', 'quarterly']).default('monthly'),
    fiscal_year_start_month: z.number().int().min(1).max(12).default(1),
    firm_id: uuid.nullish(),
    access_level: z.enum(['full', 'review', 'read']).default('full'),
    opening_date: isoDate.optional(),
  });
  r.post('/tenants', route(pool, async ({ c, req }) => {
    const b = parse(onboardSchema, req.body);
    const tpl = await one(c, `select id from coa_templates where sector = $1 order by version desc limit 1`, [b.sector]);
    if (!tpl) throw badRequest('no chart-of-accounts template for that sector');
    const { id } = await one(c, `select onboard_tenant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,coalesce($11::date, current_date)) as id`,
      [b.name, b.tin ?? null, tpl.id, b.gst_registered, b.gst_ggst, b.gst_tgst, b.filing_frequency,
       b.fiscal_year_start_month, b.firm_id ?? null, b.access_level, b.opening_date ?? null]);
    return created(await one(c, `select * from tenants where id = $1`, [id]));
  }));

  r.get('/tenants/:tid', route(pool, async ({ c, req }) => {
    const t = await one(c, `select t.*, user_tenant_role(t.id) as role, user_can_lock(t.id) as can_lock
                              from tenants t where t.id = $1`, [req.params.tid]);
    if (!t) throw notFound('tenant');
    return t;
  }));

  const settingsSchema = z.object({
    name: z.string().min(1).max(200), tin: z.string().max(40).nullable(),
    gst_registered: z.boolean(), gst_ggst: z.boolean(), gst_tgst: z.boolean(),
    filing_frequency: z.enum(['monthly', 'quarterly']),
  }).partial().strict();
  r.patch('/tenants/:tid', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const b = parse(settingsSchema, req.body);
    const keys = Object.keys(b);
    if (!keys.length) throw badRequest('nothing to update');
    const set = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
    const out = await one(c, `update tenants set ${set} where id = $1 returning *`, [req.params.tid, ...keys.map(k => b[k])]);
    if (!out) { const e = new Error('only an owner can change tenant settings'); e.code = '42501'; throw e; }
    return out;
  }));

  // ---- users of a tenant (owner manages) ----
  r.get('/tenants/:tid/users', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    return rows(c, `select user_id, role from tenant_users where tenant_id = $1 order by role, user_id`, [req.params.tid]);
  }));
  r.put('/tenants/:tid/users/:user_id', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const { role } = parse(z.object({ role: z.enum(['owner', 'accountant', 'clerk', 'viewer']) }), req.body);
    await assertNotLastOwner(c, req.params.tid, req.params.user_id, role);
    await c.query(`insert into tenant_users (tenant_id, user_id, role) values ($1,$2,$3)
                   on conflict (tenant_id, user_id) do update set role = excluded.role`, [req.params.tid, req.params.user_id, role]);
    return { tenant_id: req.params.tid, user_id: req.params.user_id, role };
  }));
  r.delete('/tenants/:tid/users/:user_id', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    await assertNotLastOwner(c, req.params.tid, req.params.user_id, null);
    const out = await c.query(`delete from tenant_users where tenant_id = $1 and user_id = $2`, [req.params.tid, req.params.user_id]);
    if (!out.rowCount) throw notFound('user');
    return { __status: 204, body: null };
  }));

  // ---- contacts ----
  const contactSchema = z.object({
    type: z.enum(['customer', 'vendor', 'both']), name: z.string().min(1).max(200),
    tin: z.string().max(40).nullish(), gst_registered: z.boolean().default(false),
    default_currency: z.string().regex(/^[A-Z]{3}$/).nullish(),
    email: z.string().email().nullish(), phone: z.string().max(40).nullish(), is_active: z.boolean().default(true),
  });
  r.get('/tenants/:tid/contacts', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const { limit, offset } = page(req);
    const p = [req.params.tid]; let w = 'tenant_id = $1';
    if (req.query.type) { p.push(req.query.type); w += ` and (type = $${p.length} or type = 'both')`; }
    if (req.query.q) { p.push(`%${req.query.q}%`); w += ` and (name ilike $${p.length} or tin ilike $${p.length})`; }
    if (req.query.active !== 'all') w += ' and is_active';
    return rows(c, `select * from contacts where ${w} order by name limit ${limit} offset ${offset}`, p);
  }));
  r.post('/tenants/:tid/contacts', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const b = parse(contactSchema, req.body);
    return created(await one(c, `insert into contacts (tenant_id,type,name,tin,gst_registered,default_currency,email,phone,is_active)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [req.params.tid, b.type, b.name, b.tin ?? null, b.gst_registered, b.default_currency ?? null, b.email ?? null, b.phone ?? null, b.is_active]));
  }));
  r.patch('/tenants/:tid/contacts/:id', route(pool, async ({ c, req }) => {
    const b = parse(contactSchema.partial().strict(), req.body);
    const keys = Object.keys(b); if (!keys.length) throw badRequest('nothing to update');
    const set = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
    const out = await one(c, `update contacts set ${set} where id = $1 and tenant_id = $2 returning *`, [req.params.id, req.params.tid, ...keys.map(k => b[k])]);
    if (!out) throw notFound('contact');
    return out;
  }));

  // ---- chart of accounts ----
  r.get('/tenants/:tid/accounts', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    return rows(c, `select a.*, (a.code = '2210' and not t.gst_tgst) as hidden      -- TGST payable hidden when TGST is off
                      from accounts a join tenants t on t.id = a.tenant_id
                     where a.tenant_id = $1 ${req.query.active === 'all' ? '' : 'and a.is_active'} order by a.code`, [req.params.tid]);
  }));
  const acctSchema = z.object({
    code: z.string().min(1).max(20), name: z.string().min(1).max(200),
    type: z.enum(['asset', 'liability', 'equity', 'income', 'expense']),
    is_contra: z.boolean().default(false), ifrs_class: z.string().min(1).max(120),
    parent_id: uuid.nullish(),
  });
  r.post('/tenants/:tid/accounts', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const b = parse(acctSchema, req.body);   // is_control is template-only: never client-settable
    return created(await one(c, `insert into accounts (tenant_id,code,name,type,is_contra,ifrs_class,parent_id)
      values ($1,$2,$3,$4,$5,$6,$7) returning *`, [req.params.tid, b.code, b.name, b.type, b.is_contra, b.ifrs_class, b.parent_id ?? null]));
  }));
  r.patch('/tenants/:tid/accounts/:id', route(pool, async ({ c, req }) => {
    const b = parse(z.object({ name: z.string().min(1).max(200), is_active: z.boolean(), ifrs_class: z.string().min(1) }).partial().strict(), req.body);
    const keys = Object.keys(b); if (!keys.length) throw badRequest('nothing to update');
    const set = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
    const out = await one(c, `update accounts set ${set} where id = $1 and tenant_id = $2 returning *`, [req.params.id, req.params.tid, ...keys.map(k => b[k])]);
    if (!out) throw notFound('account');
    return out;
  }));

  // ---- tax codes / parameters (read-only reference) ----
  r.get('/tenants/:tid/tax-codes', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const on = req.query.on ?? new Date().toISOString().slice(0, 10);
    return rows(c, `select tc.id, tc.code, tc.name, tc.sector, tc.treatment,
                           case when tc.treatment in ('exempt','out_of_scope') then 0 else (
                             select rate from tax_rates r where r.tax_code_id = tc.id and $2::date >= r.effective_from
                              and (r.effective_to is null or $2::date <= r.effective_to)) end as rate_on
                      from tax_codes tc join tenants t on t.id = $1
                     where (tc.tenant_id is null or tc.tenant_id = $1)
                       and (tc.sector = 'any' or (tc.sector = 'general' and t.gst_ggst) or (tc.sector = 'tourism' and t.gst_tgst)
                            or tc.treatment = 'out_of_scope') order by tc.code`, [req.params.tid, on]);
  }));
  r.get('/tax-parameters', route(pool, async ({ c }) =>
    rows(c, `select key, value, unit, effective_from, effective_to, source_ref from tax_parameters order by key, effective_from`)));

  // ---- fiscal periods ----
  r.get('/tenants/:tid/periods', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    return rows(c, `select * from fiscal_periods where tenant_id = $1 order by start_date`, [req.params.tid]);
  }));
  r.post('/tenants/:tid/periods/ensure-year', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const { date } = parse(z.object({ date: isoDate }), req.body);
    const { n } = await one(c, `select ensure_fiscal_year($1, $2) as n`, [req.params.tid, date]);
    return { created: n };
  }));
  r.post('/tenants/:tid/periods/:id/status', route(pool, async ({ c, req }) => {
    await requireRow(c, 'fiscal_periods', req.params.id, req.params.tid, 'period');
    const { status } = parse(z.object({ status: z.enum(['open', 'locked', 'closed']) }), req.body);
    await c.query(`select set_period_status($1, $2)`, [req.params.id, status]);
    return one(c, `select * from fiscal_periods where id = $1`, [req.params.id]);
  }));

  // ---- audit log viewer ----
  r.get('/tenants/:tid/audit', route(pool, async ({ c, req }) => {
    await requireTenant(c, req.params.tid);
    const { limit } = page(req, 500);
    const p = [req.params.tid]; let w = 'tenant_id = $1';
    if (req.query.table) { p.push(req.query.table); w += ` and table_name = $${p.length}`; }
    if (req.query.row_id) { p.push(req.query.row_id); w += ` and row_id = $${p.length}`; }
    if (req.query.before_id) { p.push(Number(req.query.before_id)); w += ` and id < $${p.length}`; }
    return rows(c, `select * from audit_log where ${w} order by id desc limit ${limit}`, p);
  }));
  return r;
}
