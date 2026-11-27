-- Acceptance tests 1, 2, 3, 4, 7, 15 (+ control accounts, immutability of documents)
select t.as_system();

-- ===== 1. unbalanced entry fails and rolls back =====
do $$
declare e uuid; seq_before bigint; seq_after bigint;
begin
  perform t.as_user('acct_a');
  select next_value into seq_before from document_sequences where tenant_id = t.id('A') and doc_type = 'journal';
  e := t.draft_entry(t.id('A'), date '2027-02-10', '[{"a":"1000","dr":100},{"a":"4900","cr":90}]');
  perform t.throws('1a unbalanced entry rejected by post_journal_entry', format('select post_journal_entry(%L)', e), '%unbalanced%');
  perform t.as_system();
  -- backstop: bypass the function and flip the status directly
  perform t.throws('1b unbalanced entry rejected by deferred constraint trigger',
                   format('update journal_entries set status = ''posted'' where id = %L', e), '%unbalanced%');
  perform t.eq('1c entry still draft after failed post', (select status from journal_entries where id = e), 'draft');
  perform t.ok('1d entry got no number', (select number is null from journal_entries where id = e));
  select next_value into seq_after from document_sequences where tenant_id = t.id('A') and doc_type = 'journal';
  perform t.eq('1e failed post consumed no document number', seq_after, seq_before);
  -- unbalanced AFTER posting: add a line to a balanced posted entry's draft sibling is blocked; inserting into posted is blocked
  perform t.reg('e_unbalanced', e);
end $$;

-- ===== 2. single-line entry fails =====
do $$
declare e uuid;
begin
  perform t.as_user('acct_a');
  e := t.draft_entry(t.id('A'), date '2027-02-10', '[{"a":"1000","dr":100}]');
  perform t.throws('2a single-line entry rejected (function)', format('select post_journal_entry(%L)', e), '%at least two lines%');
  perform t.as_system();
  perform t.throws('2b single-line entry rejected (constraint trigger)',
                   format('update journal_entries set status = ''posted'' where id = %L', e), '%at least two lines%');
end $$;

-- ===== 3. posted lines/entries immutable; reversal mirrors =====
do $$
declare e uuid; r uuid; ln uuid; v_orig_d numeric;
begin
  perform t.as_user('acct_a');
  e := t.draft_entry(t.id('A'), date '2027-02-11', '[{"a":"1000","dr":250},{"a":"4900","cr":250}]', 'immut');
  perform t.lives('3a balanced entry posts', format('select post_journal_entry(%L)', e));
  perform t.ok('3b posted entry has gap-free number', (select number ~ '^JE-[0-9]{5}$' and status = 'posted' from journal_entries where id = e));
  perform t.as_system();
  select id into ln from journal_lines where entry_id = e order by line_no limit 1;
  perform t.throws('3c update posted line fails',  format('update journal_lines set debit = 1, credit = 0 where id = %L', ln), '%immutable%');
  perform t.throws('3d delete posted line fails',  format('delete from journal_lines where id = %L', ln), '%immutable%');
  perform t.throws('3e insert line into posted entry fails',
                   format('insert into journal_lines (entry_id, tenant_id, line_no, account_id, debit) values (%L, %L, 9, %L, 5)', e, t.id('A'), t.acct(t.id('A'), '1000')), '%immutable%');
  perform t.throws('3f update posted entry fails', format('update journal_entries set memo = ''x'' where id = %L', e), '%immutable%');
  perform t.throws('3g delete posted entry fails', format('delete from journal_entries where id = %L', e), '%cannot be deleted%');
  perform t.throws('3h posted -> reversed without a mirror entry fails',
                   format('update journal_entries set status = ''reversed'' where id = %L', e), '%immutable%');

  perform t.as_user('acct_a');
  r := reverse_entry(e, date '2027-02-12');
  perform t.as_system();
  perform t.eq('3i original marked reversed', (select status from journal_entries where id = e), 'reversed');
  perform t.eq('3j reversal posted and linked', (select (status || ':' || (reverses_id = e)::text) from journal_entries where id = r), 'posted:true');
  perform t.ok('3k reversal lines mirror original',
    (select count(*) = 2 and bool_and(exists (select 1 from journal_lines o where o.entry_id = e and o.account_id = m.account_id
                                               and o.debit = m.credit and o.credit = m.debit)) from journal_lines m where m.entry_id = r));
  perform t.ok('3l net effect of entry + reversal is zero',
    (select sum(debit - credit) = 0 from journal_lines where entry_id in (e, r)));
  perform t.throws('3m cannot reverse twice', format('select reverse_entry(%L, date ''2027-02-13'')', e), '%only a posted entry%');
  perform t.throws('3n reversal entry cannot itself be reversed', format('select reverse_entry(%L, date ''2027-02-13'')', r), '%cannot itself be reversed%');
  perform t.throws('3o reversed entry is immutable', format('update journal_entries set memo = ''x'' where id = %L', e), '%immutable%');
