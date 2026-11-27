-- =====================================================================
-- 0008  Integrity triggers  (handoff section 6, items 1-3)
-- All trigger functions are SECURITY DEFINER so the checks are never
-- filtered by the caller's RLS view.
-- =====================================================================

-- ---- 1. Debits = credits, >= 2 lines (deferred constraint triggers) ----
create function check_entry_balanced() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ids uuid[]; v uuid; v_status text; v_d numeric; v_c numeric; v_n int;
begin
  if TG_TABLE_NAME = 'journal_lines' then
    v_ids := array[case when TG_OP <> 'INSERT' then OLD.entry_id end,
                   case when TG_OP <> 'DELETE' then NEW.entry_id end];
  else
    v_ids := array[NEW.id];
  end if;
  foreach v in array v_ids loop
    continue when v is null;
    select status into v_status from journal_entries where id = v;
    continue when not found or v_status = 'draft';
    select coalesce(sum(debit),0), coalesce(sum(credit),0), count(*)
      into v_d, v_c, v_n from journal_lines where entry_id = v;
    if v_n < 2 then
      raise exception 'journal entry % needs at least two lines (has %)', v, v_n
        using errcode = '23514';
    end if;
    if v_d <> v_c then
      raise exception 'journal entry % is unbalanced: debits % <> credits %', v, v_d, v_c
        using errcode = '23514';
    end if;
  end loop;
  return null;
end $$;

create constraint trigger entry_balanced_lines
  after insert or update or delete on journal_lines
  deferrable initially deferred for each row execute function check_entry_balanced();
create constraint trigger entry_balanced_entry
  after insert or update of status on journal_entries
  deferrable initially deferred for each row execute function check_entry_balanced();

