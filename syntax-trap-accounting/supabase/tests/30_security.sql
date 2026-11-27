-- Acceptance tests 8, 9, 10 (+ firm access levels, direct-DML hardening)
select t.as_system();

-- ---- give tenant B a row in (almost) every table so isolation is meaningful ----
do $$
declare B uuid := t.id('B'); d uuid; p uuid; batch uuid; e uuid;
begin
  d := t.draft_doc(B, 'invoice', t.id('cust_B'), date '2027-02-01', date '2027-02-01', '[{"a":"4000","price":100,"tax":"GGST_STD"}]');
  perform post_document(d);
  p := t.draft_payment(B, 'receipt', t.id('cust_B'), t.id('bank_B'), date '2027-02-05', 108, jsonb_build_array(jsonb_build_object('doc', d, 'amt', 108)));
  perform post_payment(p);
  e := t.draft_entry(B, date '2027-02-06', '[{"a":"1000","dr":5},{"a":"4900","cr":5}]');
  perform post_journal_entry(e);
  insert into bank_import_batches (tenant_id, bank_account_id, filename, row_count) values (B, t.id('bank_B'), 'b.csv', 1) returning id into batch;
  insert into bank_transactions (tenant_id, bank_account_id, date, description, amount, import_batch_id)
    values (B, t.id('bank_B'), date '2027-02-05', 'DEP', 108, batch);
  insert into tax_codes (tenant_id, code, name, sector, treatment) values (B, 'B_ONLY', 'B private code', 'general', 'standard');
end $$;

-- ===== 8. tenant A user reads nothing of tenant B, on every table =====
do $$
declare tn text; n_sys bigint; n_a bigint; B uuid := t.id('B'); populated text[] := array[
  'accounts','fiscal_periods','contacts','documents','document_lines','payments','payment_allocations','bank_accounts',
  'bank_import_batches','bank_transactions','journal_entries','journal_lines','document_sequences','audit_log','tax_codes'];
begin
  for tn in select c.table_name from information_schema.columns c join information_schema.tables t2
              on t2.table_schema = c.table_schema and t2.table_name = c.table_name and t2.table_type = 'BASE TABLE'
            where c.table_schema = 'public' and c.column_name = 'tenant_id' order by 1 loop
    perform t.as_system();
    execute format('select count(*) from %I where tenant_id = $1', tn) into n_sys using B;
    if tn = any (populated) then perform t.ok('8a fixture has tenant-B rows in ' || tn, n_sys > 0); end if;
    perform t.as_user('owner_a');
    execute format('select count(*) from %I where tenant_id = $1', tn) into n_a using B;
    perform t.eq('8b tenant A user sees 0 tenant-B rows in ' || tn, n_a, 0::bigint);
    perform t.as_user('owner_b');
    execute format('select count(*) from %I where tenant_id = $1', tn) into n_a using B;
    perform t.ok('8c tenant B owner still sees its own rows in ' || tn, n_a = n_sys, format('%s vs %s', n_a, n_sys));
  end loop;
  perform t.as_user('owner_a');
  perform t.eq('8d tenant row itself hidden', (select count(*) from tenants where id = B), 0::bigint);
  perform t.eq('8e tenant_users of B hidden', (select count(*) from tenant_users where tenant_id = B), 0::bigint);
  perform t.eq('8f A sees exactly its own tenant', (select array_agg(id) from tenants), array[t.id('A')]);
  perform t.eq('8g reports return nothing for a foreign tenant', (select count(*) from report_trial_balance(B, date '2027-01-01', date '2027-12-31')), 0::bigint);
  perform t.eq('8h ledger views return nothing for a foreign tenant', (select count(*) from v_ledger_accrual where tenant_id = B), 0::bigint);
  perform t.throws('8i cannot insert into another tenant',
     format('insert into contacts (tenant_id, type, name) values (%L, ''customer'', ''evil'')', B), '%row-level security%');
  update contacts set name = 'x' where tenant_id = B;
  get diagnostics n_a = row_count;
  perform t.eq('8j cannot update another tenant (0 rows)', n_a, 0::bigint);
  delete from contacts where tenant_id = B;
  get diagnostics n_a = row_count;
  perform t.eq('8k cannot delete another tenant''s rows (0 rows)', n_a, 0::bigint);
  perform t.as_system();
  perform t.ok('8m every public table has RLS enabled',
     not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity));
  perform t.ok('8n tables without tenant_id are only tenancy/reference tables',
     not exists (select 1 from information_schema.tables t2 where t2.table_schema = 'public' and t2.table_type = 'BASE TABLE'
                   and t2.table_name not in ('firms','firm_users','tenants','coa_templates','coa_template_accounts','tax_rates','tax_parameters')
                   and not exists (select 1 from information_schema.columns c where c.table_schema = 'public'
                                     and c.table_name = t2.table_name and c.column_name = 'tenant_id')));
