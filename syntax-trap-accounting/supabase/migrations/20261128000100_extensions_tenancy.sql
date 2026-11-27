-- =====================================================================
-- 0001  Extensions, tenancy, access helpers
-- Assumes Supabase: schema "auth" with auth.users and auth.uid().
-- =====================================================================
create extension if not exists btree_gist;

-- ---------- helpers --------------------------------------------------
create function role_rank(p_role text) returns int
language sql immutable as $$
  select case p_role when 'viewer' then 1 when 'clerk' then 2
                     when 'accountant' then 3 when 'owner' then 4 else 0 end
$$;

-- ---------- tables ---------------------------------------------------
create table firms (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  tin         text,
  created_at  timestamptz not null default now()
);

create table firm_users (
  firm_id  uuid not null references firms(id) on delete cascade,
  user_id  uuid not null references auth.users(id) on delete cascade,
  role     text not null check (role in ('firm_admin','firm_accountant','firm_viewer')),
  primary key (firm_id, user_id)
);

create table tenants (
  id                        uuid primary key default gen_random_uuid(),
  name                      text not null,
  tin                       text,
  base_currency             text not null default 'MVR' check (base_currency ~ '^[A-Z]{3}$'),
  gst_registered            boolean not null default false,
  gst_ggst                  boolean not null default false,
  gst_tgst                  boolean not null default false,
  filing_frequency          text not null default 'monthly' check (filing_frequency in ('monthly','quarterly')),
  fiscal_year_start_month   int  not null default 1 check (fiscal_year_start_month between 1 and 12),
  created_at                timestamptz not null default now(),
  check (not (gst_ggst or gst_tgst) or gst_registered)
);

create table firm_clients (
  firm_id       uuid not null references firms(id) on delete cascade,
  tenant_id     uuid not null references tenants(id) on delete cascade,
  access_level  text not null check (access_level in ('full','review','read')),
  since         date not null default current_date,
  primary key (firm_id, tenant_id)
);
create index on firm_clients (tenant_id);

create table tenant_users (
  tenant_id  uuid not null references tenants(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       text not null check (role in ('owner','accountant','clerk','viewer')),
  primary key (tenant_id, user_id)
);
create index on tenant_users (user_id);

-- ---------- effective access ----------------------------------------
-- Direct tenant_users row OR firm_users -> firm_clients.
-- full -> accountant ; review -> viewer (+ can lock) ; read -> viewer.
-- A firm_viewer is capped at viewer and can never lock.
create function user_tenant_access()
returns table (tenant_id uuid, role text, can_lock boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select tu.tenant_id, tu.role, tu.role in ('owner','accountant')
    from tenant_users tu where tu.user_id = auth.uid()
  union all
  select fc.tenant_id,
         case when fu.role = 'firm_viewer' then 'viewer'
              when fc.access_level = 'full' then 'accountant'
              else 'viewer' end,
         (fu.role <> 'firm_viewer' and fc.access_level in ('full','review'))
    from firm_users fu
    join firm_clients fc on fc.firm_id = fu.firm_id
   where fu.user_id = auth.uid()
$$;

create function user_tenant_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct tenant_id from user_tenant_access()
$$;

create function user_firm_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select firm_id from firm_users where user_id = auth.uid()
$$;

create function user_firm_admin_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select firm_id from firm_users where user_id = auth.uid() and role = 'firm_admin'
$$;

create function user_tenant_role(p_tenant uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select role from user_tenant_access() where tenant_id = p_tenant
   order by role_rank(role) desc limit 1
$$;

create function user_can_lock(p_tenant uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(bool_or(can_lock), false) from user_tenant_access() where tenant_id = p_tenant
$$;

create function has_tenant_role(p_tenant uuid, p_min text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select role_rank(user_tenant_role(p_tenant)) >= role_rank(p_min)
$$;

-- Used inside posting functions and integrity triggers. A NULL auth.uid()
-- means a trusted backend/system connection (migrations, module posting,
-- service credentials); client roles always carry a JWT subject.
create function require_tenant_role(p_tenant uuid, p_min text) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then return; end if;
  if not has_tenant_role(p_tenant, p_min) then
    raise exception 'insufficient privilege: % role required on this tenant', p_min
      using errcode = '42501';
  end if;
end $$;

create function require_can_lock(p_tenant uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then return; end if;
  if not user_can_lock(p_tenant) then
    raise exception 'insufficient privilege: not allowed to lock periods on this tenant'
      using errcode = '42501';
  end if;
end $$;
