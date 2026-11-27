-- =====================================================================
-- 0006  Payments, allocations, bank
-- Additions: payments.number/memo, 'void' status, payment_allocations.tenant_id,
--   bank_transactions.tenant_id/running_balance/dedupe_key,
--   bank_import_batches, bank_accounts.csv_mapping.
-- =====================================================================
create table bank_accounts (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenants(id) on delete cascade,
  account_id   uuid not null,
  bank_name    text not null,
  currency     text not null default 'MVR' check (currency ~ '^[A-Z]{3}$'),
  number_last4 text check (number_last4 ~ '^[0-9A-Za-z]{0,4}$'),
  csv_mapping  jsonb,           -- per-account column mapping (BML / MIB formats)
  unique (id, tenant_id),
  foreign key (account_id, tenant_id) references accounts (id, tenant_id)
);

create table payments (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id) on delete cascade,
  type             text not null check (type in ('receipt','payment')),
  number           text,
  contact_id       uuid,
  bank_account_id  uuid not null,
  date             date not null,
  amount           numeric(18,2) not null check (amount > 0),
  currency         text not null default 'MVR' check (currency ~ '^[A-Z]{3}$'),
  fx_rate          numeric(18,6) not null default 1 check (fx_rate > 0),
  status           text not null default 'draft' check (status in ('draft','posted','void')),
  journal_entry_id uuid,
  memo             text,
  unique (id, tenant_id),
  foreign key (contact_id, tenant_id)      references contacts (id, tenant_id),
  foreign key (bank_account_id, tenant_id) references bank_accounts (id, tenant_id),
  foreign key (journal_entry_id, tenant_id) references journal_entries (id, tenant_id)
);
create unique index payments_number_uq on payments (tenant_id, type, number) where number is not null;
create index on payments (tenant_id, date);

create table payment_allocations (
  id           uuid primary key default gen_random_uuid(),
  payment_id   uuid not null,
  tenant_id    uuid not null,
  document_id  uuid not null,
  amount       numeric(18,2) not null check (amount > 0),     -- document currency
  unique (payment_id, document_id),
  foreign key (payment_id, tenant_id)  references payments (id, tenant_id) on delete cascade,
  foreign key (document_id, tenant_id) references documents (id, tenant_id)
);
create index on payment_allocations (document_id);

create table bank_import_batches (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id) on delete cascade,
  bank_account_id  uuid not null,
  filename         text,
  row_count        int not null default 0,
  imported_by      uuid,
  imported_at      timestamptz not null default now(),
  unique (id, tenant_id),
  foreign key (bank_account_id, tenant_id) references bank_accounts (id, tenant_id)
);

create table bank_transactions (
  id                      uuid primary key default gen_random_uuid(),
  tenant_id               uuid not null,
  bank_account_id         uuid not null,
  date                    date not null,
  description             text not null default '',
  amount                  numeric(18,2) not null,       -- +ve = money in
  running_balance         numeric(18,2),
  import_batch_id         uuid,
  matched_payment_id      uuid,
  matched_journal_line_id uuid references journal_lines(id),
  dedupe_key              text generated always as
      (md5((date - date '2000-01-01')::text || '|' || amount::text || '|' || description || '|' || coalesce(running_balance::text, ''))) stored,
  unique (bank_account_id, dedupe_key),
  foreign key (bank_account_id, tenant_id) references bank_accounts (id, tenant_id),
  foreign key (import_batch_id, tenant_id) references bank_import_batches (id, tenant_id),
  foreign key (matched_payment_id, tenant_id) references payments (id, tenant_id),
  check (matched_payment_id is null or matched_journal_line_id is null)
);
create unique index bank_txn_one_match_payment on bank_transactions (matched_payment_id) where matched_payment_id is not null;
create unique index bank_txn_one_match_line on bank_transactions (matched_journal_line_id) where matched_journal_line_id is not null;
create index on bank_transactions (tenant_id, bank_account_id, date);
