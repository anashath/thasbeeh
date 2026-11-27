-- Acceptance tests 11, 14 + balance sheet, GL, ageing, MIRA schedule, compliance, bank, onboarding
select t.as_system();

-- ============ books for tenant G (clean) ============
do $$
declare G uuid := t.id('G'); c uuid := t.id('cust_G'); v uuid := t.id('vend_G'); bk uuid := t.id('bank_G');
        i1 uuid; i2 uuid; cn uuid; r1 uuid;
begin
  perform t.as_user('owner_g');
  i1 := t.draft_doc(G, 'invoice', c, date '2027-04-05', date '2027-04-05', '[{"a":"4000","price":1000,"tax":"GGST_STD"}]');
  perform post_document(i1);
  perform t.reg('G_i1', i1);

  -- ===== 11a. unpaid invoice: cash-basis P&L shows nothing; accrual shows it =====
  perform t.eq('11a cash P&L for an UNPAID invoice shows nothing',
     (select count(*) from report_profit_and_loss(G, date '2027-04-01', date '2027-04-30', 'cash')), 0::bigint);
  perform t.eq('11b accrual P&L shows 1000.00 income',
     (select amount from report_profit_and_loss(G, date '2027-04-01', date '2027-04-30', 'accrual') where code = '4000'), 1000.00::numeric);

  -- ===== 11c. half paid -> 50% on the payment date =====
  r1 := t.draft_payment(G, 'receipt', c, bk, date '2027-04-20', 540, jsonb_build_array(jsonb_build_object('doc', i1, 'amt', 540)));
  perform post_payment(r1);
  perform t.eq('11c half-paid invoice: cash income = 500.00 (50%)',
     (select amount from report_profit_and_loss(G, date '2027-04-01', date '2027-04-30', 'cash') where code = '4000'), 500.00::numeric);
  perform t.eq('11d ... output GST recognised 50% (20.00 on 40.00)... as liability balance',
     (select amount from report_balance_sheet(G, date '2027-04-30', 'cash') where code = '2200'), 40.00::numeric);
  perform t.eq('11e ... accrual still shows the full 1000.00',
     (select amount from report_profit_and_loss(G, date '2027-04-01', date '2027-04-30', 'accrual') where code = '4000'), 1000.00::numeric);
  perform t.eq('11f cash: 50% of income not visible before the payment date',
     (select count(*) from report_profit_and_loss(G, date '2027-04-01', date '2027-04-19', 'cash')), 0::bigint);

  -- ===== 11g. fully paid -> 100% (second half on its own date) =====
  perform post_payment(t.draft_payment(G, 'receipt', c, bk, date '2027-05-10', 540, jsonb_build_array(jsonb_build_object('doc', i1, 'amt', 540))));
  perform t.eq('11g fully paid: April cash income stays 500.00', (select amount from report_profit_and_loss(G, date '2027-04-01', date '2027-04-30', 'cash') where code = '4000'), 500.00::numeric);
  perform t.eq('11h fully paid: May cash income 500.00 on 2027-05-10', (select amount from report_profit_and_loss(G, date '2027-05-01', date '2027-05-31', 'cash') where code = '4000'), 500.00::numeric);
  perform t.eq('11i fully paid: total cash income = 100% = 1000.00', (select amount from report_profit_and_loss(G, date '2027-04-01', date '2027-05-31', 'cash') where code = '4000'), 1000.00::numeric);
  perform t.eq('11j GL detail (cash) dates the second half on the payment date',
     (select array_agg(entry_date order by entry_date) from report_gl_detail(G, date '2027-04-01', date '2027-05-31', 'cash', t.acct(G, '4000'))),
     array[date '2027-04-20', date '2027-05-10']);
  perform t.eq('11k cash AR nets to zero when paid', (select coalesce(sum(amount), 0) from report_balance_sheet(G, date '2027-05-31', 'cash') where code = '1100'), 0.00::numeric);

  -- ===== rounding stress: 333.33 + 8% paid in three equal slices =====
  i2 := t.draft_doc(G, 'invoice', c, date '2027-04-06', date '2027-04-06', '[{"a":"4000","price":333.33,"tax":"GGST_STD"}]');
  perform post_document(i2);
  perform post_payment(t.draft_payment(G, 'receipt', c, bk, date '2027-04-21', 120, jsonb_build_array(jsonb_build_object('doc', i2, 'amt', 120))));
  perform post_payment(t.draft_payment(G, 'receipt', c, bk, date '2027-04-22', 120, jsonb_build_array(jsonb_build_object('doc', i2, 'amt', 120))));
  perform t.ok('11l partial slices: cash TB still balances',
     (select sum(closing) = 0 and sum(debit) = sum(credit) from report_trial_balance(G, date '2027-04-01', date '2027-04-22', 'cash')));
  perform post_payment(t.draft_payment(G, 'receipt', c, bk, date '2027-04-23', 120, jsonb_build_array(jsonb_build_object('doc', i2, 'amt', 120))));
  perform t.eq('11m three slices add back to exactly 333.33',
     (select sum(credit - debit) from ledger_lines(G, 'cash') where source_id = i2 and account_id = t.acct(G, '4000')), 333.33::numeric);
  perform t.eq('11n 3 payments of 120 settle gross 360.00: cash income total 1333.33 (incl. first invoice)',
     (select amount from report_profit_and_loss(G, date '2027-04-01', date '2027-05-31', 'cash') where code = '4000'), 1333.33::numeric);

  -- credit note, zero + exempt sales, bills for the MIRA schedule
  cn := t.draft_doc(G, 'credit_note', c, date '2027-04-25', date '2027-04-25', '[{"a":"4000","price":100,"tax":"GGST_STD"}]', 'MVR', 1, i1);
  perform post_document(cn);
  perform post_document(t.draft_doc(G, 'invoice', c, date '2027-04-12', date '2027-04-12', '[{"a":"4000","price":200,"tax":"ZERO"}]'));
  perform post_document(t.draft_doc(G, 'invoice', c, date '2027-04-13', date '2027-04-13', '[{"a":"4000","price":100,"tax":"EXEMPT"}]'));
  perform post_document(t.draft_doc(G, 'bill', v, date '2027-04-14', date '2027-04-14', '[{"a":"6200","price":400,"tax":"GGST_STD"}]', 'MVR', 1, null, 'SUP-1'));
  perform post_document(t.draft_doc(G, 'bill', v, date '2027-04-15', date '2027-04-15', '[{"a":"6200","price":100,"tax":"GGST_STD","recov":false}]', 'MVR', 1, null, 'SUP-2'));
  -- compliance: supplied 04-01, invoiced 04-09 (8 days) / supplied 04-08, invoiced 04-10 (2 days)
  perform post_document(t.draft_doc(G, 'invoice', c, date '2027-04-01', date '2027-04-09', '[{"a":"4000","price":10}]'));
  perform post_document(t.draft_doc(G, 'invoice', c, date '2027-04-08', date '2027-04-10', '[{"a":"4000","price":10}]'));
  -- unapplied receipt on account + bill payment
  perform post_payment(t.draft_payment(G, 'receipt', c, bk, date '2027-05-15', 50));
  perform post_payment(t.draft_payment(G, 'payment', v, bk, date '2027-05-20', 100,
        jsonb_build_array(jsonb_build_object('doc', (select id from documents where tenant_id = G and external_ref = 'SUP-1'), 'amt', 100))));
  -- an old unpaid invoice for ageing
  perform post_document(t.draft_doc(G, 'invoice', c, date '2027-01-10', date '2027-01-10', '[{"a":"4000","price":100}]'));
