-- =====================================================================
-- 0003  Tax codes, date-effective rates and parameters
-- Hard rule 4: every rate/threshold/deadline is a dated row, never code.
-- =====================================================================
create table tax_codes (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid references tenants(id) on delete cascade,   -- NULL = system-wide
  code       text not null,
  name       text not null,
  -- 'any' (addition to the spec) = usable under either regime, e.g. ZERO/EXEMPT.
  sector     text not null check (sector in ('general','tourism','any')),
  treatment  text not null check (treatment in ('standard','zero','exempt','out_of_scope'))
);
create unique index tax_codes_code_uq
  on tax_codes (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), code);

create table tax_rates (
  id              uuid primary key default gen_random_uuid(),
  tax_code_id     uuid not null references tax_codes(id) on delete cascade,
  rate            numeric(6,3) not null check (rate >= 0),
  effective_from  date not null,
  effective_to    date,
  source_ref      text,
  check (effective_to is null or effective_to >= effective_from),
  exclude using gist (tax_code_id with =,
                      daterange(effective_from, effective_to, '[]') with &&)
);

create table tax_parameters (
  id              uuid primary key default gen_random_uuid(),
  key             text not null,
  value           numeric not null,
  unit            text,
  effective_from  date not null,
  effective_to    date,
  source_ref      text,
  check (effective_to is null or effective_to >= effective_from),
  exclude using gist (key with =,
                      daterange(effective_from, effective_to, '[]') with &&)
);

-- Rate in force for a code on a date. exempt/out_of_scope carry no rate rows.
create function tax_rate_on(p_tax_code uuid, p_on date) returns numeric
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_treat text; v_rate numeric;
begin
  select treatment into v_treat from tax_codes where id = p_tax_code;
  if not found then raise exception 'unknown tax code %', p_tax_code; end if;
  if v_treat in ('exempt','out_of_scope') then return 0; end if;
  select rate into v_rate from tax_rates
   where tax_code_id = p_tax_code and p_on >= effective_from
     and (effective_to is null or p_on <= effective_to);
  if not found then
    raise exception 'no tax rate in force for tax code % on %', p_tax_code, p_on;
  end if;
  return v_rate;
end $$;

create function tax_parameter_on(p_key text, p_on date) returns numeric
language sql stable security definer set search_path = public, pg_temp as $$
  select value from tax_parameters
   where key = p_key and p_on >= effective_from and (effective_to is null or p_on <= effective_to)
$$;
