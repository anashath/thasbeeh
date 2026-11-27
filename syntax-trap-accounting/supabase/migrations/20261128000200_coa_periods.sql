-- =====================================================================
-- 0002  Chart of accounts, templates, fiscal periods
-- =====================================================================
create table coa_templates (
  id       uuid primary key default gen_random_uuid(),
  sector   text not null check (sector in ('base','retail','services','fnb')),
  name     text not null,
  version  int  not null default 1,
  unique (sector, version)
);

create table coa_template_accounts (
  template_id  uuid not null references coa_templates(id) on delete cascade,
  code         text not null,
  name         text not null,
  type         text not null check (type in ('asset','liability','equity','income','expense')),
  is_contra    boolean not null default false,
  ifrs_class   text not null,
  parent_code  text,
  is_control   boolean not null default false,
  primary key (template_id, code)
);

create table accounts (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  code        text not null,
  name        text not null,
  type        text not null check (type in ('asset','liability','equity','income','expense')),
  is_contra   boolean not null default false,
  ifrs_class  text not null,
  parent_id   uuid,
  is_control  boolean not null default false,
  is_active   boolean not null default true,
  unique (tenant_id, code),
  unique (id, tenant_id),
  foreign key (parent_id, tenant_id) references accounts (id, tenant_id)
);

-- Internal (no role check; not granted to clients): used by onboard_tenant, which has already
-- authorised the caller. A firm onboarding a 'review'/'read' client is only a viewer afterwards.
create function clone_coa_template_core(p_tenant uuid, p_template uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_base uuid; v_n int;
begin
  select id into v_base from coa_templates where sector = 'base' order by version desc limit 1;
  if v_base is null then raise exception 'base CoA template missing'; end if;
  if not exists (select 1 from coa_templates where id = p_template) then
    raise exception 'unknown CoA template %', p_template;
  end if;

  insert into accounts (tenant_id, code, name, type, is_contra, ifrs_class, is_control)
  select p_tenant, code, name, type, is_contra, ifrs_class, is_control
    from coa_template_accounts where template_id = v_base
  on conflict (tenant_id, code) do nothing;

  -- sector accounts win over base on a code clash
  insert into accounts (tenant_id, code, name, type, is_contra, ifrs_class, is_control)
  select p_tenant, code, name, type, is_contra, ifrs_class, is_control
    from coa_template_accounts where template_id = p_template
  on conflict (tenant_id, code) do nothing;
  get diagnostics v_n = row_count;

  update accounts a set parent_id = p.id
    from coa_template_accounts t, accounts p
   where t.template_id in (v_base, p_template) and t.parent_code is not null
     and a.tenant_id = p_tenant and a.code = t.code and a.parent_id is null
     and p.tenant_id = p_tenant and p.code = t.parent_code;
  return v_n;
end $$;

create function clone_coa_template(p_tenant uuid, p_template uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform require_tenant_role(p_tenant, 'accountant');
  return clone_coa_template_core(p_tenant, p_template);
end $$;

-- ---------- fiscal periods ------------------------------------------
create table fiscal_periods (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  start_date  date not null,
  end_date    date not null,
  status      text not null default 'open' check (status in ('open','locked','closed')),
  check (end_date >= start_date),
  unique (id, tenant_id),
  exclude using gist (tenant_id with =, daterange(start_date, end_date, '[]') with &&)
);

-- Creates the 12 monthly periods of the fiscal year containing p_date.
create function ensure_fiscal_year_core(p_tenant uuid, p_date date) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_start_month int; v_year int; v_start date; v_n int := 0; i int; s date; e date;
begin
  select fiscal_year_start_month into v_start_month from tenants where id = p_tenant;
  if not found then raise exception 'unknown tenant'; end if;
  v_year  := extract(year from p_date)::int - case when extract(month from p_date)::int < v_start_month then 1 else 0 end;
  v_start := make_date(v_year, v_start_month, 1);
  for i in 0..11 loop
    s := (v_start + make_interval(months => i))::date;
    e := (s + interval '1 month' - interval '1 day')::date;
    if not exists (select 1 from fiscal_periods where tenant_id = p_tenant
                    and daterange(start_date, end_date, '[]') && daterange(s, e, '[]')) then
      insert into fiscal_periods (tenant_id, start_date, end_date) values (p_tenant, s, e);
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

create function ensure_fiscal_year(p_tenant uuid, p_date date) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform require_tenant_role(p_tenant, 'accountant');
  return ensure_fiscal_year_core(p_tenant, p_date);
end $$;

-- open -> locked -> closed.  locked -> open allowed to anyone who may lock.
-- closed -> locked only by an owner.
create function set_period_status(p_period uuid, p_status text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p fiscal_periods%rowtype;
begin
  select * into p from fiscal_periods where id = p_period for update;
  if not found then raise exception 'unknown period'; end if;
  perform require_can_lock(p.tenant_id);
  if p_status not in ('open','locked','closed') then raise exception 'bad status %', p_status; end if;
  if p.status = p_status then return; end if;
  if p.status = 'closed' then
    perform require_tenant_role(p.tenant_id, 'owner');
    if p_status <> 'locked' then raise exception 'a closed period can only move back to locked'; end if;
  elsif p.status = 'open' and p_status = 'closed' then
    raise exception 'lock a period before closing it';
  end if;
  update fiscal_periods set status = p_status where id = p_period;
end $$;

-- Periods that hold posted entries cannot be re-dated or deleted.
create function fiscal_period_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from journal_entries where period_id = OLD.id and status <> 'draft')
     and (TG_OP = 'DELETE' or (NEW.start_date, NEW.end_date) is distinct from (OLD.start_date, OLD.end_date)) then
    raise exception 'period % holds posted entries and cannot be changed or removed', OLD.id;
  end if;
  return case TG_OP when 'DELETE' then OLD else NEW end;
end $$;
