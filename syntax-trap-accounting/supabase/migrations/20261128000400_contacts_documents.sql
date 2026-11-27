-- =====================================================================
-- 0004  Contacts and documents
-- Additions to the handoff schema (all additive):
--   documents.external_ref   supplier's own invoice no. (MIRA input statement)
--   documents.tax_point      time of supply actually used for the rate
--   documents.memo
--   document_lines.tenant_id (RLS), .tax_recoverable (input-tax recovery)
-- =====================================================================
create table contacts (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references tenants(id) on delete cascade,
  type              text not null check (type in ('customer','vendor','both')),
  name              text not null,
  tin               text,
  gst_registered    boolean not null default false,
  default_currency  text check (default_currency ~ '^[A-Z]{3}$'),
  email             text,
  phone             text,
  is_active         boolean not null default true,
  unique (id, tenant_id)
);
create index on contacts (tenant_id);

create table documents (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references tenants(id) on delete cascade,
  type                 text not null check (type in ('invoice','credit_note','bill','debit_note')),
  number               text,
  external_ref         text,
  contact_id           uuid not null,
  supply_date          date,
  issue_date           date,
  due_date             date,
  tax_point            date,
  currency             text not null default 'MVR' check (currency ~ '^[A-Z]{3}$'),
  fx_rate              numeric(18,6) not null default 1 check (fx_rate > 0),
  status               text not null default 'draft' check (status in ('draft','posted','void')),
  related_document_id  uuid,
  journal_entry_id     uuid,
  memo                 text,
  einvoice_uid         text,
  einvoice_status      text,
  einvoice_qr          text,
  submitted_at         timestamptz,
  unique (id, tenant_id),
  foreign key (contact_id, tenant_id) references contacts (id, tenant_id),
  foreign key (related_document_id, tenant_id) references documents (id, tenant_id),
  check ((type in ('credit_note','debit_note')) = (related_document_id is not null))
);
create unique index documents_number_uq on documents (tenant_id, type, number) where number is not null;
create index on documents (tenant_id, type, status);
create index on documents (contact_id);

create table document_lines (
  id                  uuid primary key default gen_random_uuid(),
  document_id         uuid not null,
  tenant_id           uuid not null,
  line_no             int  not null,
  account_id          uuid not null,
  description         text,
  qty                 numeric(18,4) not null default 1,
  unit_price          numeric(18,4) not null default 0,
  tax_code_id         uuid references tax_codes(id),
  tax_rate_applied    numeric(6,3),
  price_includes_tax  boolean not null default false,
  tax_recoverable     boolean not null default true,
  net                 numeric(18,2),
  tax                 numeric(18,2),
  gross               numeric(18,2),
  unique (document_id, line_no),
  foreign key (document_id, tenant_id) references documents (id, tenant_id) on delete cascade,
  foreign key (account_id, tenant_id)  references accounts  (id, tenant_id)
);
create index on document_lines (tenant_id);
