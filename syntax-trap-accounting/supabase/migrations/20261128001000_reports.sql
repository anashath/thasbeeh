-- =====================================================================
-- 0010  Ledger views and reports
-- Everything here is SECURITY INVOKER: RLS filters by tenant automatically.
-- Sign convention for balances: debit - credit (positive = debit).
-- =====================================================================

create view v_ledger_accrual with (security_invoker = true) as
select jl.tenant_id, jl.entry_id, jl.id as line_id, je.date as entry_date, je.number as entry_number,
       jl.account_id, jl.contact_id, jl.debit, jl.credit, je.source, je.source_id, je.memo,
       jl.description, jl.tax_code_id
  from journal_lines jl
  join journal_entries je on je.id = jl.entry_id and je.tenant_id = jl.tenant_id
 where je.status in ('posted','reversed');   -- reversed originals stay; their mirror offsets them

-- Cash basis: manual/other entries and payments pass through. For invoice/bill
-- entries every line is re-dated to each allocation's payment date and scaled by
-- allocation / document gross (cumulative rounding so 100% paid == original, to the cent).
-- The control (AR/AP) line is the balancing plug so every slice balances exactly.
-- Credit/debit notes contribute nothing: settlement is measured on the original.
create view v_ledger_cash with (security_invoker = true) as
select tenant_id, entry_id, line_id, entry_date, entry_number, account_id, contact_id,
       debit, credit, source, source_id, memo, description, tax_code_id
  from v_ledger_accrual
 where source not in ('invoice','bill')
union all
select tenant_id, entry_id, line_id, pay_date, entry_number, account_id, contact_id,
       (case when is_control then greatest(nc_net_cr, 0) else s_dr end)::numeric(18,2),
       (case when is_control then greatest(-nc_net_cr, 0) else s_cr end)::numeric(18,2),
       source, source_id, memo, description, tax_code_id
  from (
    select s.*,
           sum(case when is_control then 0 else s_cr - s_dr end)
             over (partition by entry_id, alloc_id) as nc_net_cr
      from (
        select jl.tenant_id, jl.entry_id, jl.id as line_id, je.number as entry_number, jl.account_id,
               jl.contact_id, je.source, je.source_id, je.memo, jl.description, jl.tax_code_id,
               acc.is_control, al.alloc_id, al.pay_date,
               round(jl.debit  * least(al.cum / dg.gross, 1), 2)
                 - round(jl.debit  * least((al.cum - al.amount) / dg.gross, 1), 2) as s_dr,
               round(jl.credit * least(al.cum / dg.gross, 1), 2)
                 - round(jl.credit * least((al.cum - al.amount) / dg.gross, 1), 2) as s_cr
          from journal_lines jl
          join journal_entries je on je.id = jl.entry_id and je.status in ('posted','reversed')
                                 and je.source in ('invoice','bill')
          join documents d on d.id = je.source_id and d.type in ('invoice','bill')
          join (select document_id, sum(gross) as gross from document_lines group by document_id) dg
            on dg.document_id = d.id and dg.gross > 0
          join (select a.document_id, a.id as alloc_id, p.date as pay_date, a.amount,
                       sum(a.amount) over (partition by a.document_id order by p.date, a.id) as cum
                  from payment_allocations a
                  join payments p on p.id = a.payment_id and p.status = 'posted') al
            on al.document_id = d.id
          join accounts acc on acc.id = jl.account_id
      ) s
  ) z
 where case when is_control then nc_net_cr <> 0 else (s_dr <> 0 or s_cr <> 0) end;

create function ledger_lines(p_tenant uuid, p_basis text default 'accrual')
returns setof v_ledger_accrual
language plpgsql stable as $$
begin
  if p_basis = 'accrual' then
    return query select * from v_ledger_accrual where tenant_id = p_tenant;
  elsif p_basis = 'cash' then
    return query select * from v_ledger_cash where tenant_id = p_tenant;
  else
    raise exception 'basis must be accrual or cash';
  end if;
end $$;

-- ---------- trial balance ---------------------------------------------
create function report_trial_balance(p_tenant uuid, p_from date, p_to date, p_basis text default 'accrual')
returns table (account_id uuid, code text, name text, type text, ifrs_class text,
               opening numeric, debit numeric, credit numeric, closing numeric)