end $$;

-- foreign draft: a real cross-tenant post attempt
do $$
declare e uuid;
begin
  perform t.as_system();
  e := t.draft_entry(t.id('B'), date '2027-02-07', '[{"a":"1000","dr":5},{"a":"4900","cr":5}]', 'b draft');
  perform t.reg('B_posted_entry', (select id from journal_entries where tenant_id = t.id('B') and status = 'posted' limit 1));
  perform t.as_user('acct_a');
  perform t.throws('8o accountant of A cannot post B''s draft', format('select post_journal_entry(%L)', e), '%insufficient privilege%');
  perform t.throws('8p ... nor reverse B''s entry', format('select reverse_entry(%L)', t.id('B_posted_entry')), '%insufficient privilege%');
  perform t.as_anon();
  perform t.throws('8q anon has no table access', 'select count(*) from tenants', '%permission denied%');
  perform t.throws('8r anon cannot call RPCs', format('select post_journal_entry(%L)', e), '%permission denied%');
  perform t.as_system();
end $$;

-- ===== 9. firm users see exactly their firm's client tenants =====
do $$
begin
  perform t.as_user('firm_admin');
  perform t.eq('9a firm admin sees exactly firm_clients tenants',
     (select array_agg(id order by id) from tenants), (select array_agg(x order by x) from unnest(array[t.id('C'), t.id('D'), t.id('E')]) x));
  perform t.eq('9b firm accountant sees the same set', (select count(*) from tenants), 3::bigint);
  perform t.as_user('firm_acct');
  perform t.eq('9c ... (accountant)', (select array_agg(id order by id) from tenants), (select array_agg(x order by x) from unnest(array[t.id('C'), t.id('D'), t.id('E')]) x));
  perform t.as_user('firm_viewer');
  perform t.eq('9d ... (firm viewer)', (select count(*) from tenants), 3::bigint);
  perform t.as_user('firm2_user');
  perform t.eq('9e other firm sees only its own client', (select array_agg(id) from tenants), array[t.id('F')]);
  perform t.as_user('nobody');
  perform t.eq('9f user with no access sees nothing', (select count(*) from tenants), 0::bigint);
  perform t.as_user('firm_admin');
  perform t.eq('9g firm sees none of tenant A/B/G data', (select count(*) from contacts where tenant_id in (t.id('A'), t.id('B'), t.id('G'))), 0::bigint);
  perform t.eq('9h firm sees its client''s accounts', (select count(*) > 30 from accounts where tenant_id = t.id('C')), true);
  perform t.eq('9i firm_clients visible only for own firm', (select count(distinct firm_id) from firm_clients), 1::bigint);
  perform t.as_system();
  -- removing the link removes access immediately
  delete from firm_clients where firm_id = t.id('firm1') and tenant_id = t.id('E');
  perform t.as_user('firm_admin');
  perform t.eq('9j access disappears when firm_clients row is removed', (select count(*) from tenants), 2::bigint);
  perform t.as_system();
  insert into firm_clients (firm_id, tenant_id, access_level) values (t.id('firm1'), t.id('E'), 'read');
end $$;