end $$;

-- ===== 4. locked / closed / missing period =====
do $$
declare e uuid; p uuid;
begin
  select id into p from fiscal_periods where tenant_id = t.id('A') and start_date = date '2027-03-01';
  perform t.as_user('acct_a');
  e := t.draft_entry(t.id('A'), date '2027-03-10', '[{"a":"1000","dr":10},{"a":"4900","cr":10}]');
  perform t.lives('4a posting into an open period works (control)', format('select post_journal_entry(%L)', t.draft_entry(t.id('A'), date '2027-03-11', '[{"a":"1000","dr":10},{"a":"4900","cr":10}]')));
  perform t.lives('4b accountant locks the period', format('select set_period_status(%L, ''locked'')', p));
  perform t.throws('4c posting into a locked period fails', format('select post_journal_entry(%L)', e), '%locked%');
  perform t.as_system();
  perform t.throws('4d ... also via direct status update', format('update journal_entries set status = ''posted'' where id = %L', e), '%locked%');
  perform t.as_user('acct_a');
  perform t.lives('4e lock -> closed', format('select set_period_status(%L, ''locked'')', p));
  perform t.lives('4f closed', format('select set_period_status(%L, ''closed'')', p));
  perform t.throws('4g posting into a closed period fails', format('select post_journal_entry(%L)', e), '%closed%');
  perform t.throws('4h accountant cannot reopen a closed period', format('select set_period_status(%L, ''open'')', p), '%owner role required%');
  perform t.as_user('owner_a');
  perform t.lives('4i owner can step closed -> locked', format('select set_period_status(%L, ''locked'')', p));
  perform t.lives('4j ... and locked -> open', format('select set_period_status(%L, ''open'')', p));
  perform t.as_user('acct_a');
  perform t.lives('4k posting works again once reopened', format('select post_journal_entry(%L)', e));

  e := t.draft_entry(t.id('A'), date '2031-01-05', '[{"a":"1000","dr":10},{"a":"4900","cr":10}]');
  perform t.throws('4l posting where no period exists fails', format('select post_journal_entry(%L)', e), '%no fiscal period%');
  perform t.as_system();
  perform t.throws('4m overlapping fiscal periods rejected',
    format('insert into fiscal_periods (tenant_id, start_date, end_date) values (%L, date ''2027-03-15'', date ''2027-04-15'')', t.id('A')), '%exclusion%');
  perform t.throws('4n a period holding posted entries cannot be deleted',
    format('delete from fiscal_periods where id = %L', p), '%holds posted entries%');
end $$;

-- ===== 7. overlapping tax-rate ranges =====
select t.as_system();
select t.throws('7a overlapping rate range for one code rejected',
  $$insert into tax_rates (tax_code_id, rate, effective_from, effective_to)
    select id, 9, date '2024-01-01', date '2024-12-31' from tax_codes where code = 'GGST_STD' and tenant_id is null$$, '%exclusion%');
select t.throws('7b open-ended range overlapping an open-ended range rejected',
  $$insert into tax_rates (tax_code_id, rate, effective_from)
    select id, 9, date '2030-01-01' from tax_codes where code = 'TGST_STD' and tenant_id is null$$, '%exclusion%');
