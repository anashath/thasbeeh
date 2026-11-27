-- Acceptance tests 5, 6, 12 + posting of documents/payments, credit notes, FX, time of supply
select t.as_system();

-- ===== 5. rate by supply date =====
do $$
declare d1 uuid; d2 uuid; A uuid := t.id('A');
begin
  perform t.as_user('acct_a');
  d1 := t.draft_doc(A, 'invoice', t.id('cust_A'), date '2025-06-30', date '2025-06-30', '[{"a":"4000","price":100,"tax":"TGST_STD"}]');
  d2 := t.draft_doc(A, 'invoice', t.id('cust_A'), date '2025-07-01', date '2025-07-01', '[{"a":"4000","price":100,"tax":"TGST_STD"}]');
  perform t.lives('5a post invoice supplied 2025-06-30', format('select post_document(%L)', d1));
  perform t.lives('5b post invoice supplied 2025-07-01', format('select post_document(%L)', d2));
  perform t.eq('5c supply 2025-06-30 -> TGST 16%', (select tax_rate_applied from document_lines where document_id = d1), 16.000::numeric);
  perform t.eq('5d supply 2025-07-01 -> TGST 17%', (select tax_rate_applied from document_lines where document_id = d2), 17.000::numeric);
  perform t.eq('5e tax amounts 16.00 / 17.00', (select string_agg(tax::text, ',' order by document_id = d2) from document_lines where document_id in (d1, d2)), '16.00,17.00');
  perform t.eq('5f TGST output posted to 2210', (select credit from journal_lines jl join documents d on d.journal_entry_id = jl.entry_id
                                                  where d.id = d2 and jl.account_id = t.acct(A, '2210')), 17.00::numeric);
  perform t.eq('5g AR debited with gross', (select debit from journal_lines jl join documents d on d.journal_entry_id = jl.entry_id
                                             where d.id = d2 and jl.account_id = t.acct(A, '1100')), 117.00::numeric);
  perform t.reg('inv_2025_07_01', d2);
  -- GGST 6% / 8% boundary
  perform t.lives('5h GGST invoice 2022-12-31', format('select post_document(%L)',
    t.draft_doc(A, 'invoice', t.id('cust_A'), date '2022-12-31', date '2025-01-05', '[{"a":"4000","price":100,"tax":"GGST_STD"}]')));
  perform t.eq('5i GGST on 2022-12-31 is 6%', (select tax_rate_applied from document_lines dl join documents d on d.id = dl.document_id
                                                 where d.supply_date = date '2022-12-31' and d.tenant_id = A), 6.000::numeric);
end $$;

-- ===== 6. rate changes never touch posted lines =====
do $$
declare A uuid := t.id('A'); before_j numeric; d3 uuid;
begin
  perform t.as_system();
  select credit into before_j from journal_lines jl join documents d on d.journal_entry_id = jl.entry_id
   where d.id = t.id('inv_2025_07_01') and jl.account_id = t.acct(A, '2210');
  update tax_rates set rate = 20 where effective_from = date '2025-07-01'
     and tax_code_id = (select id from tax_codes where code = 'TGST_STD' and tenant_id is null);
  perform t.eq('6a posted line keeps 17% after the rate row changes',
    (select tax_rate_applied from document_lines where document_id = t.id('inv_2025_07_01')), 17.000::numeric);
  perform t.eq('6b posted tax amount unchanged', (select tax from document_lines where document_id = t.id('inv_2025_07_01')), 17.00::numeric);
  perform t.eq('6c posted journal unchanged', (select credit from journal_lines jl join documents d on d.journal_entry_id = jl.entry_id
        where d.id = t.id('inv_2025_07_01') and jl.account_id = t.acct(A, '2210')), before_j);
  perform t.as_user('acct_a');
  d3 := t.draft_doc(A, 'invoice', t.id('cust_A'), date '2025-07-15', date '2025-07-15', '[{"a":"4000","price":100,"tax":"TGST_STD"}]');
  perform t.lives('6d new document post', format('select post_document(%L)', d3));
  perform t.eq('6e a NEW document picks up the changed rate row', (select tax_rate_applied from document_lines where document_id = d3), 20.000::numeric);
  perform t.as_system();
  update tax_rates set rate = 17 where effective_from = date '2025-07-01'
     and tax_code_id = (select id from tax_codes where code = 'TGST_STD' and tenant_id is null);
  perform t.eq('6f earlier posted line still 17%', (select tax_rate_applied from document_lines where document_id = t.id('inv_2025_07_01')), 17.000::numeric);
