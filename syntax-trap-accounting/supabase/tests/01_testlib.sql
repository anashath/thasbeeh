-- Tiny assertion library (pgTAP-style, no extension needed).
create schema t;
grant usage on schema t to public;
create table t.results (id serial primary key, name text, ok boolean, detail text);
create table t.ids (name text primary key, id uuid not null);
grant all on t.results, t.ids to public;
grant usage on sequence t.results_id_seq to public;

create function t.id(p_name text) returns uuid language sql stable as $$ select id from t.ids where name = p_name $$;
create function t.reg(p_name text, p_id uuid) returns uuid language plpgsql as $$
begin insert into t.ids values (p_name, p_id) on conflict (name) do update set id = excluded.id; return p_id; end $$;

create function t.ok(p_name text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin insert into t.results (name, ok, detail) values (p_name, coalesce(p_cond, false), p_detail); end $$;

create function t.eq(p_name text, p_got anyelement, p_want anyelement) returns void language plpgsql as $$
begin
  insert into t.results (name, ok, detail)
  values (p_name, p_got is not distinct from p_want,
          case when p_got is not distinct from p_want then null else format('got %L want %L', p_got, p_want) end);
end $$;

-- Passes when stmt raises an error whose message matches p_like. Side effects roll back.
-- Deferred constraints are forced to fire inside the block, as they would at COMMIT.
-- (Results are recorded AFTER the sub-block so the rollback cannot erase a failure.)
create function t.throws(p_name text, p_stmt text, p_like text default '%') returns void language plpgsql as $$
declare v_msg text; v_raised boolean := true;
begin
  begin
    execute p_stmt;
    execute 'set constraints all immediate';
    raise exception 'rollback' using errcode = 'P0099';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    if sqlstate = 'P0099' then v_raised := false; end if;
  end;
  if not v_raised then
    insert into t.results (name, ok, detail) values (p_name, false, 'no error raised');
  else
    insert into t.results (name, ok, detail)
    values (p_name, v_msg ilike p_like, case when v_msg ilike p_like then null else 'wrong error: ' || v_msg end);
  end if;
end $$;

-- Passes when stmt succeeds (changes are kept).
create function t.lives(p_name text, p_stmt text) returns void language plpgsql as $$
declare v_msg text;
begin
  begin
    execute p_stmt;
    execute 'set constraints all immediate';
    insert into t.results (name, ok) values (p_name, true);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    insert into t.results (name, ok, detail) values (p_name, false, 'unexpected error: ' || v_msg);
  end;
end $$;

create function t.as_user(p_name text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', t.id(p_name)::text, false);
  execute 'set role authenticated';
end $$;
create function t.as_anon() returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', '', false); execute 'set role anon'; end $$;
create function t.as_system() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claim.sub', '', false); end $$;

-- ---- builders (run under the caller's role so RLS applies) ----
create function t.acct(p_tenant uuid, p_code text) returns uuid language sql stable as $$
  select id from accounts where tenant_id = p_tenant and code = p_code $$;

create function t.draft_entry(p_tenant uuid, p_date date, p_lines jsonb, p_memo text default 't') returns uuid
language plpgsql as $$
declare v_id uuid; l jsonb; n int := 0;
begin
  insert into journal_entries (tenant_id, date, memo) values (p_tenant, p_date, p_memo) returning id into v_id;
  for l in select * from jsonb_array_elements(p_lines) loop
    n := n + 1;
    insert into journal_lines (entry_id, tenant_id, line_no, account_id, contact_id, debit, credit)
    values (v_id, p_tenant, n, t.acct(p_tenant, l ->> 'a'), nullif(l ->> 'c', '')::uuid,
            coalesce((l ->> 'dr')::numeric, 0), coalesce((l ->> 'cr')::numeric, 0));
  end loop;
  return v_id;
end $$;

-- lines: [{"a":"4000","qty":1,"price":100,"tax":"GGST_STD","incl":false}]
create function t.draft_doc(p_tenant uuid, p_type text, p_contact uuid, p_supply date, p_issue date,
                            p_lines jsonb, p_currency text default 'MVR', p_fx numeric default 1,
                            p_related uuid default null, p_ext text default null) returns uuid
language plpgsql as $$
declare v_id uuid; l jsonb; n int := 0;
begin
  insert into documents (tenant_id, type, contact_id, supply_date, issue_date, due_date, currency, fx_rate,
                         related_document_id, external_ref)
  values (p_tenant, p_type, p_contact, p_supply, p_supply, p_issue + 30, p_currency, p_fx, p_related, p_ext)
  returning id into v_id;
  update documents set issue_date = p_issue where id = v_id;
  for l in select * from jsonb_array_elements(p_lines) loop
    n := n + 1;
    insert into document_lines (document_id, tenant_id, line_no, account_id, qty, unit_price, tax_code_id,
                                price_includes_tax, tax_recoverable)
    values (v_id, p_tenant, n, t.acct(p_tenant, l ->> 'a'), coalesce((l ->> 'qty')::numeric, 1),
            (l ->> 'price')::numeric,
            (select id from tax_codes where code = l ->> 'tax' and tenant_id is null),
            coalesce((l ->> 'incl')::boolean, false), coalesce((l ->> 'recov')::boolean, true));
  end loop;
  return v_id;
end $$;

-- allocs: [{"doc":"<uuid>","amt":100}]
create function t.draft_payment(p_tenant uuid, p_type text, p_contact uuid, p_bank uuid, p_date date,
                                p_amount numeric, p_allocs jsonb default '[]', p_currency text default 'MVR',
                                p_fx numeric default 1) returns uuid
language plpgsql as $$
declare v_id uuid; l jsonb;
begin
  insert into payments (tenant_id, type, contact_id, bank_account_id, date, amount, currency, fx_rate)
  values (p_tenant, p_type, p_contact, p_bank, p_date, p_amount, p_currency, p_fx) returning id into v_id;
  for l in select * from jsonb_array_elements(p_allocs) loop
    insert into payment_allocations (payment_id, tenant_id, document_id, amount)
    values (v_id, p_tenant, (l ->> 'doc')::uuid, (l ->> 'amt')::numeric);
  end loop;
  return v_id;
end $$;
