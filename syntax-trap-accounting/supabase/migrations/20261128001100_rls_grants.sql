-- =====================================================================
-- 0011  Row-level security + grants
-- Every business table: RLS on, tenant_id IN (SELECT user_tenant_ids()).
-- Clients may only create/edit DRAFT rows; posting goes through the
-- SECURITY DEFINER functions (which bypass RLS as table owner).
-- =====================================================================
do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r'
  loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- ---- tenant-scoped read on every business table ----
do $$
declare t text;
begin
  foreach t in array array[
    'accounts','fiscal_periods','contacts','documents','document_lines','payments',
    'payment_allocations','bank_accounts','bank_import_batches','bank_transactions',
    'journal_entries','journal_lines','document_sequences','audit_log']
  loop
    execute format('create policy tenant_read on %I for select to authenticated
                    using (tenant_id in (select user_tenant_ids()))', t);
  end loop;
end $$;

-- ---- tenancy ----
create policy tenants_read   on tenants for select to authenticated using (id in (select user_tenant_ids()));
create policy tenants_update on tenants for update to authenticated
  using (has_tenant_role(id, 'owner')) with check (has_tenant_role(id, 'owner'));

create policy tenant_users_read   on tenant_users for select to authenticated
  using (tenant_id in (select user_tenant_ids()));
create policy tenant_users_write  on tenant_users for all to authenticated
  using (has_tenant_role(tenant_id, 'owner')) with check (has_tenant_role(tenant_id, 'owner'));

create policy firms_read   on firms for select to authenticated using (id in (select user_firm_ids()));
create policy firms_update on firms for update to authenticated
  using (id in (select user_firm_admin_ids())) with check (id in (select user_firm_admin_ids()));

create policy firm_users_read  on firm_users for select to authenticated using (firm_id in (select user_firm_ids()));
create policy firm_users_write on firm_users for all to authenticated
  using (firm_id in (select user_firm_admin_ids())) with check (firm_id in (select user_firm_admin_ids()));

create policy firm_clients_read on firm_clients for select to authenticated
  using (firm_id in (select user_firm_ids()) or has_tenant_role(tenant_id, 'owner'));
create policy firm_clients_insert on firm_clients for insert to authenticated      -- the client grants access
  with check (has_tenant_role(tenant_id, 'owner'));
create policy firm_clients_update on firm_clients for update to authenticated
  using (has_tenant_role(tenant_id, 'owner')) with check (has_tenant_role(tenant_id, 'owner'));
create policy firm_clients_delete on firm_clients for delete to authenticated
  using (has_tenant_role(tenant_id, 'owner') or firm_id in (select user_firm_admin_ids()));

-- ---- reference data: global, read-only to clients ----
create policy ref_read on coa_templates         for select to authenticated using (true);
create policy ref_read on coa_template_accounts for select to authenticated using (true);
create policy ref_read on tax_rates             for select to authenticated using (true);
create policy ref_read on tax_parameters        for select to authenticated using (true);
create policy tax_codes_read  on tax_codes for select to authenticated
  using (tenant_id is null or tenant_id in (select user_tenant_ids()));
create policy tax_codes_write on tax_codes for all to authenticated
  using (tenant_id is not null and has_tenant_role(tenant_id, 'accountant'))
  with check (tenant_id is not null and has_tenant_role(tenant_id, 'accountant'));

-- ---- master data ----
create policy accounts_write on accounts for all to authenticated
  using (has_tenant_role(tenant_id, 'accountant')) with check (has_tenant_role(tenant_id, 'accountant'));
create policy contacts_write on contacts for all to authenticated
  using (has_tenant_role(tenant_id, 'clerk')) with check (has_tenant_role(tenant_id, 'clerk'));
create policy bank_accounts_write on bank_accounts for all to authenticated
  using (has_tenant_role(tenant_id, 'accountant')) with check (has_tenant_role(tenant_id, 'accountant'));
create policy bank_batches_write on bank_import_batches for all to authenticated
  using (has_tenant_role(tenant_id, 'clerk')) with check (has_tenant_role(tenant_id, 'clerk'));
create policy bank_txn_write on bank_transactions for all to authenticated
  using (has_tenant_role(tenant_id, 'clerk')) with check (has_tenant_role(tenant_id, 'clerk'));

-- ---- drafts only ----
create policy documents_ins on documents for insert to authenticated
  with check (has_tenant_role(tenant_id, 'clerk') and status = 'draft');
create policy documents_upd on documents for update to authenticated
  using (has_tenant_role(tenant_id, 'clerk') and status = 'draft')
  with check (has_tenant_role(tenant_id, 'clerk') and status = 'draft');
create policy documents_del on documents for delete to authenticated
  using (has_tenant_role(tenant_id, 'clerk') and status = 'draft');

create policy doc_lines_write on document_lines for all to authenticated
  using (has_tenant_role(tenant_id, 'clerk')
         and exists (select 1 from documents d where d.id = document_id and d.status = 'draft'))
  with check (has_tenant_role(tenant_id, 'clerk')
         and exists (select 1 from documents d where d.id = document_id and d.status = 'draft'));

create policy payments_ins on payments for insert to authenticated
  with check (has_tenant_role(tenant_id, 'clerk') and status = 'draft');
create policy payments_upd on payments for update to authenticated
  using (has_tenant_role(tenant_id, 'clerk') and status = 'draft')
  with check (has_tenant_role(tenant_id, 'clerk') and status = 'draft');
create policy payments_del on payments for delete to authenticated
  using (has_tenant_role(tenant_id, 'clerk') and status = 'draft');

create policy allocations_write on payment_allocations for all to authenticated
  using (has_tenant_role(tenant_id, 'clerk')
         and exists (select 1 from payments p where p.id = payment_id and p.status = 'draft'))
  with check (has_tenant_role(tenant_id, 'clerk')
         and exists (select 1 from payments p where p.id = payment_id and p.status = 'draft'));

create policy je_ins on journal_entries for insert to authenticated
  with check (has_tenant_role(tenant_id, 'clerk') and status = 'draft' and source = 'manual');
create policy je_upd on journal_entries for update to authenticated
  using (has_tenant_role(tenant_id, 'clerk') and status = 'draft' and source = 'manual')
  with check (has_tenant_role(tenant_id, 'clerk') and status = 'draft' and source = 'manual');
create policy je_del on journal_entries for delete to authenticated
  using (has_tenant_role(tenant_id, 'clerk') and status = 'draft' and source = 'manual');

create policy jl_write on journal_lines for all to authenticated
  using (has_tenant_role(tenant_id, 'clerk')
         and exists (select 1 from journal_entries e where e.id = entry_id and e.status = 'draft' and e.source = 'manual'))
  with check (has_tenant_role(tenant_id, 'clerk')
         and exists (select 1 from journal_entries e where e.id = entry_id and e.status = 'draft' and e.source = 'manual'));

-- fiscal_periods, document_sequences, audit_log: read only for clients (changes via functions / triggers).

-- ---------------------------------------------------------------------
-- Grants. Supabase's default privileges hand ALL to anon/authenticated,
-- so reset explicitly; RLS above is the real gate.
-- ---------------------------------------------------------------------
revoke all on all tables    in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

grant usage on schema public to authenticated;
grant select on all tables in schema public to authenticated;
grant insert, update, delete on
  tenants, tenant_users, firms, firm_users, firm_clients, accounts, contacts, tax_codes,
  bank_accounts, bank_import_batches, bank_transactions, documents, document_lines,
  payments, payment_allocations, journal_entries, journal_lines
  to authenticated;
-- tenants/firms are created by onboard_tenant(); no client INSERT/DELETE policy exists for them.

grant execute on function
  user_tenant_access(), user_tenant_ids(), user_firm_ids(), user_firm_admin_ids(),
  user_tenant_role(uuid), user_can_lock(uuid), has_tenant_role(uuid, text), role_rank(text),
  tax_rate_on(uuid, date), tax_parameter_on(text, date),
  document_gross(uuid), document_outstanding(uuid, date),
  onboard_tenant(text, text, uuid, boolean, boolean, boolean, text, int, uuid, text, uuid, date),
  clone_coa_template(uuid, uuid), ensure_fiscal_year(uuid, date), set_period_status(uuid, text),
  post_journal_entry(uuid), reverse_entry(uuid, date), post_document(uuid), post_payment(uuid),
  match_bank_transaction(uuid, uuid, uuid), unmatch_bank_transaction(uuid),
  ledger_lines(uuid, text), report_trial_balance(uuid, date, date, text),
  report_profit_and_loss(uuid, date, date, text), report_balance_sheet(uuid, date, text),
  report_gl_detail(uuid, date, date, text, uuid), report_ageing(uuid, date, text),
  report_mira_schedule(uuid, date, date), report_mira_output_statement(uuid, date, date),
  report_mira_input_statement(uuid, date, date), report_invoice_issue_compliance(uuid, date, date)
  to authenticated;

-- audit_log is append-only for EVERY role (triggers also block the owner).
revoke update, delete, truncate on audit_log from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke update, delete, truncate on audit_log from service_role;
  end if;
end $$;