language sql stable as $$
  select a.id, a.code, a.name, a.type, a.ifrs_class,
         coalesce(sum(l.debit - l.credit) filter (where l.entry_date <  p_from), 0),
         coalesce(sum(l.debit)            filter (where l.entry_date between p_from and p_to), 0),
         coalesce(sum(l.credit)           filter (where l.entry_date between p_from and p_to), 0),
         coalesce(sum(l.debit - l.credit) filter (where l.entry_date <= p_to), 0)
    from accounts a
    left join ledger_lines(p_tenant, p_basis) l on l.account_id = a.id
   where a.tenant_id = p_tenant
   group by a.id, a.code, a.name, a.type, a.ifrs_class
  having count(l.line_id) > 0
   order by a.code
$$;

-- ---------- profit & loss (IFRS classes) -------------------------------
create function report_profit_and_loss(p_tenant uuid, p_from date, p_to date, p_basis text default 'accrual')
returns table (section text, ifrs_class text, account_id uuid, code text, name text, amount numeric)
language sql stable as $$
  select a.type, a.ifrs_class, a.id, a.code, a.name,
         case when a.type = 'income' then sum(l.credit - l.debit) else sum(l.debit - l.credit) end
    from accounts a
    join ledger_lines(p_tenant, p_basis) l on l.account_id = a.id
   where a.tenant_id = p_tenant and a.type in ('income','expense')
     and l.entry_date between p_from and p_to
   group by a.type, a.ifrs_class, a.id, a.code, a.name
   order by a.type desc, a.ifrs_class, a.code
$$;

-- ---------- balance sheet (IFRS classes) -------------------------------
-- No year-end close in v1, so cumulative P&L is shown as its own equity line.
create function report_balance_sheet(p_tenant uuid, p_as_at date, p_basis text default 'accrual')
returns table (section text, ifrs_class text, account_id uuid, code text, name text, amount numeric)
language sql stable as $$
  select a.type, a.ifrs_class, a.id, a.code, a.name,
         case when a.type = 'asset' then sum(l.debit - l.credit) else sum(l.credit - l.debit) end
    from accounts a
    join ledger_lines(p_tenant, p_basis) l on l.account_id = a.id
   where a.tenant_id = p_tenant and a.type in ('asset','liability','equity') and l.entry_date <= p_as_at
   group by a.type, a.ifrs_class, a.id, a.code, a.name
  union all
  select 'equity', 'Profit or loss not yet closed to retained earnings', null::uuid, '', 'Current result',
         coalesce(sum(l.credit - l.debit), 0)
    from accounts a
    join ledger_lines(p_tenant, p_basis) l on l.account_id = a.id
   where a.tenant_id = p_tenant and a.type in ('income','expense') and l.entry_date <= p_as_at
  order by 1, 2, 4
$$;

-- ---------- general ledger detail -------------------------------------
create function report_gl_detail(p_tenant uuid, p_from date, p_to date,
                                 p_basis text default 'accrual', p_account uuid default null)
returns table (account_id uuid, code text, name text, entry_date date, entry_number text, memo text,
               description text, contact_id uuid, debit numeric, credit numeric, running_balance numeric)
language sql stable as $$
  with l as (
    select l.*, a.code, a.name from ledger_lines(p_tenant, p_basis) l
      join accounts a on a.id = l.account_id
     where p_account is null or l.account_id = p_account
  ), opening as (
    select account_id, code, name, sum(debit - credit) as bal from l where entry_date < p_from
     group by account_id, code, name
  ), rows as (
    select account_id, code, name, p_from as entry_date, null::text as entry_number,
           'Opening balance'::text as memo, null::text as description, null::uuid as contact_id,
           greatest(bal, 0) as debit, greatest(-bal, 0) as credit, 0 as ord, null::uuid as line_id
      from opening where bal <> 0
    union all
    select account_id, code, name, entry_date, entry_number, memo, description, contact_id,
           debit, credit, 1, line_id from l where entry_date between p_from and p_to
  )
  select account_id, code, name, entry_date, entry_number, memo, description, contact_id, debit, credit,
         sum(debit - credit) over (partition by account_id
                                   order by entry_date, ord, entry_number, line_id) as running_balance
    from rows order by code, entry_date, ord, entry_number, line_id
$$;

