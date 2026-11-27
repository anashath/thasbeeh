-- =====================================================================
-- 0009  Posting functions  (handoff section 6, items 4-6)
-- SECURITY DEFINER: each checks the caller's role itself, then does the
-- work in one transaction. The triggers in 0008 are the backstop.
-- =====================================================================

create function document_gross(p_doc uuid) returns numeric
language sql stable as $$
  select coalesce(sum(gross), 0) from document_lines where document_id = p_doc
$$;

-- Outstanding in DOCUMENT currency. p_as_at NULL = now.
-- gross - posted receipts/payments allocated - posted credit/debit notes against it.
create function document_outstanding(p_doc uuid, p_as_at date default null) returns numeric
language sql stable as $$
  select document_gross(d.id)
       - coalesce((select sum(a.amount) from payment_allocations a
                    join payments p on p.id = a.payment_id
                   where a.document_id = d.id and p.status = 'posted'
                     and (p_as_at is null or p.date <= p_as_at)), 0)
       - coalesce((select sum(document_gross(n.id)) from documents n
                   where n.related_document_id = d.id and n.status = 'posted'
                     and (p_as_at is null or n.issue_date <= p_as_at)), 0)
    from documents d where d.id = p_doc
$$;

create function account_id_by_code(p_tenant uuid, p_code text) returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  select id into v from accounts where tenant_id = p_tenant and code = p_code and is_active;
  if v is null then
    raise exception 'tenant % has no active account %', p_tenant, p_code using errcode = '23514';
  end if;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- post_journal_entry: manual (or import/module) draft -> posted
-- ---------------------------------------------------------------------
create function post_journal_entry(p_entry_id uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare e journal_entries%rowtype; v_d numeric; v_c numeric; v_n int;
begin
  select * into e from journal_entries where id = p_entry_id for update;
  if not found then raise exception 'journal entry % not found', p_entry_id using errcode = 'P0002'; end if;
  perform require_tenant_role(e.tenant_id, 'accountant');
  if e.status <> 'draft' then raise exception 'journal entry is already %', e.status; end if;
  select coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) into v_d, v_c, v_n
    from journal_lines where entry_id = e.id;
  if v_n < 2 then raise exception 'journal entry needs at least two lines' using errcode = '23514'; end if;
  if v_d <> v_c then
    raise exception 'journal entry is unbalanced: debits % <> credits %', v_d, v_c using errcode = '23514';
  end if;
  update journal_entries set status = 'posted' where id = e.id;
  return e.id;
end $$;

-- ---------------------------------------------------------------------
-- reverse_entry: mirror lines, link reverses_id, mark original reversed.
-- Reversing a document/payment entry also voids that document/payment.
-- ---------------------------------------------------------------------
create function reverse_entry(p_entry_id uuid, p_reversal_date date default current_date) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare e journal_entries%rowtype; v_new uuid;
begin
  select * into e from journal_entries where id = p_entry_id for update;
  if not found then raise exception 'journal entry % not found', p_entry_id using errcode = 'P0002'; end if;
  perform require_tenant_role(e.tenant_id, 'accountant');
  if e.status <> 'posted' then raise exception 'only a posted entry can be reversed (status is %)', e.status; end if;
  if e.reverses_id is not null then raise exception 'a reversal entry cannot itself be reversed'; end if;
  if p_reversal_date < e.date then raise exception 'reversal date precedes the entry date'; end if;

  if e.source in ('invoice','bill') then
    if exists (select 1 from payment_allocations a join payments p on p.id = a.payment_id
                where a.document_id = e.source_id and p.status = 'posted') then
      raise exception 'reverse the payments allocated to this document first';
    end if;
    if exists (select 1 from documents n where n.related_document_id = e.source_id and n.status = 'posted') then
      raise exception 'reverse the credit/debit notes against this document first';
    end if;
  end if;

  insert into journal_entries (tenant_id, date, source, source_id, memo, reverses_id)
  values (e.tenant_id, p_reversal_date, e.source, e.source_id,
          'Reversal of ' || coalesce(e.number, e.id::text), e.id)
  returning id into v_new;

  insert into journal_lines (entry_id, tenant_id, line_no, account_id, contact_id, debit, credit,
                             currency, fx_rate, amount_fx, tax_code_id, description)
  select v_new, tenant_id, line_no, account_id, contact_id, credit, debit,
         currency, fx_rate, amount_fx, tax_code_id, description
    from journal_lines where entry_id = e.id;

  update journal_entries set status = 'posted' where id = v_new;
  update journal_entries set status = 'reversed' where id = e.id;

  if e.source in ('invoice','bill') then
    update documents set status = 'void' where id = e.source_id and journal_entry_id = e.id;
  elsif e.source = 'payment' then
    update payments set status = 'void' where id = e.source_id and journal_entry_id = e.id;
  end if;
  return v_new;