-- ---- 3. Immutability: journal_entries -----------------------------------
create function je_immutability() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if TG_OP = 'INSERT' then
    if NEW.status <> 'draft' or NEW.number is not null or NEW.posted_at is not null then
      raise exception 'journal entries are created as draft and posted via post_journal_entry()'
        using errcode = '23000';
    end if;
    return NEW;
  elsif TG_OP = 'DELETE' then
    if OLD.status <> 'draft' then
      raise exception 'posted journal entry % cannot be deleted; reverse it', OLD.id using errcode = '23000';
    end if;
    return OLD;
  end if;
  -- UPDATE
  if OLD.status = 'reversed' then
    raise exception 'reversed journal entry % is immutable', OLD.id using errcode = '23000';
  elsif OLD.status = 'posted' then
    -- the ONLY permitted change: posted -> reversed, once a posted mirror entry exists
    if NEW.status = 'reversed'
       and (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status')
       and exists (select 1 from journal_entries r
                    where r.reverses_id = OLD.id and r.status = 'posted') then
      return NEW;
    end if;
    raise exception 'posted journal entry % is immutable; use reverse_entry()', OLD.id using errcode = '23000';
  end if;
  if NEW.status = 'reversed' then
    raise exception 'only a posted entry can be reversed' using errcode = '23000';
  end if;
  if NEW.tenant_id <> OLD.tenant_id then
    raise exception 'tenant_id is immutable' using errcode = '23000';
  end if;
  return NEW;
end $$;
create trigger je_1_immutability before insert or update or delete on journal_entries
  for each row execute function je_immutability();

-- ---- 2. Period guard -----------------------------------------------------
create function je_period_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_status text;
begin
  if TG_OP = 'UPDATE' and OLD.status <> 'draft' then
    return NEW;                       -- immutability trigger already vetted it
  end if;
  select id, status into NEW.period_id, v_status
    from fiscal_periods
   where tenant_id = NEW.tenant_id and NEW.date between start_date and end_date;
  if NEW.status = 'posted' then
    if NEW.period_id is null then
      raise exception 'no fiscal period exists for %', NEW.date using errcode = '23514';
    end if;
    if v_status <> 'open' then
      raise exception 'cannot post into % period (entry date %)', v_status, NEW.date using errcode = '23514';
    end if;
  end if;
  return NEW;
end $$;
create trigger je_2_period_guard before insert or update on journal_entries
  for each row execute function je_period_guard();

-- ---- posting: role check, number, stamps ----------------------------------
create function je_posting() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if NEW.status = 'posted' and OLD.status = 'draft' then
    perform require_tenant_role(NEW.tenant_id, 'accountant');
    if NEW.number is null then
      NEW.number := next_document_number(NEW.tenant_id, 'journal');
    end if;
    NEW.posted_by := auth.uid();
    NEW.posted_at := now();
  end if;
  return NEW;
end $$;
create trigger je_3_posting before update on journal_entries
  for each row when (OLD.status = 'draft' and NEW.status = 'posted')
  execute function je_posting();

-- ---- 3. Immutability + control-account rules: journal_lines ---------------
create function jl_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare e record; a record; v_base text;
begin
  select status, source, tenant_id into e from journal_entries
   where id = case when TG_OP = 'DELETE' then OLD.entry_id else NEW.entry_id end;
  if not found then            -- parent already deleted (cascade)
    return case when TG_OP = 'DELETE' then OLD else NEW end;
  end if;
  if e.status <> 'draft' then
    raise exception 'lines of a posted journal entry are immutable' using errcode = '23000';
  end if;
  if TG_OP = 'DELETE' then return OLD; end if;
  if TG_OP = 'UPDATE' and NEW.entry_id <> OLD.entry_id then
    raise exception 'a journal line cannot move between entries' using errcode = '23000';
  end if;

  select is_control, is_active into a from accounts where id = NEW.account_id;
  if not a.is_active then
    raise exception 'account is inactive' using errcode = '23514';
  end if;
  if a.is_control then
    if NEW.contact_id is null then
      raise exception 'control account lines must carry a contact_id' using errcode = '23514';
    end if;
    if e.source not in ('invoice','bill','payment','import') then
      raise exception 'control accounts accept lines only from documents, payments or imports (source=%)', e.source
        using errcode = '23514';
    end if;
  end if;

  -- MVR (base) lines: fx 1, amount_fx = MVR amount. Foreign lines must say so.
  select base_currency into v_base from tenants where id = NEW.tenant_id;
  if NEW.currency = v_base then
    NEW.fx_rate := 1;
    NEW.amount_fx := NEW.debit + NEW.credit;
  elsif NEW.amount_fx is null then
    raise exception 'foreign-currency line requires amount_fx' using errcode = '23514';
  end if;
  return NEW;
end $$;
create trigger jl_guard before insert or update or delete on journal_lines
  for each row execute function jl_guard();

-- ---- 3. Immutability: documents --------------------------------------------
create function doc_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_einv text[] := array['einvoice_uid','einvoice_status','einvoice_qr','submitted_at'];
        v_ok boolean;
begin
  if TG_OP = 'INSERT' then
    if NEW.status <> 'draft' or NEW.number is not null or NEW.journal_entry_id is not null then
      raise exception 'documents are created as draft; use post_document()' using errcode = '23000';
    end if;
    return NEW;
  elsif TG_OP = 'DELETE' then
    if OLD.status <> 'draft' then
      raise exception 'posted document % cannot be deleted', OLD.id using errcode = '23000';
    end if;
    return OLD;
  end if;

  if OLD.status = 'void' then
    raise exception 'void document is immutable' using errcode = '23000';
  elsif OLD.status = 'posted' then
    if NEW.status = 'void' then
      select (status = 'reversed') into v_ok from journal_entries where id = OLD.journal_entry_id;
      if coalesce(v_ok,false) and (to_jsonb(NEW) - 'status' - v_einv) = (to_jsonb(OLD) - 'status' - v_einv) then
        return NEW;
      end if;
      raise exception 'a posted document is voided only by reversing its journal entry' using errcode = '23000';
    end if;
    -- e-invoicing fields may be filled in after posting; nothing else may change
    if NEW.status = 'posted' and (to_jsonb(NEW) - v_einv) = (to_jsonb(OLD) - v_einv) then
      return NEW;
    end if;
    raise exception 'posted document % is immutable; issue a credit/debit note', OLD.id using errcode = '23000';
  end if;

  if NEW.status = 'void' then
    raise exception 'only a posted document can be void' using errcode = '23000';
  end if;
  if NEW.tenant_id <> OLD.tenant_id then
    raise exception 'tenant_id is immutable' using errcode = '23000';
  end if;
  if NEW.status = 'posted' then
    if NEW.number is null or not exists (
         select 1 from journal_entries je
          where je.id = NEW.journal_entry_id and je.tenant_id = NEW.tenant_id and je.status = 'posted'
            and je.source = case when NEW.type in ('invoice','credit_note') then 'invoice' else 'bill' end
            and je.source_id = NEW.id) then
      raise exception 'document can only be posted through post_document()' using errcode = '23000';
    end if;
  end if;
  return NEW;
end $$;
create trigger doc_1_guard before insert or update or delete on documents
  for each row execute function doc_guard();

create function doc_line_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_status text;
begin
  select status into v_status from documents
   where id = case when TG_OP = 'DELETE' then OLD.document_id else NEW.document_id end;
  if found and v_status <> 'draft' then
    raise exception 'lines of a posted document are immutable' using errcode = '23000';
  end if;
  if TG_OP = 'UPDATE' and NEW.document_id <> OLD.document_id then
    raise exception 'a document line cannot move between documents' using errcode = '23000';
  end if;
  return case when TG_OP = 'DELETE' then OLD else NEW end;
end $$;
create trigger doc_line_guard before insert or update or delete on document_lines
  for each row execute function doc_line_guard();

-- ---- 3. Immutability: payments & allocations ---------------------------------
create function payment_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ok boolean;
begin
  if TG_OP = 'INSERT' then
    if NEW.status <> 'draft' or NEW.number is not null or NEW.journal_entry_id is not null then
      raise exception 'payments are created as draft; use post_payment()' using errcode = '23000';
    end if;
    return NEW;
  elsif TG_OP = 'DELETE' then
    if OLD.status <> 'draft' then
      raise exception 'posted payment % cannot be deleted', OLD.id using errcode = '23000';
    end if;
    return OLD;
  end if;
  if OLD.status = 'void' then
    raise exception 'void payment is immutable' using errcode = '23000';
  elsif OLD.status = 'posted' then
    if NEW.status = 'void' then
      select (status = 'reversed') into v_ok from journal_entries where id = OLD.journal_entry_id;
      if coalesce(v_ok,false) and (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status') then
        return NEW;
      end if;
    end if;
    raise exception 'posted payment % is immutable; reverse it', OLD.id using errcode = '23000';
  end if;
  if NEW.status = 'void' then
    raise exception 'only a posted payment can be void' using errcode = '23000';
  end if;
  if NEW.status = 'posted' and (NEW.number is null or not exists (
       select 1 from journal_entries je
        where je.id = NEW.journal_entry_id and je.tenant_id = NEW.tenant_id
          and je.status = 'posted' and je.source = 'payment' and je.source_id = NEW.id)) then
    raise exception 'payment can only be posted through post_payment()' using errcode = '23000';
  end if;
  return NEW;
end $$;
create trigger payment_1_guard before insert or update or delete on payments
  for each row execute function payment_guard();

create function allocation_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_status text;
begin
  select status into v_status from payments
   where id = case when TG_OP = 'DELETE' then OLD.payment_id else NEW.payment_id end;
  if found and v_status <> 'draft' then
    raise exception 'allocations of a posted payment are immutable' using errcode = '23000';
  end if;
  return case when TG_OP = 'DELETE' then OLD else NEW end;
end $$;
create trigger allocation_guard before insert or update or delete on payment_allocations
  for each row execute function allocation_guard();