end $$;
select t.as_system();

-- ===== MIRA 205/206 schedule (G, April 2027, monthly) =====
do $$
declare G uuid := t.id('G'); r record;
begin
  select * into r from report_mira_schedule(G, date '2027-04-01', date '2027-04-30');
  perform t.eq('M1 period', r.period_start::text || '..' || r.period_end::text || ' ' || r.activity, '2027-04-01..2027-04-30 GGST');
  perform t.eq('M2 standard-rated sales 1233 (1000 + 333.33 - 100 credit note; untaxed invoices excluded)', r.standard_sales, 1233::numeric);
  perform t.eq('M3 zero-rated sales',   r.zero_sales, 200::numeric);
  perform t.eq('M4 exempt sales',       r.exempt_sales, 100::numeric);
  perform t.eq('M5 output tax (80 + 26.67 - 8 = 98.67)', r.output_tax, 99::numeric);
  perform t.eq('M6 taxable purchases', r.taxable_purchases, 500::numeric);
  perform t.eq('M7 input tax: only recoverable (32)', r.input_tax, 32::numeric);
  perform t.eq('M8 net payable = output - input', r.net_payable, 67::numeric);
  perform t.eq('M9 whole rufiyaa only', (select bool_and(standard_sales = trunc(standard_sales) and output_tax = trunc(output_tax)) from report_mira_schedule(G, date '2027-01-01', date '2027-12-31')), true);
  perform t.ok('M10 output statement lists customer TIN, number, date and shows the credit note negative',
     (select bool_and(customer_tin = 'CT-G') and bool_or(doc_type = 'credit_note' and net = -100 and tax = -8)
        from report_mira_output_statement(G, date '2027-04-01', date '2027-04-30')));
  perform t.ok('M11 input statement uses the supplier''s own reference and TIN',
     (select bool_and(supplier_tin = 'VT-G') and bool_or(document_no = 'SUP-1' and net = 400 and tax = 32) and bool_or(document_no = 'SUP-2' and tax = 0)
        from report_mira_input_statement(G, date '2027-04-01', date '2027-04-30')));
  perform t.eq('M12 quarterly filer groups by calendar quarter',
     (select period_start::text || '..' || period_end::text from report_mira_schedule(t.id('B'), date '2027-01-01', date '2027-12-31') limit 1), '2027-01-01..2027-03-31');
  -- compliance flag
  perform t.eq('M13 late-issued invoices flagged (8 days > 3), 2-day one is not',
     (select count(*) || ':' || min(days_to_issue) || ':' || min(deadline_days) from report_invoice_issue_compliance(G, date '2027-04-01', date '2027-04-30')), '1:8:3');
  perform t.ok('M14 compliance flag never blocked posting', exists (select 1 from documents where tenant_id = G and issue_date - supply_date = 8 and status = 'posted'));