end $$;

-- ===== 12. tax-inclusive arithmetic =====
do $$
declare A uuid := t.id('A'); d uuid; e uuid;
begin
  perform t.as_user('acct_a');
  d := t.draft_doc(A, 'invoice', t.id('cust_A'), date '2027-02-15', date '2027-02-15',
        '[{"a":"4000","price":108.00,"tax":"GGST_STD","incl":true},{"a":"4000","price":117.00,"tax":"TGST_STD","incl":true}]');
  perform t.lives('12a post tax-inclusive invoice', format('select post_document(%L)', d));
  perform t.eq('12b MVR 108.00 @ 8%: tax 8.00 / net 100.00 / gross 108.00',
     (select tax::text || '/' || net::text || '/' || gross::text from document_lines where document_id = d and line_no = 1), '8.00/100.00/108.00');
  perform t.eq('12c MVR 117.00 @ 17%: tax 17.00 / net 100.00',
     (select tax::text || '/' || net::text from document_lines where document_id = d and line_no = 2), '17.00/100.00');
  select journal_entry_id into e from documents where id = d;
  perform t.eq('12d journal: AR Dr 225.00', (select debit from journal_lines where entry_id = e and account_id = t.acct(A, '1100')), 225.00::numeric);
  perform t.eq('12e journal: income Cr 200.00 (net)', (select sum(credit) from journal_lines where entry_id = e and account_id = t.acct(A, '4000')), 200.00::numeric);
  perform t.eq('12f journal: GGST 2200 Cr 8.00', (select credit from journal_lines where entry_id = e and account_id = t.acct(A, '2200')), 8.00::numeric);
  perform t.eq('12g journal: TGST 2210 Cr 17.00', (select credit from journal_lines where entry_id = e and account_id = t.acct(A, '2210')), 17.00::numeric);
  perform t.eq('12h entry balanced', (select sum(debit) - sum(credit) from journal_lines where entry_id = e), 0.00::numeric);
end $$;

-- ===== tax eligibility =====
select t.as_user('owner_b');
select t.throws('T1 tenant without TGST cannot use TGST codes',
  format('select post_document(%L)', t.draft_doc(t.id('B'), 'invoice', t.id('cust_B'), date '2027-02-01', date '2027-02-01',
         '[{"a":"4000","price":100,"tax":"TGST_STD"}]')), '%not enabled%');
select t.as_system();