-- ---------- AR / AP ageing (accrual; days past due date) ---------------
-- Buckets: not yet due, 1-30, 31-60, 61-90, 90+. 'unapplied' = receipts/payments not
-- allocated to documents, so the total reconciles to the 1100 / 2000 control balance.
create function report_ageing(p_tenant uuid, p_as_at date, p_kind text)
returns table (contact_id uuid, contact_name text, not_due numeric, d1_30 numeric, d31_60 numeric,
               d61_90 numeric, d90_plus numeric, unapplied numeric, total numeric)
language sql stable as $$
  with docs as (
    select d.contact_id,
           document_outstanding(d.id, p_as_at) * d.fx_rate as os,
           p_as_at - coalesce(d.due_date, d.issue_date) as days
      from documents d
     where d.tenant_id = p_tenant and d.status = 'posted' and d.issue_date <= p_as_at
       and d.type = case p_kind when 'ar' then 'invoice' when 'ap' then 'bill' end
  ), un as (
    select p.contact_id,
           -(p.amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)) * p.fx_rate as os
      from payments p
     where p.tenant_id = p_tenant and p.status = 'posted' and p.date <= p_as_at and p.contact_id is not null
       and p.type = case p_kind when 'ar' then 'receipt' when 'ap' then 'payment' end
  ), x as (
    select contact_id,
           sum(os) filter (where days <= 0) as not_due,
           sum(os) filter (where days between 1 and 30) as d1_30,
           sum(os) filter (where days between 31 and 60) as d31_60,
           sum(os) filter (where days between 61 and 90) as d61_90,
           sum(os) filter (where days > 90) as d90_plus,
           0::numeric as unapplied from docs group by contact_id
    union all
    select contact_id, 0, 0, 0, 0, 0, sum(os) from un group by contact_id
  )
  select x.contact_id, c.name,
         round(coalesce(sum(not_due),0),2), round(coalesce(sum(d1_30),0),2), round(coalesce(sum(d31_60),0),2),
         round(coalesce(sum(d61_90),0),2), round(coalesce(sum(d90_plus),0),2), round(coalesce(sum(unapplied),0),2),
         round(coalesce(sum(not_due),0)+coalesce(sum(d1_30),0)+coalesce(sum(d31_60),0)+coalesce(sum(d61_90),0)
               +coalesce(sum(d90_plus),0)+coalesce(sum(unapplied),0), 2)
    from x join contacts c on c.id = x.contact_id
   group by x.contact_id, c.name
  having abs(coalesce(sum(not_due),0)+coalesce(sum(d1_30),0)+coalesce(sum(d31_60),0)+coalesce(sum(d61_90),0)
             +coalesce(sum(d90_plus),0)+coalesce(sum(unapplied),0)) > 0
   order by c.name
$$;

-- ---------- MIRA 205/206 working schedule ----------------------------------
-- Per taxable period and taxable activity, in MVR, whole-rufiyaa totals.
-- Period = document tax_point; buckets are calendar months or calendar quarters
-- per tenants.filing_frequency (confirm quarter alignment against MIRA).
create function report_mira_schedule(p_tenant uuid, p_from date, p_to date)
returns table (period_start date, period_end date, activity text,
               standard_sales numeric, zero_sales numeric, exempt_sales numeric, output_tax numeric,
               taxable_purchases numeric, input_tax numeric, net_payable numeric)