end $$;

-- ===== ageing =====
do $$
declare G uuid := t.id('G'); r record;
begin
  -- as at 2027-04-30: the old invoice (due 2027-02-09) is 80 days overdue; i1's open half is not yet due (due 2027-05-05)
  select * into r from report_ageing(G, date '2027-04-30', 'ar') where contact_id = t.id('cust_G');
  perform t.eq('AG1 61-90 bucket holds the old invoice', r.d61_90, 100.00::numeric);
  perform t.eq('AG2 not-due bucket: i1 1080-540 paid-108 CN=432, zero 200, exempt 100, two 10s', r.not_due, 752.00::numeric);
  perform t.eq('AG3 as at 2027-06-30 the old invoice is 90+', (select d90_plus from report_ageing(G, date '2027-06-30', 'ar') where contact_id = t.id('cust_G')), 100.00::numeric);
  perform t.eq('AG4 unapplied receipt shown negative', (select unapplied from report_ageing(G, date '2027-06-30', 'ar') where contact_id = t.id('cust_G')), -50.00::numeric);
  perform t.eq('AG5 AR ageing total reconciles to control account 1100',
     (select total from report_ageing(G, date '2027-06-30', 'ar') where contact_id = t.id('cust_G')),
     (select closing from report_trial_balance(G, date '2027-01-01', date '2027-06-30') where code = '1100'));
  perform t.eq('AG6 AP ageing: bill 432 - 100 paid = 332 outstanding on SUP-1, + 108 on SUP-2 = 440',
     (select total from report_ageing(G, date '2027-06-30', 'ap') where contact_id = t.id('vend_G')), 440.00::numeric);
  perform t.eq('AG7 AP ageing reconciles to control account 2000',
     (select total from report_ageing(G, date '2027-06-30', 'ap') where contact_id = t.id('vend_G')),
     (select -closing from report_trial_balance(G, date '2027-01-01', date '2027-06-30') where code = '2000'));
end $$;

-- ===== 14. trial balance nets to zero for any tenant and range, both bases =====
do $$
declare tn text; b text; rng date[]; ranges date[][] := array[
   array[date '2020-01-01', date '2024-12-31'], array[date '2025-01-01', date '2027-12-31'],
   array[date '2027-02-01', date '2027-02-28'], array[date '2027-04-10', date '2027-05-20'], array[date '2027-04-22', date '2027-04-22']];
   i int;