select t.lives('7c adjacent (non-overlapping) range accepted',
  $$insert into tax_rates (tax_code_id, rate, effective_from, effective_to)
    select id, 5, date '2000-01-01', date '2011-09-30' from tax_codes where code = 'ZERO' and tenant_id is null$$);

-- ===== control accounts / inactive accounts =====
do $$
declare e uuid; e2 uuid;
begin
  perform t.as_user('acct_a');
  perform t.throws('C1 manual line on AR control account rejected (no contact)',
    format('select t.draft_entry(%L, date ''2027-02-14'', %L)', t.id('A'), '[{"a":"1100","dr":10},{"a":"4900","cr":10}]'), '%contact_id%');
  perform t.throws('C2 manual line on AR control account rejected (even with contact)',
    format('select t.draft_entry(%L, date ''2027-02-14'', %L)', t.id('A'),
           json_build_array(json_build_object('a','1100','dr',10,'c',t.id('cust_A')), json_build_object('a','4900','cr',10))::text),
    '%control accounts accept lines only from documents%');
  perform t.as_system();
  update accounts set is_active = false where tenant_id = t.id('A') and code = '6300';
  perform t.as_user('acct_a');
  perform t.throws('C3 inactive account rejected', format('select t.draft_entry(%L, date ''2027-02-14'', %L)', t.id('A'),
           '[{"a":"6300","dr":10},{"a":"4900","cr":10}]'), '%inactive%');
  perform t.as_system();
  update accounts set is_active = true where tenant_id = t.id('A') and code = '6300';
end $$;

-- ===== 15. audit log =====
do $$
declare n0 bigint; n1 bigint; c uuid; tn text;
begin
  perform t.as_user('acct_a');
  select count(*) into n0 from audit_log where tenant_id = t.id('A');
  insert into contacts (tenant_id, type, name) values (t.id('A'), 'customer', 'Audit me') returning id into c;
  perform t.ok('15a insert writes an audit row', (select count(*) from audit_log where tenant_id = t.id('A') and table_name = 'contacts' and row_id = c::text and action = 'INSERT') = 1);
  update contacts set name = 'Audit me 2' where id = c;
  perform t.ok('15b update writes old+new', (select old_data ->> 'name' = 'Audit me' and new_data ->> 'name' = 'Audit me 2' and actor = t.id('acct_a')
                                              from audit_log where row_id = c::text and action = 'UPDATE'));
  delete from contacts where id = c;
  perform t.ok('15c delete writes an audit row', (select count(*) from audit_log where row_id = c::text and action = 'DELETE') = 1);
  perform t.as_system();
  -- every business table writes audit rows
  foreach tn in array array['tenants','accounts','fiscal_periods','contacts','documents','document_lines','payments',
                            'payment_allocations','bank_accounts','bank_transactions','journal_entries','journal_lines'] loop
    perform t.ok('15d audit trigger present on ' || tn,
      exists (select 1 from pg_trigger where tgrelid = ('public.' || tn)::regclass and tgname = 'zz_audit' and not tgisinternal));
  end loop;
  perform t.throws('15e audit_log UPDATE blocked (even for the owner role)', 'update audit_log set action = ''x''', '%append-only%');
  perform t.throws('15f audit_log DELETE blocked', 'delete from audit_log', '%append-only%');
  perform t.throws('15g audit_log TRUNCATE blocked', 'truncate audit_log', '%append-only%');
  perform t.ok('15h no role holds UPDATE/DELETE on audit_log',
    not exists (select 1 from information_schema.role_table_grants where table_name = 'audit_log' and table_schema = 'public'
                  and privilege_type in ('UPDATE','DELETE','TRUNCATE') and grantee in ('PUBLIC','anon','authenticated','service_role')));
  perform t.as_user('acct_a');
  perform t.throws('15i authenticated cannot write audit_log', 'insert into audit_log (table_name, action) values (''x'',''x'')', '%permission denied%');
end $$;
select t.as_system();