language sql stable as $$
  with t as (select filing_frequency f, gst_ggst, gst_tgst from tenants where id = p_tenant),
  x as (
    select dl.net, dl.tax, dl.tax_recoverable, d.fx_rate, tc.treatment,
           case when d.type in ('invoice','bill') then 1 else -1 end as sgn,
           d.type in ('invoice','credit_note') as is_sale,
           date_trunc(case when t.f = 'quarterly' then 'quarter' else 'month' end, d.tax_point)::date as ps,
           case tc.sector when 'general' then 'GGST' when 'tourism' then 'TGST'
                else case when t.gst_tgst and not t.gst_ggst then 'TGST' else 'GGST' end end as activity
      from document_lines dl
      join documents d on d.id = dl.document_id and d.status = 'posted'
      join tax_codes tc on tc.id = dl.tax_code_id
      cross join t
     where d.tenant_id = p_tenant and d.tax_point between p_from and p_to
  ), s as (
    select ps, activity,
      round(coalesce(sum(sgn * net * fx_rate) filter (where is_sale and treatment = 'standard'), 0), 0) as standard_sales,
      round(coalesce(sum(sgn * net * fx_rate) filter (where is_sale and treatment = 'zero'), 0), 0)     as zero_sales,
      round(coalesce(sum(sgn * net * fx_rate) filter (where is_sale and treatment = 'exempt'), 0), 0)   as exempt_sales,
      round(coalesce(sum(sgn * tax * fx_rate) filter (where is_sale), 0), 0)                            as output_tax,
      round(coalesce(sum(sgn * net * fx_rate) filter (where not is_sale and treatment = 'standard'), 0), 0) as taxable_purchases,
      round(coalesce(sum(sgn * tax * fx_rate) filter (where not is_sale and tax_recoverable), 0), 0)    as input_tax
      from x group by ps, activity
  )
  select ps,
         (ps + case when (select f from t) = 'quarterly' then interval '3 months' else interval '1 month' end - interval '1 day')::date,
         activity, standard_sales, zero_sales, exempt_sales, output_tax, taxable_purchases, input_tax,
         output_tax - input_tax
    from s order by ps, activity
$$;

create function report_mira_output_statement(p_tenant uuid, p_from date, p_to date)
returns table (customer_tin text, customer_name text, document_no text, doc_type text, document_date date,
               tax_point date, tax_code text, rate numeric, net numeric, tax numeric)
language sql stable as $$
  select c.tin, c.name, d.number, d.type, d.issue_date, d.tax_point, tc.code, dl.tax_rate_applied,
         sum(round(dl.net * d.fx_rate, 2)) * case when d.type = 'credit_note' then -1 else 1 end,
         sum(round(dl.tax * d.fx_rate, 2)) * case when d.type = 'credit_note' then -1 else 1 end
    from documents d
    join contacts c on c.id = d.contact_id
    join document_lines dl on dl.document_id = d.id
    join tax_codes tc on tc.id = dl.tax_code_id
   where d.tenant_id = p_tenant and d.status = 'posted' and d.type in ('invoice','credit_note')
     and d.tax_point between p_from and p_to
   group by c.tin, c.name, d.number, d.type, d.issue_date, d.tax_point, tc.code, dl.tax_rate_applied
   order by d.tax_point, d.number
$$;

create function report_mira_input_statement(p_tenant uuid, p_from date, p_to date)
returns table (supplier_tin text, supplier_name text, document_no text, doc_type text, document_date date,
               tax_point date, tax_code text, rate numeric, net numeric, tax numeric)
language sql stable as $$
  select c.tin, c.name, coalesce(d.external_ref, d.number), d.type, d.issue_date, d.tax_point, tc.code,
         dl.tax_rate_applied,
         sum(round(dl.net * d.fx_rate, 2)) * case when d.type = 'debit_note' then -1 else 1 end,
         sum(case when dl.tax_recoverable then round(dl.tax * d.fx_rate, 2) else 0 end)
           * case when d.type = 'debit_note' then -1 else 1 end
    from documents d
    join contacts c on c.id = d.contact_id
    join document_lines dl on dl.document_id = d.id
    join tax_codes tc on tc.id = dl.tax_code_id
   where d.tenant_id = p_tenant and d.status = 'posted' and d.type in ('bill','debit_note')
     and d.tax_point between p_from and p_to
   group by c.tin, c.name, coalesce(d.external_ref, d.number), d.type, d.issue_date, d.tax_point, tc.code, dl.tax_rate_applied
   order by d.tax_point, 3
$$;

-- Compliance (flag only, never blocks posting): invoices issued later than the
-- date-effective deadline after supply.
create function report_invoice_issue_compliance(p_tenant uuid, p_from date, p_to date)
returns table (document_id uuid, number text, contact_id uuid, supply_date date, issue_date date,
               days_to_issue int, deadline_days int)
language sql stable as $$
  select d.id, d.number, d.contact_id, d.supply_date, d.issue_date, d.issue_date - d.supply_date,
         tax_parameter_on('invoice_issue_deadline_days', d.issue_date)::int
    from documents d
   where d.tenant_id = p_tenant and d.status = 'posted' and d.type = 'invoice'
     and d.issue_date between p_from and p_to
     and d.issue_date - d.supply_date > tax_parameter_on('invoice_issue_deadline_days', d.issue_date)
   order by d.issue_date
$$;