begin
  perform t.as_system();
  foreach tn in array array['A','B','G','C'] loop
    foreach b in array array['accrual','cash'] loop
      for i in 1..array_length(ranges, 1) loop
        perform t.ok(format('14 TB nets to zero: tenant %s, %s, %s..%s', tn, b, ranges[i][1], ranges[i][2]),
          (select coalesce(sum(opening), 0) = 0 and coalesce(sum(debit), 0) = coalesce(sum(credit), 0) and coalesce(sum(closing), 0) = 0
             from report_trial_balance(t.id(tn), ranges[i][1], ranges[i][2], b)));
      end loop;
    end loop;
  end loop;
  perform t.as_user('owner_a');
  perform t.ok('14z same holds through RLS as the tenant owner',
     (select sum(closing) = 0 and sum(debit) = sum(credit) from report_trial_balance(t.id('A'), date '2027-01-01', date '2027-12-31', 'accrual')));
  perform t.as_system();
  -- balance sheet balances (assets = liabilities + equity incl. unclosed result)
  foreach tn in array array['A','G'] loop
    foreach b in array array['accrual','cash'] loop
      perform t.ok(format('14b balance sheet balances: tenant %s, %s', tn, b),
        (select sum(case when section = 'asset' then amount else -amount end) = 0 from report_balance_sheet(t.id(tn), date '2027-12-31', b)));
    end loop;
  end loop;
  -- GL detail running balance ends at the TB closing balance
  perform t.eq('14c GL running balance == TB closing for 1010 (accrual)',
     (select running_balance from report_gl_detail(t.id('G'), date '2027-01-01', date '2027-12-31', 'accrual', t.acct(t.id('G'), '1010')) order by entry_date desc, entry_number desc limit 1),
     (select closing from report_trial_balance(t.id('G'), date '2027-01-01', date '2027-12-31') where code = '1010'));
  perform t.ok('14d reversed entries stay in the ledger and net out (A TB still zero)',
     (select sum(closing) = 0 from report_trial_balance(t.id('A'), date '2027-02-01', date '2027-02-28')));
end $$;

-- ===== bank: dedupe + matching =====
do $$
declare G uuid := t.id('G'); bk uuid := t.id('bank_G'); tx uuid; pay uuid; n int; e uuid; ln uuid;
begin
  perform t.as_user('owner_g');
  pay := (select id from payments where tenant_id = G and date = date '2027-04-20');
  insert into bank_transactions (tenant_id, bank_account_id, date, description, amount, running_balance)
    values (G, bk, date '2027-04-20', 'DEP CUSTOMER G', 540, 1540) on conflict (bank_account_id, dedupe_key) do nothing;
  insert into bank_transactions (tenant_id, bank_account_id, date, description, amount, running_balance)
    values (G, bk, date '2027-04-20', 'DEP CUSTOMER G', 540, 1540) on conflict (bank_account_id, dedupe_key) do nothing;
  get diagnostics n = row_count;
  perform t.eq('BK1 re-importing the same row is de-duplicated', n, 0);
  insert into bank_transactions (tenant_id, bank_account_id, date, description, amount, running_balance)
    values (G, bk, date '2027-04-20', 'DEP CUSTOMER G', 540, 2080) on conflict (bank_account_id, dedupe_key) do nothing;
  perform t.eq('BK2 same date/amount/description but different running balance is kept', (select count(*) from bank_transactions where bank_account_id = bk), 2::bigint);
  select id into tx from bank_transactions where bank_account_id = bk and running_balance = 1540;
  perform t.throws('BK3 amount mismatch rejected', format('select match_bank_transaction(%L, %L)', (select id from bank_transactions where running_balance = 2080 and bank_account_id = bk),
        (select id from payments where tenant_id = G and date = date '2027-05-20')), '%amount mismatch%');
  perform t.lives('BK4 match bank line to receipt', format('select match_bank_transaction(%L, %L)', tx, pay));
  perform t.throws('BK5 already matched', format('select match_bank_transaction(%L, %L)', tx, pay), '%already matched%');
  perform t.throws('BK6 a payment can match only one bank line', format('select match_bank_transaction(%L, %L)', (select id from bank_transactions where running_balance = 2080 and bank_account_id = bk), pay), '%unique%');
  perform t.lives('BK7 unmatch', format('select unmatch_bank_transaction(%L)', tx));
  -- match to a manual journal line on the bank ledger account
  e := t.draft_entry(G, date '2027-06-01', '[{"a":"1010","dr":75},{"a":"4900","cr":75}]');
  perform post_journal_entry(e);
  select id into ln from journal_lines where entry_id = e and debit = 75;
  insert into bank_transactions (tenant_id, bank_account_id, date, description, amount) values (G, bk, date '2027-06-01', 'MISC', 75) returning id into tx;
  perform t.lives('BK8 match bank line to a manual journal line', format('select match_bank_transaction(%L, null, %L)', tx, ln));
  perform t.throws('BK9 must give exactly one target', format('select match_bank_transaction(%L)', tx), '%exactly one%');
