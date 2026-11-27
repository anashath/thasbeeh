-- =====================================================================
-- 0007  Audit log (append-only, trigger-written) and gap-free numbering
-- =====================================================================
create table audit_log (
  id          bigserial primary key,
  tenant_id   uuid,
  table_name  text not null,
  row_id      text,
  action      text not null,
  old_data    jsonb,
  new_data    jsonb,
  actor       uuid,
  at          timestamptz not null default now()
);
create index on audit_log (tenant_id, at);
create index on audit_log (table_name, row_id);

create function audit_row() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_new jsonb; v_row jsonb; v_tenant uuid; v_rowid text;
begin
  if TG_OP in ('UPDATE','DELETE') then v_old := to_jsonb(OLD); end if;
  if TG_OP in ('INSERT','UPDATE') then v_new := to_jsonb(NEW); end if;
  v_row := coalesce(v_new, v_old);
  v_tenant := case when TG_TABLE_NAME = 'tenants' then (v_row ->> 'id')::uuid
                   else nullif(v_row ->> 'tenant_id', '')::uuid end;
  v_rowid := case when v_row ? 'id' then v_row ->> 'id'
                  else (select string_agg(v_row ->> c, ',') from unnest(TG_ARGV) c) end;
  insert into audit_log (tenant_id, table_name, row_id, action, old_data, new_data, actor)
  values (v_tenant, TG_TABLE_NAME, v_rowid, TG_OP, v_old, v_new, auth.uid());
  return null;
end $$;

create function audit_log_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is append-only' using errcode = '42501';
end $$;
create trigger audit_log_no_update before update or delete on audit_log
  for each row execute function audit_log_immutable();
create trigger audit_log_no_truncate before truncate on audit_log
  for each statement execute function audit_log_immutable();
revoke update, delete, truncate on audit_log from public;

do $$
declare t text;
begin
  foreach t in array array[
    'tenants','firms','accounts','fiscal_periods','tax_codes','tax_rates','tax_parameters',
    'contacts','documents','document_lines','payments','payment_allocations',
    'bank_accounts','bank_import_batches','bank_transactions','journal_entries','journal_lines']
  loop
    execute format('create trigger zz_audit after insert or update or delete on %I
                    for each row execute function audit_row()', t);
  end loop;
end $$;
create trigger zz_audit after insert or update or delete on firm_users
  for each row execute function audit_row('firm_id','user_id');
create trigger zz_audit after insert or update or delete on firm_clients
  for each row execute function audit_row('firm_id','tenant_id');
create trigger zz_audit after insert or update or delete on tenant_users
  for each row execute function audit_row('tenant_id','user_id');

-- ---------- document numbering --------------------------------------
-- Rule 9: gap-free per tenant per doc type. The counter row is updated in the
-- caller's transaction, so a rollback releases the number and concurrent
-- posters serialise on the row lock.
create table document_sequences (
  tenant_id  uuid not null references tenants(id) on delete cascade,
  doc_type   text not null check (doc_type in
             ('invoice','credit_note','bill','debit_note','journal','receipt','payment')),
  prefix     text not null,
  next_value bigint not null default 1 check (next_value >= 1),
  primary key (tenant_id, doc_type)
);

create function next_document_number(p_tenant uuid, p_doc_type text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_prefix text; v_val bigint;
begin
  insert into document_sequences (tenant_id, doc_type, prefix)
  values (p_tenant, p_doc_type, case p_doc_type
            when 'invoice' then 'INV-' when 'credit_note' then 'CN-' when 'bill' then 'BILL-'
            when 'debit_note' then 'DN-' when 'journal' then 'JE-' when 'receipt' then 'RCT-'
            when 'payment' then 'PAY-' end)
  on conflict (tenant_id, doc_type) do nothing;
  update document_sequences set next_value = next_value + 1
   where tenant_id = p_tenant and doc_type = p_doc_type
  returning prefix, next_value - 1 into v_prefix, v_val;
  return v_prefix || lpad(v_val::text, 5, '0');
end $$;