-- ===== credit note, bill (input tax), irrecoverable tax =====
do $$
declare A uuid := t.id('A'); i1 uuid; cn uuid; cn2 uuid; b uuid; b2 uuid; e uuid;
begin
  perform t.as_user('acct_a');
  i1 := t.draft_doc(A, 'invoice', t.id('cust_A'), date '2027-02-20', date '2027-02-20', '[{"a":"4000","price":1000,"tax":"GGST_STD"}]');
  perform t.lives('N1 post invoice 1000 + 8%', format('select post_document(%L)', i1));
  perform t.reg('I1', i1);
  perform t.eq('N2 invoice gross 1080', document_gross(i1), 1080.00::numeric);
  cn := t.draft_doc(A, 'credit_note', t.id('cust_A'), date '2027-02-22', date '2027-02-22', '[{"a":"4000","price":500,"tax":"GGST_STD"}]', 'MVR', 1, i1);
  perform t.lives('N3 post credit note 500 + 8%', format('select post_document(%L)', cn));
  select journal_entry_id into e from documents where id = cn;
  perform t.eq('N4 credit note reverses direction: Cr AR 540', (select credit from journal_lines where entry_id = e and account_id = t.acct(A, '1100')), 540.00::numeric);
  perform t.eq('N5 credit note: Dr 2200 40', (select debit from journal_lines where entry_id = e and account_id = t.acct(A, '2200')), 40.00::numeric);
  perform t.eq('N6 invoice outstanding falls to 540', document_outstanding(i1), 540.00::numeric);
  cn2 := t.draft_doc(A, 'credit_note', t.id('cust_A'), date '2027-02-23', date '2027-02-23', '[{"a":"4000","price":600,"tax":"GGST_STD"}]', 'MVR', 1, i1);
  perform t.throws('N7 notes cannot exceed the original total', format('select post_document(%L)', cn2), '%exceed%');
  perform t.throws('N8 credit note must reference an invoice',
     format('select post_document(%L)', t.draft_doc(A, 'credit_note', t.id('cust_A'), date '2027-02-23', date '2027-02-23', '[{"a":"4000","price":1}]', 'MVR', 1,
            t.draft_doc(A, 'bill', t.id('vend_A'), date '2027-02-01', date '2027-02-01', '[{"a":"6200","price":10}]'))), '%must reference a posted invoice%');

  b := t.draft_doc(A, 'bill', t.id('vend_A'), date '2027-02-18', date '2027-02-18', '[{"a":"6200","price":400,"tax":"GGST_STD"}]', 'MVR', 1, null, 'SUP-77');
  perform t.lives('B1 post bill 400 + 8% input tax', format('select post_document(%L)', b));
  select journal_entry_id into e from documents where id = b;
  perform t.eq('B2 bill: Dr expense 400', (select debit from journal_lines where entry_id = e and account_id = t.acct(A, '6200')), 400.00::numeric);
  perform t.eq('B3 bill: Dr input tax 1300 32', (select debit from journal_lines where entry_id = e and account_id = t.acct(A, '1300')), 32.00::numeric);
  perform t.eq('B4 bill: Cr AP 432', (select credit from journal_lines where entry_id = e and account_id = t.acct(A, '2000')), 432.00::numeric);
  perform t.ok('B5 bill number is internal, supplier ref kept', (select number like 'BILL-%' and external_ref = 'SUP-77' from documents where id = b));
  perform t.reg('B_A', b);
  b2 := t.draft_doc(A, 'bill', t.id('vend_A'), date '2027-02-18', date '2027-02-18', '[{"a":"6200","price":100,"tax":"GGST_STD","recov":false}]');
  perform t.lives('B6 post bill with irrecoverable tax', format('select post_document(%L)', b2));
  select journal_entry_id into e from documents where id = b2;
  perform t.eq('B7 irrecoverable tax folded into expense (108)', (select debit from journal_lines where entry_id = e and account_id = t.acct(A, '6200')), 108.00::numeric);
  perform t.ok('B8 ... and no 1300 line', not exists (select 1 from journal_lines where entry_id = e and account_id = t.acct(A, '1300')));
  perform t.throws('B9 customer cannot be billed as a vendor',
     format('select post_document(%L)', t.draft_doc(A, 'bill', t.id('cust_A'), date '2027-02-18', date '2027-02-18', '[{"a":"6200","price":1}]')), '%is a customer%');
end $$;

-- ===== document/line immutability =====
do $$
declare d uuid := t.id('I1'); l uuid;
begin
  perform t.as_system();
  select id into l from document_lines where document_id = d limit 1;
  perform t.throws('D1 posted document cannot be edited',  format('update documents set memo = ''x'' where id = %L', d), '%immutable%');
  perform t.throws('D2 posted document line cannot be edited', format('update document_lines set unit_price = 1 where id = %L', l), '%immutable%');
  perform t.throws('D3 posted document line cannot be deleted', format('delete from document_lines where id = %L', l), '%immutable%');
  perform t.throws('D4 posted document cannot be deleted', format('delete from documents where id = %L', d), '%cannot be deleted%');
  perform t.throws('D5 document cannot be forced to posted without a journal',
    format('update documents set status = ''posted'', number = ''INV-X'' where id = %L',
      t.draft_doc(t.id('A'), 'invoice', t.id('cust_A'), date '2027-02-01', date '2027-02-01', '[{"a":"4000","price":1}]')), '%only be posted through post_document%');
  perform t.lives('D6 e-invoicing fields may be filled after posting', format('update documents set einvoice_uid = ''U1'', einvoice_status = ''queued'' where id = %L', d));
  perform t.throws('D7 documents cannot be inserted already posted',
    format('insert into documents (tenant_id, type, contact_id, status) values (%L, ''invoice'', %L, ''posted'')', t.id('A'), t.id('cust_A')), '%created as draft%');