-- ===== 10. roles =====
do $$
declare A uuid := t.id('A'); e uuid; dd uuid; p uuid;
begin
  -- clerk
  perform t.reg('A_posted_entry', (select id from journal_entries where tenant_id = A and status = 'posted' limit 1));
  perform t.as_user('clerk_a');
  e  := t.draft_entry(A, date '2027-04-02', '[{"a":"1000","dr":20},{"a":"4900","cr":20}]');
  dd := t.draft_doc(A, 'invoice', t.id('cust_A'), date '2027-04-02', date '2027-04-02', '[{"a":"4000","price":10}]');
  perform t.ok('10a clerk can create drafts (journal, invoice)', e is not null and dd is not null);
  perform t.throws('10b clerk cannot post a journal',  format('select post_journal_entry(%L)', e), '%insufficient privilege%');
  perform t.throws('10c clerk cannot post a document', format('select post_document(%L)', dd), '%insufficient privilege%');
  perform t.throws('10d clerk cannot reverse', format('select reverse_entry(%L)', t.id('A_posted_entry')), '%insufficient privilege%');
  perform t.throws('10e clerk cannot lock a period', format('select set_period_status(%L, ''locked'')', (select id from fiscal_periods where tenant_id = A and start_date = date '2027-05-01')), '%insufficient privilege%');
  perform t.throws('10f clerk cannot flip status to posted by direct UPDATE (trigger role check)',
     format('update journal_entries set status = ''posted'' where id = %L', e), '%insufficient privilege%');
  perform t.throws('10g clerk cannot insert an entry with a non-manual source',
     format('insert into journal_entries (tenant_id, date, source) values (%L, date ''2027-04-02'', ''invoice'')', A), '%row-level security%');
  perform t.throws('10h clerk cannot edit the chart of accounts', format('insert into accounts (tenant_id, code, name, type, ifrs_class) values (%L, ''9999'', ''x'', ''asset'', ''x'')', A), '%row-level security%');
  perform t.throws('10i clerk cannot post a payment',
     format('select post_payment(%L)', t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bank_A'), date '2027-04-02', 5)), '%insufficient privilege%');
  perform t.throws('10k clerk cannot grant themselves a role',
     format('insert into tenant_users (tenant_id, user_id, role) values (%L, %L, ''owner'')', A, t.id('nobody')), '%row-level security%');
  -- viewer
  perform t.as_user('viewer_a');
  perform t.eq('10l viewer can read', (select count(*) > 0 from journal_entries where tenant_id = A), true);
  perform t.throws('10m viewer cannot create a contact', format('insert into contacts (tenant_id, type, name) values (%L, ''customer'', ''v'')', A), '%row-level security%');
  perform t.throws('10n viewer cannot create a draft entry', format('select t.draft_entry(%L, date ''2027-04-02'', %L)', A, '[{"a":"1000","dr":1},{"a":"4900","cr":1}]'), '%row-level security%');
  perform t.throws('10o viewer cannot post', format('select post_journal_entry(%L)', e), '%insufficient privilege%');
  -- accountant / owner
  perform t.as_user('acct_a');
  perform t.lives('10p accountant posts a journal', format('select post_journal_entry(%L)', e));
  perform t.lives('10q accountant posts a document', format('select post_document(%L)', dd));
  perform t.lives('10r accountant posts a payment',
     format('select post_payment(%L)', t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bank_A'), date '2027-04-03', 5)));
  perform t.as_user('owner_a');
  perform t.lives('10s owner posts', format('select post_journal_entry(%L)', t.draft_entry(A, date '2027-04-03', '[{"a":"1000","dr":1},{"a":"4900","cr":1}]')));
  perform t.lives('10t owner can manage tenant_users', format('insert into tenant_users (tenant_id, user_id, role) values (%L, %L, ''viewer'')', A, t.id('nobody')));
  perform t.as_system();
  delete from tenant_users where user_id = t.id('nobody');
end $$;

-- ===== firm access levels: full / review / read, firm_viewer cap =====
do $$
declare tc uuid := t.id('C'); td uuid := t.id('D'); te uuid := t.id('E'); e uuid; pd uuid; pe uuid;
begin
  perform t.as_system();
  select id into pd from fiscal_periods where tenant_id = td and start_date = date '2027-06-01';
  select id into pe from fiscal_periods where tenant_id = te and start_date = date '2027-06-01';
  -- full -> accountant
  perform t.as_user('firm_acct');
  e := t.draft_entry(tc, date '2027-03-03', '[{"a":"1000","dr":9},{"a":"4900","cr":9}]');
  perform t.lives('F1 firm accountant on a FULL client can post', format('select post_journal_entry(%L)', e));
  perform t.lives('F2 ... and lock periods', format('select set_period_status(%L, ''locked'')', (select id from fiscal_periods where tenant_id = tc and start_date = date '2027-05-01')));
  -- review -> viewer + lock
  perform t.throws('F3 REVIEW client: cannot create entries (viewer)', format('select t.draft_entry(%L, date ''2027-03-03'', %L)', td, '[{"a":"1000","dr":9},{"a":"4900","cr":9}]'), '%row-level security%');
  perform t.as_system();
  e := t.draft_entry(td, date '2027-03-03', '[{"a":"1000","dr":9},{"a":"4900","cr":9}]');
  perform t.as_user('firm_acct');
  perform t.throws('F4 REVIEW client: cannot post', format('select post_journal_entry(%L)', e), '%insufficient privilege%');
  perform t.lives('F5 REVIEW client: CAN lock a period', format('select set_period_status(%L, ''locked'')', pd));
  -- read -> viewer, no lock
  perform t.throws('F6 READ client: cannot lock', format('select set_period_status(%L, ''locked'')', pe), '%not allowed to lock%');
  perform t.eq('F7 READ client: can read', (select count(*) > 0 from accounts where tenant_id = te), true);
  -- firm_viewer capped at viewer even on a FULL client
  perform t.as_system();
  e := t.draft_entry(tc, date '2027-03-04', '[{"a":"1000","dr":9},{"a":"4900","cr":9}]');
  perform t.as_user('firm_viewer');
  perform t.throws('F8 firm_viewer cannot post even on a FULL client', format('select post_journal_entry(%L)', e), '%insufficient privilege%');
  perform t.throws('F9 firm_viewer cannot lock even on a REVIEW client', format('select set_period_status(%L, ''open'')', pd), '%not allowed to lock%');
  -- firm admin manages firm_users; accountant does not
  perform t.as_user('firm_acct');
  perform t.throws('F10 firm accountant cannot add firm users', format('insert into firm_users values (%L, %L, ''firm_admin'')', t.id('firm1'), t.id('nobody')), '%row-level security%');
  perform t.as_user('firm_admin');
  perform t.lives('F11 firm admin can add firm users', format('insert into firm_users values (%L, %L, ''firm_viewer'')', t.id('firm1'), t.id('nobody')));
  perform t.as_system();
  delete from firm_users where user_id = t.id('nobody');
  -- onboarding by firm users
  perform t.as_user('firm_admin');
  perform t.lives('F12 firm admin can onboard a client', format('select onboard_tenant(%L, ''X'', %L, true, true, false, ''monthly'', 1, %L)', 'New Client', (select id from coa_templates where sector = 'retail'), t.id('firm1')));
  perform t.lives('F12b firm admin can onboard a REVIEW-level client (internal setup is not blocked by the resulting viewer role)',
     format('select onboard_tenant(%L, ''X'', %L, true, true, false, ''monthly'', 1, %L, ''review'')', 'Review Client', (select id from coa_templates where sector = 'retail'), t.id('firm1')));
  perform t.ok('F12c ... and it has its CoA and periods', (select count(*) > 30 from accounts a join tenants x on x.id = a.tenant_id where x.name = 'Review Client')
                                                       and (select count(*) = 12 from fiscal_periods f join tenants x on x.id = f.tenant_id where x.name = 'Review Client'));
  perform t.throws('F12d clients cannot call the internal helpers', format('select clone_coa_template_core(%L, %L)', t.id('C'), (select id from coa_templates where sector = 'retail')), '%permission denied%');
  perform t.as_user('firm_viewer');
  perform t.throws('F13 firm viewer cannot onboard clients', format('select onboard_tenant(%L, ''X'', %L, true, true, false, ''monthly'', 1, %L)', 'Nope', (select id from coa_templates where sector = 'retail'), t.id('firm1')), '%only firm admins%');
  perform t.as_user('firm2_user');
  perform t.throws('F14 another firm cannot onboard into firm 1', format('select onboard_tenant(%L, ''X'', %L, true, true, false, ''monthly'', 1, %L)', 'Nope', (select id from coa_templates where sector = 'retail'), t.id('firm1')), '%only firm admins%');
  perform t.as_system();
end $$;
select t.as_system();