end $$;
select t.as_system();

-- ===== onboarding: CoA clone, control accounts, fiscal year start =====
do $$
declare fnb uuid; ret uuid; v_fy uuid; n int; ten uuid;
begin
  perform t.as_system();
  ret := (select id from tenants where name = 'New Client');
  perform t.ok('O1 retail tenant gets base + retail accounts', (select count(*) filter (where code in ('1000','1400','4010','5000','6250')) = 5 from accounts where tenant_id = ret));
  perform t.ok('O2 ... and no services accounts', not exists (select 1 from accounts where tenant_id = ret and code in ('4020','1120','2700')));
  perform t.ok('O3 4010 returns & discounts is a contra income account', (select is_contra and type = 'income' from accounts where tenant_id = ret and code = '4010'));
  perform t.ok('O4 AR/AP are control accounts, nothing else is',
     (select array_agg(code order by code) = array['1100','2000'] from accounts where tenant_id = ret and is_control));
  perform t.ok('O5 contra assets flagged', (select count(*) = 2 from accounts where tenant_id = ret and is_contra and type = 'asset'));
  select count(*) into n from accounts where tenant_id = ret;
  perform t.eq('O6 cloning again is idempotent', clone_coa_template(ret, (select id from coa_templates where sector = 'retail')), 0);
  perform t.eq('O7 account count unchanged', (select count(*) from accounts where tenant_id = ret)::int, n);
  perform t.eq('O8 sequences created for all doc types', (select count(*) from document_sequences where tenant_id = ret), 7::bigint);
  perform t.eq('O9 12 monthly fiscal periods created', (select count(*) from fiscal_periods where tenant_id = ret), 12::bigint);

  ten := onboard_tenant('F&B Co', 'FB', (select id from coa_templates where sector = 'fnb'), true, true, false, 'monthly', 4, null, 'full', t.id('owner_g'), date '2027-02-10');
  perform t.ok('O10 F&B template accounts present', (select count(*) = 3 from accounts where tenant_id = ten and code in ('1420','2220','4030')));
  perform t.eq('O11 FY starting April: opening date 2027-02-10 -> FY 2026-04-01..2027-03-31',
     (select min(start_date)::text || '..' || max(end_date)::text from fiscal_periods where tenant_id = ten), '2026-04-01..2027-03-31');
  perform t.eq('O12 services template 4000 is "Service fees", F&B 4000 is "Food sales"',
     (select name from accounts where tenant_id = ten and code = '4000') || '/' || (select name from accounts where tenant_id = t.id('G') and code = '4000'), 'Food sales/Service fees');
  perform t.throws('O13 a tenant cannot enable GST regimes without being registered',
     'insert into tenants (name, gst_registered, gst_ggst) values (''bad'', false, true)', '%check constraint%');
  perform t.throws('O14 a tenant needs a firm or an owner',
     format('select onboard_tenant(%L, null, %L)', 'orphan', (select id from coa_templates where sector = 'retail')), '%firm or an owner%');
end $$;
select t.as_system();

-- ===== seeded parameters =====
select t.eq('PAR1 guesthouse Green Tax USD 6 in force on 2027-04-05', tax_parameter_on('green_tax_per_night_usd_guesthouse', date '2027-04-05'), 6::numeric);
select t.eq('PAR2 resort Green Tax USD 12', tax_parameter_on('green_tax_per_night_usd_resort', date '2027-04-05'), 12::numeric);
select t.eq('PAR3 Green Tax not defined before 2025', tax_parameter_on('green_tax_per_night_usd_guesthouse', date '2024-12-31'), null::numeric);
select t.eq('PAR4 TGST still 17% after 2026-10-01 (scope change, not a rate change)',
  tax_rate_on((select id from tax_codes where code = 'TGST_STD' and tenant_id is null), date '2026-10-01'), 17::numeric);