end $$;

-- ===== payments: allocation rules, posting, reversal =====
do $$
declare A uuid := t.id('A'); i1 uuid := t.id('I1'); p uuid; e uuid; p2 uuid;
begin
  perform t.as_user('acct_a');
  p := t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bank_A'), date '2027-02-25', 600, jsonb_build_array(jsonb_build_object('doc', i1, 'amt', 541)));
  perform t.throws('P1 allocation above outstanding rejected', format('select post_payment(%L)', p), '%exceeds outstanding%');
  p := t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bank_A'), date '2027-02-25', 500, jsonb_build_array(jsonb_build_object('doc', i1, 'amt', 540)));
  perform t.throws('P2 allocations above payment amount rejected', format('select post_payment(%L)', p), '%exceed payment amount%');
  perform t.throws('P3 receipt cannot use a vendor-only contact',
     format('select post_payment(%L)', t.draft_payment(A, 'receipt', t.id('vend_A'), t.id('bank_A'), date '2027-02-25', 10)), '%cannot be used%');
  perform t.throws('P4 receipt cannot be allocated to a bill',
     format('select post_payment(%L)', t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bank_A'), date '2027-02-25', 10,
            jsonb_build_array(jsonb_build_object('doc', t.id('B_A'), 'amt', 10)))), '%allocation%invalid%');
  p := t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bank_A'), date '2027-02-25', 600, jsonb_build_array(jsonb_build_object('doc', i1, 'amt', 540)));
  perform t.lives('P5 receipt 600 (540 allocated, 60 on account) posts', format('select post_payment(%L)', p));
  select journal_entry_id into e from payments where id = p;
  perform t.eq('P6 Dr bank 600', (select debit from journal_lines where entry_id = e and account_id = t.acct(A, '1010')), 600.00::numeric);
  perform t.eq('P7 Cr AR 600 in two lines (540 + 60 on account)', (select sum(credit)::text || '/' || count(*)::text from journal_lines where entry_id = e and account_id = t.acct(A, '1100')), '600.00/2');
  perform t.eq('P8 invoice fully settled (credit note + receipt)', document_outstanding(i1), 0.00::numeric);
  update payments set amount = 1 where id = p;
  perform t.eq('P9a RLS: a user UPDATE of a posted payment changes nothing', (select amount from payments where id = p), 600.00::numeric);
  perform t.as_system();
  perform t.throws('P9 posted payment is immutable (trigger)', format('update payments set amount = 1 where id = %L', p), '%immutable%');
  perform t.throws('P10 posted allocation is immutable (trigger)', format('delete from payment_allocations where payment_id = %L', p), '%immutable%');
  perform t.as_user('acct_a');
  perform t.reg('RCT1', p);
  -- reversing the invoice while a payment is allocated is blocked; reversing the payment frees it
  perform t.throws('P11 cannot reverse an invoice with payments against it', format('select reverse_entry(%L, date ''2027-02-26'')', (select journal_entry_id from documents where id = i1)), '%reverse the payments%');
  perform t.lives('P12 reverse the receipt', format('select reverse_entry(%L, date ''2027-02-26'')', e));
  perform t.eq('P13 payment becomes void', (select status from payments where id = p), 'void');
  perform t.eq('P14 invoice outstanding restored to 540', document_outstanding(i1), 540.00::numeric);
  -- reversing a clean invoice voids the document
  p2 := t.draft_doc(A, 'invoice', t.id('cust_A'), date '2027-02-27', date '2027-02-27', '[{"a":"4000","price":50}]');
  perform t.lives('P15 post then reverse a clean invoice', format('select reverse_entry(post_document(%L), date ''2027-02-27'')', p2) );
  perform t.eq('P16 reversed invoice document is void', (select status from documents where id = p2), 'void');
  perform t.as_system();
  perform t.throws('P17 void document is immutable', format('update documents set memo = ''x'' where id = %L', p2), '%immutable%');
  perform t.as_user('acct_a');
  -- settle the remaining 540 properly so later report tests have a paid invoice
  perform t.lives('P18 receipt 540 against invoice', format('select post_payment(%L)',
     t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bank_A'), date '2027-02-28', 540, jsonb_build_array(jsonb_build_object('doc', i1, 'amt', 540)))));
end $$;

-- ===== time of supply: earlier receipt wins =====
do $$
declare A uuid := t.id('A'); d uuid; p uuid;
begin
  perform t.as_user('acct_a');
  d := t.draft_doc(A, 'invoice', t.id('cust_A'), date '2025-07-10', date '2025-07-10', '[{"a":"4000","price":100,"tax":"TGST_STD"}]');
  p := t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bank_A'), date '2025-06-20', 50, jsonb_build_array(jsonb_build_object('doc', d, 'amt', 50)));
  perform t.lives('S1 post invoice that has an earlier receipt allocated', format('select post_document(%L)', d));
  perform t.eq('S2 rate taken at the receipt date (16%), not the supply date (17%)', (select tax_rate_applied from document_lines where document_id = d), 16.000::numeric);
  perform t.eq('S3 tax point = receipt date', (select tax_point from documents where id = d), date '2025-06-20');
  perform t.lives('S4 the draft receipt then posts', format('select post_payment(%L)', p));
end $$;

-- ===== USD at a fixed rate per transaction =====
do $$
declare A uuid := t.id('A'); d uuid; e uuid; p uuid;
begin
  perform t.as_user('acct_a');
  d := t.draft_doc(A, 'invoice', t.id('cust_A'), date '2027-02-16', date '2027-02-16', '[{"a":"4000","price":100,"tax":"GGST_STD"}]', 'USD', 15.42);
  perform t.lives('U1 post USD invoice @15.42', format('select post_document(%L)', d));
  select journal_entry_id into e from documents where id = d;
  perform t.eq('U2 income MVR 1542.00', (select credit from journal_lines where entry_id = e and account_id = t.acct(A, '4000')), 1542.00::numeric);
  perform t.eq('U3 GST MVR 123.36', (select credit from journal_lines where entry_id = e and account_id = t.acct(A, '2200')), 123.36::numeric);
  perform t.eq('U4 AR MVR 1665.36 keeps USD 108.00',
     (select debit::text || '/' || amount_fx::text || '/' || currency from journal_lines where entry_id = e and account_id = t.acct(A, '1100')), '1665.36/108.00/USD');
  perform t.throws('U5 base-currency document must have fx 1',
     format('select post_document(%L)', t.draft_doc(A, 'invoice', t.id('cust_A'), date '2027-02-16', date '2027-02-16', '[{"a":"4000","price":1}]', 'MVR', 2)), '%fx_rate must be 1%');
  p := t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bankusd_A'), date '2027-03-02', 108, jsonb_build_array(jsonb_build_object('doc', d, 'amt', 108)), 'USD', 15.50);
  perform t.lives('U6 USD receipt @15.50 posts', format('select post_payment(%L)', p));
  select journal_entry_id into e from payments where id = p;
  perform t.eq('U7 Dr USD bank MVR 1674.00', (select debit from journal_lines where entry_id = e and account_id = t.acct(A, '1020')), 1674.00::numeric);
  perform t.eq('U8 Cr AR released at invoice rate 1665.36', (select credit from journal_lines where entry_id = e and account_id = t.acct(A, '1100')), 1665.36::numeric);
  perform t.eq('U9 realised FX gain 8.64 to 6900 (Cr)', (select credit from journal_lines where entry_id = e and account_id = t.acct(A, '6900')), 8.64::numeric);
  perform t.throws('U10 payment currency must match bank account currency',
     format('select post_payment(%L)', t.draft_payment(A, 'receipt', t.id('cust_A'), t.id('bankusd_A'), date '2027-03-02', 10)), '%differs from bank account currency%');
end $$;

-- ===== numbering: no gaps, no duplicates per tenant per type =====
select t.as_system();
select t.ok('NUM1 invoice numbers are contiguous from 1',
  (select count(*) = max(substr(number, 5)::int) and min(substr(number, 5)::int) = 1 and count(distinct number) = count(*)
     from documents where tenant_id = t.id('A') and type = 'invoice' and number is not null));
select t.eq('NUM2 sequence counter matches', (select next_value from document_sequences where tenant_id = t.id('A') and doc_type = 'invoice'),
  (select count(*) + 1 from documents where tenant_id = t.id('A') and type = 'invoice' and number is not null)::bigint);
