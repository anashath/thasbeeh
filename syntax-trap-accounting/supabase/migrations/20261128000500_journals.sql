-- =====================================================================
-- 0005  Journals
-- Debits/credits are always MVR (base); amount_fx keeps the original amount.
-- =====================================================================
create table journal_entries (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  number      text,
  date        date not null,
  period_id   uuid,
  source      text not null default 'manual'
              check (source in ('manual','invoice','bill','payment','import','module')),
  source_id   uuid,
  memo        text,
  status      text not null default 'draft' check (status in ('draft','posted','reversed')),
  reverses_id uuid,
  posted_by   uuid,
  posted_at   timestamptz,
  unique (id, tenant_id),
  foreign key (period_id, tenant_id)   references fiscal_periods (id, tenant_id),
  foreign key (reverses_id, tenant_id) references journal_entries (id, tenant_id)
);
create unique index journal_entries_number_uq on journal_entries (tenant_id, number) where number is not null;
create unique index journal_entries_one_reversal_uq on journal_entries (reverses_id) where reverses_id is not null;
create index on journal_entries (tenant_id, date);
create index on journal_entries (source, source_id);

create table journal_lines (
  id          uuid primary key default gen_random_uuid(),
  entry_id    uuid not null,
  tenant_id   uuid not null,
  line_no     int  not null,
  account_id  uuid not null,
  contact_id  uuid,
  debit       numeric(18,2) not null default 0,
  credit      numeric(18,2) not null default 0,
  currency    text not null default 'MVR',
  fx_rate     numeric(18,6) not null default 1 check (fx_rate > 0),
  amount_fx   numeric(18,2),
  tax_code_id uuid references tax_codes(id),
  description text,
  check (debit >= 0 and credit >= 0 and ((debit = 0) <> (credit = 0))),
  unique (entry_id, line_no),
  foreign key (entry_id, tenant_id)    references journal_entries (id, tenant_id) on delete cascade,
  foreign key (account_id, tenant_id)  references accounts (id, tenant_id),
  foreign key (contact_id, tenant_id)  references contacts (id, tenant_id)
);
create index on journal_lines (tenant_id, account_id);
create index on journal_lines (entry_id);
create index on journal_lines (contact_id) where contact_id is not null;

alter table documents
  add foreign key (journal_entry_id, tenant_id) references journal_entries (id, tenant_id);

create trigger fiscal_period_guard before update or delete on fiscal_periods
  for each row execute function fiscal_period_guard();