end $$;

-- ---------------------------------------------------------------------
-- post_document
-- ---------------------------------------------------------------------
create function post_document(p_document_id uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  d documents%rowtype; t tenants%rowtype; c contacts%rowtype; o documents%rowtype;
  tc tax_codes%rowtype; l record;
  v_sales boolean; v_s int; v_k int;
  v_receipt date; v_point date; v_rate_date date;
  v_rate numeric; v_net numeric; v_tax numeric; v_gross numeric;
  v_ctrl uuid; v_in_acct uuid; v_out_acct uuid; v_gen_out uuid; v_tour_out uuid;
  v_num text; v_entry uuid; v_sum numeric; v_total numeric; v_last int; v_orig_type text;
begin
  select * into d from documents where id = p_document_id for update;
  if not found then raise exception 'document % not found', p_document_id using errcode = 'P0002'; end if;
  perform require_tenant_role(d.tenant_id, 'accountant');
  if d.status <> 'draft' then raise exception 'document is already %', d.status; end if;

  select * into t from tenants where id = d.tenant_id;
  select * into c from contacts where id = d.contact_id;
  v_sales := d.type in ('invoice','credit_note');
  v_s := case when d.type in ('invoice','bill') then 1 else -1 end;
  v_k := (case when v_sales then -1 else 1 end) * v_s;     -- Dr sign of net/tax lines

  if d.issue_date is null then raise exception 'issue_date is required to post' using errcode = '23514'; end if;
  if (v_sales and c.type = 'vendor') or (not v_sales and c.type = 'customer') then
    raise exception 'contact "%" is a % and cannot be used on a %', c.name, c.type, d.type using errcode = '23514';
  end if;
  if d.currency = t.base_currency and d.fx_rate <> 1 then
    raise exception 'fx_rate must be 1 for base-currency documents' using errcode = '23514';
  end if;
  if not exists (select 1 from document_lines where document_id = d.id) then
    raise exception 'document has no lines' using errcode = '23514';
  end if;

  -- credit/debit notes: linked original; rate = rate of the original supply
  if d.related_document_id is not null then
    select * into o from documents where id = d.related_document_id;
    v_orig_type := case d.type when 'credit_note' then 'invoice' else 'bill' end;
    if o.status <> 'posted' or o.contact_id <> d.contact_id or o.currency <> d.currency
       or o.type <> v_orig_type then
      raise exception 'a % must reference a posted % for the same contact and currency',
        d.type, v_orig_type using errcode = '23514';
    end if;
    v_rate_date := o.tax_point;
    v_point := o.tax_point;
  else
    -- time of supply: supply_date, or an earlier receipt already allocated to this draft
    select min(p.date) into v_receipt from payment_allocations a
      join payments p on p.id = a.payment_id
     where a.document_id = d.id and p.status in ('draft','posted');
    v_point := least(coalesce(d.supply_date, d.issue_date), coalesce(v_receipt, '9999-12-31'));
    v_rate_date := v_point;
  end if;

  -- price each line; stamp the rate on the line (rule 5)
  for l in select * from document_lines where document_id = d.id order by line_no loop
    v_rate := 0;
    if l.tax_code_id is not null then
      select * into tc from tax_codes
       where id = l.tax_code_id and (tenant_id is null or tenant_id = d.tenant_id);
      if not found then raise exception 'tax code not available to this tenant' using errcode = '23514'; end if;
      if tc.treatment <> 'out_of_scope' and not t.gst_registered then
        raise exception 'tenant is not GST registered; use an out-of-scope tax code' using errcode = '23514';
      end if;
      if (tc.sector = 'general' and not t.gst_ggst) or (tc.sector = 'tourism' and not t.gst_tgst) then
        raise exception 'tenant is not enabled for % (%)', tc.code, tc.sector using errcode = '23514';
      end if;
      v_rate := tax_rate_on(tc.id, v_rate_date);
    end if;
    if l.price_includes_tax then
      v_gross := round(l.qty * l.unit_price, 2);
      v_tax   := round(v_gross * v_rate / (100 + v_rate), 2);
      v_net   := v_gross - v_tax;
    else
      v_net   := round(l.qty * l.unit_price, 2);
      v_tax   := round(v_net * v_rate / 100, 2);
      v_gross := v_net + v_tax;
    end if;
    update document_lines set tax_rate_applied = v_rate, net = v_net, tax = v_tax, gross = v_gross
     where id = l.id;
  end loop;

  v_total := document_gross(d.id);
  if v_total <= 0 then raise exception 'document total must be positive' using errcode = '23514'; end if;
  if o.id is not null and
     v_total + (select coalesce(sum(document_gross(n.id)),0) from documents n
                 where n.related_document_id = o.id and n.status = 'posted') > document_gross(o.id) then
    raise exception 'notes against % would exceed the original total', coalesce(o.number, o.id::text)
      using errcode = '23514';
  end if;

  v_ctrl := account_id_by_code(d.tenant_id, case when v_sales then '1100' else '2000' end);
  if exists (select 1 from document_lines where document_id = d.id and tax <> 0) then
    if v_sales then
      v_gen_out := (select id from accounts where tenant_id = d.tenant_id and code = '2200' and is_active);
      v_tour_out := (select id from accounts where tenant_id = d.tenant_id and code = '2210' and is_active);
    else
      v_in_acct := account_id_by_code(d.tenant_id, '1300');
    end if;
  end if;

  v_num := next_document_number(d.tenant_id, d.type);
  insert into journal_entries (tenant_id, date, source, source_id, memo)
  values (d.tenant_id, d.issue_date, case when v_sales then 'invoice' else 'bill' end, d.id,
          v_num || ' ' || c.name)
  returning id into v_entry;

  -- net lines (+ irrecoverable input tax folded into the expense)
  insert into journal_lines (entry_id, tenant_id, line_no, account_id, debit, credit,
                             currency, fx_rate, amount_fx, tax_code_id, description)
  select v_entry, d.tenant_id, row_number() over (order by dl.line_no), dl.account_id,
         greatest(x.dr, 0), greatest(-x.dr, 0), d.currency, d.fx_rate, abs(f.amt),
         dl.tax_code_id, dl.description
    from document_lines dl
   cross join lateral (select v_k * (dl.net + case when not v_sales and not dl.tax_recoverable
                                                   then dl.tax else 0 end) as amt) f
   cross join lateral (select round(f.amt * d.fx_rate, 2) as dr) x
   where dl.document_id = d.id and x.dr <> 0;

  -- tax lines, one per tax code
  select coalesce(max(line_no), 0) into v_last from journal_lines where entry_id = v_entry;
  if v_sales and (select coalesce(sum(tax),0) from document_lines where document_id = d.id) <> 0 then
    if exists (select 1 from document_lines dl join tax_codes x on x.id = dl.tax_code_id
                where dl.document_id = d.id and dl.tax <> 0
                  and ((x.sector = 'tourism' and v_tour_out is null) or (x.sector <> 'tourism' and v_gen_out is null))) then
      raise exception 'output tax account (2200/2210) missing from the chart of accounts' using errcode = '23514';
    end if;
  end if;
  insert into journal_lines (entry_id, tenant_id, line_no, account_id, debit, credit,
                             currency, fx_rate, amount_fx, tax_code_id, description)
  select v_entry, d.tenant_id, v_last + row_number() over (order by g.tax_code_id),
         case when v_sales then (case when g.sector = 'tourism' then v_tour_out else v_gen_out end) else v_in_acct end,
         greatest(x.dr, 0), greatest(-x.dr, 0), d.currency, d.fx_rate, abs(g.tax), g.tax_code_id,
         'GST ' || g.code
    from (select dl.tax_code_id, tc2.sector, tc2.code, sum(dl.tax) as tax
            from document_lines dl join tax_codes tc2 on tc2.id = dl.tax_code_id
           where dl.document_id = d.id and dl.tax <> 0 and (v_sales or dl.tax_recoverable)
           group by dl.tax_code_id, tc2.sector, tc2.code) g
   cross join lateral (select round(v_k * g.tax * d.fx_rate, 2) as dr) x
   where x.dr <> 0;

  -- control line = exact offset of everything above, so the entry always balances
  select coalesce(sum(debit) - sum(credit), 0), coalesce(max(line_no), 0) into v_sum, v_last
    from journal_lines where entry_id = v_entry;
  if v_sum = 0 then raise exception 'document produces no ledger movement' using errcode = '23514'; end if;
  insert into journal_lines (entry_id, tenant_id, line_no, account_id, contact_id, debit, credit,
                             currency, fx_rate, amount_fx, description)
  values (v_entry, d.tenant_id, v_last + 1, v_ctrl, d.contact_id,
          greatest(-v_sum, 0), greatest(v_sum, 0), d.currency, d.fx_rate, v_total, v_num);

  update journal_entries set status = 'posted' where id = v_entry;
  update documents
     set number = v_num, status = 'posted', journal_entry_id = v_entry, tax_point = v_point,
         supply_date = coalesce(supply_date, issue_date), due_date = coalesce(due_date, issue_date)
   where id = d.id;
  return v_entry;
end $$;

-- ---------------------------------------------------------------------
-- post_payment: bank vs AR/AP control; validates allocations <= outstanding.
-- Realised FX difference on settlement goes to 6900.
-- ---------------------------------------------------------------------
create function post_payment(p_payment_id uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p payments%rowtype; t tenants%rowtype; c contacts%rowtype; ba bank_accounts%rowtype;
  a record; doc documents%rowtype;
  v_receipt boolean; v_ctrl uuid; v_alloc numeric := 0; v_unalloc numeric;
  v_entry uuid; v_num text; v_sum numeric; v_last int; v_want_type text;
begin
  select * into p from payments where id = p_payment_id for update;
  if not found then raise exception 'payment % not found', p_payment_id using errcode = 'P0002'; end if;
  perform require_tenant_role(p.tenant_id, 'accountant');
  if p.status <> 'draft' then raise exception 'payment is already %', p.status; end if;

  select * into t from tenants where id = p.tenant_id;
  select * into ba from bank_accounts where id = p.bank_account_id;
  v_receipt := (p.type = 'receipt');
  v_want_type := case when v_receipt then 'invoice' else 'bill' end;
  if ba.currency <> p.currency then
    raise exception 'payment currency % differs from bank account currency %', p.currency, ba.currency using errcode = '23514';
  end if;
  if p.currency = t.base_currency and p.fx_rate <> 1 then
    raise exception 'fx_rate must be 1 for base-currency payments' using errcode = '23514';
  end if;
  if p.contact_id is null then raise exception 'payment needs a contact' using errcode = '23514'; end if;
  select * into c from contacts where id = p.contact_id;
  if (v_receipt and c.type = 'vendor') or (not v_receipt and c.type = 'customer') then
    raise exception 'contact "%" is a % and cannot be used on a %', c.name, c.type, p.type using errcode = '23514';
  end if;
  v_ctrl := account_id_by_code(p.tenant_id, case when v_receipt then '1100' else '2000' end);

  for a in select * from payment_allocations where payment_id = p.id order by document_id loop
    select * into doc from documents where id = a.document_id for update;   -- serialise concurrent allocators
    if doc.status <> 'posted' or doc.contact_id <> p.contact_id or doc.currency <> p.currency
       or doc.type <> v_want_type then
      raise exception 'allocation to % is invalid (must be a posted % of the same contact and currency)',
        coalesce(doc.number, doc.id::text), v_want_type using errcode = '23514';
    end if;
    if a.amount > document_outstanding(doc.id) then
      raise exception 'allocation % exceeds outstanding % on %', a.amount, document_outstanding(doc.id), doc.number
        using errcode = '23514';
    end if;
    v_alloc := v_alloc + a.amount;
  end loop;
  if v_alloc > p.amount then
    raise exception 'allocations (%) exceed payment amount (%)', v_alloc, p.amount using errcode = '23514';
  end if;
  v_unalloc := p.amount - v_alloc;

  v_num := next_document_number(p.tenant_id, p.type);
  insert into journal_entries (tenant_id, date, source, source_id, memo)
  values (p.tenant_id, p.date, 'payment', p.id, v_num || ' ' || c.name)
  returning id into v_entry;

  -- bank line
  insert into journal_lines (entry_id, tenant_id, line_no, account_id, debit, credit, currency, fx_rate, amount_fx, description)
  values (v_entry, p.tenant_id, 1, ba.account_id,
          case when v_receipt then round(p.amount * p.fx_rate, 2) else 0 end,
          case when v_receipt then 0 else round(p.amount * p.fx_rate, 2) end,
          p.currency, p.fx_rate, p.amount, v_num);
  -- AR/AP released at each document's own rate
  insert into journal_lines (entry_id, tenant_id, line_no, account_id, contact_id, debit, credit, currency, fx_rate, amount_fx, description)
  select v_entry, p.tenant_id, 1 + row_number() over (order by x.document_id), v_ctrl, p.contact_id,
         case when v_receipt then 0 else x.mvr end, case when v_receipt then x.mvr else 0 end,
         x.currency, x.fx_rate, x.amount, x.number
    from (select a2.document_id, a2.amount, doc2.currency, doc2.fx_rate, doc2.number,
                 round(a2.amount * doc2.fx_rate, 2) as mvr
            from payment_allocations a2 join documents doc2 on doc2.id = a2.document_id
           where a2.payment_id = p.id) x
   where x.mvr <> 0;
  -- unapplied remainder (on account)
  if round(v_unalloc * p.fx_rate, 2) <> 0 then
    select max(line_no) into v_last from journal_lines where entry_id = v_entry;
    insert into journal_lines (entry_id, tenant_id, line_no, account_id, contact_id, debit, credit, currency, fx_rate, amount_fx, description)
    values (v_entry, p.tenant_id, v_last + 1, v_ctrl, p.contact_id,
            case when v_receipt then 0 else round(v_unalloc * p.fx_rate, 2) end,
            case when v_receipt then round(v_unalloc * p.fx_rate, 2) else 0 end,
            p.currency, p.fx_rate, v_unalloc, 'On account');
  end if;
  -- realised FX
  select coalesce(sum(debit) - sum(credit), 0), max(line_no) into v_sum, v_last from journal_lines where entry_id = v_entry;
  if v_sum <> 0 then
    insert into journal_lines (entry_id, tenant_id, line_no, account_id, debit, credit, currency, fx_rate, amount_fx, description)
    values (v_entry, p.tenant_id, v_last + 1, account_id_by_code(p.tenant_id, '6900'),
            greatest(-v_sum, 0), greatest(v_sum, 0), t.base_currency, 1, abs(v_sum), 'Realised FX');
  end if;

  update journal_entries set status = 'posted' where id = v_entry;
  update payments set status = 'posted', number = v_num, journal_entry_id = v_entry where id = p.id;
  return v_entry;
end $$;

-- ---------------------------------------------------------------------
-- Bank matching
-- ---------------------------------------------------------------------
create function match_bank_transaction(p_txn uuid, p_payment uuid default null, p_line uuid default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare bt bank_transactions%rowtype; p payments%rowtype; jl journal_lines%rowtype; ba bank_accounts%rowtype;
        v_signed numeric;
begin
  if (p_payment is null) = (p_line is null) then
    raise exception 'match to exactly one of payment or journal line';
  end if;
  select * into bt from bank_transactions where id = p_txn for update;
  if not found then raise exception 'bank transaction not found' using errcode = 'P0002'; end if;
  perform require_tenant_role(bt.tenant_id, 'clerk');
  if bt.matched_payment_id is not null or bt.matched_journal_line_id is not null then
    raise exception 'bank transaction is already matched';
  end if;
  select * into ba from bank_accounts where id = bt.bank_account_id;
  if p_payment is not null then
    select * into p from payments where id = p_payment and tenant_id = bt.tenant_id;
    if not found or p.status <> 'posted' or p.bank_account_id <> bt.bank_account_id then
      raise exception 'payment must be a posted payment on the same bank account' using errcode = '23514';
    end if;
    v_signed := case when p.type = 'receipt' then p.amount else -p.amount end;
    if bt.amount <> v_signed then
      raise exception 'amount mismatch: bank % vs payment %', bt.amount, p.amount using errcode = '23514';
    end if;
    update bank_transactions set matched_payment_id = p.id where id = bt.id;
  else
    select * into jl from journal_lines where id = p_line and tenant_id = bt.tenant_id;
    if not found or jl.account_id <> ba.account_id
       or not exists (select 1 from journal_entries where id = jl.entry_id and status in ('posted','reversed')) then
      raise exception 'journal line must be a posted line on the bank account''s ledger account' using errcode = '23514';
    end if;
    if bt.amount <> jl.debit - jl.credit then
      raise exception 'amount mismatch: bank % vs line %', bt.amount, jl.debit - jl.credit using errcode = '23514';
    end if;
    update bank_transactions set matched_journal_line_id = jl.id where id = bt.id;
  end if;
end $$;

create function unmatch_bank_transaction(p_txn uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid;
begin
  select tenant_id into v_tenant from bank_transactions where id = p_txn;
  if not found then raise exception 'bank transaction not found' using errcode = 'P0002'; end if;
  perform require_tenant_role(v_tenant, 'clerk');
  update bank_transactions set matched_payment_id = null, matched_journal_line_id = null where id = p_txn;
end $$;

-- ---------------------------------------------------------------------
-- Onboarding: tenant + access + sequences + CoA clone + fiscal periods
-- ---------------------------------------------------------------------
create function onboard_tenant(
  p_name text, p_tin text, p_template uuid,
  p_gst_registered boolean default false, p_gst_ggst boolean default false, p_gst_tgst boolean default false,
  p_filing_frequency text default 'monthly', p_fiscal_year_start_month int default 1,
  p_firm_id uuid default null, p_access_level text default 'full',
  p_owner_user_id uuid default null,        -- system callers only; users become owner themselves
  p_opening_date date default current_date
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_owner uuid;
begin
  if p_firm_id is not null then
    if auth.uid() is not null and not exists (
         select 1 from firm_users where firm_id = p_firm_id and user_id = auth.uid()
            and role in ('firm_admin','firm_accountant')) then
      raise exception 'only firm admins/accountants can onboard clients' using errcode = '42501';
    end if;
  else
    v_owner := coalesce(auth.uid(), p_owner_user_id);
    if v_owner is null then raise exception 'a tenant needs a firm or an owner'; end if;
    if auth.uid() is not null and p_owner_user_id is not null and p_owner_user_id <> auth.uid() then
      raise exception 'cannot onboard on behalf of another user' using errcode = '42501';
    end if;
  end if;

  insert into tenants (name, tin, gst_registered, gst_ggst, gst_tgst, filing_frequency, fiscal_year_start_month)
  values (p_name, p_tin, p_gst_registered, p_gst_ggst, p_gst_tgst, p_filing_frequency, p_fiscal_year_start_month)
  returning id into v_tenant;

  if p_firm_id is not null then
    insert into firm_clients (firm_id, tenant_id, access_level) values (p_firm_id, v_tenant, p_access_level);
  else
    insert into tenant_users (tenant_id, user_id, role) values (v_tenant, v_owner, 'owner');
  end if;

  insert into document_sequences (tenant_id, doc_type, prefix)
  values (v_tenant,'invoice','INV-'), (v_tenant,'credit_note','CN-'), (v_tenant,'bill','BILL-'),
         (v_tenant,'debit_note','DN-'), (v_tenant,'journal','JE-'), (v_tenant,'receipt','RCT-'),
         (v_tenant,'payment','PAY-');
  perform clone_coa_template_core(v_tenant, p_template);
  perform ensure_fiscal_year_core(v_tenant, p_opening_date);
  return v_tenant;
end $$;
