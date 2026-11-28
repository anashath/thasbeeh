# Syntax Trap Accounting

Multi-tenant double-entry GL for Maldivian SMEs, sold through accounting firms.
Stack: Supabase (Postgres + RLS) · Node/Express API · React/Vite PWA. See the build handoff for scope.

**Status: database (weeks 1–3) and API complete; web UI built (first full pass).**
DB suite: 367 assertions · API: 32 integration tests · web: 22 unit tests + a full-stack browser flow (`web/scripts/e2e.sh`).
See `api/README.md` and `web/README.md`.

```
supabase/
  migrations/   0001 tenancy+access · 0002 CoA+periods · 0003 tax · 0004 documents · 0005 journals
                0006 payments+bank · 0007 audit+numbering · 0008 integrity triggers · 0009 posting fns
                0010 ledger views+reports · 0011 RLS+grants · 0012 tax seed · 0013 CoA seed
  seed/         sandy_blooms_extras.sql (4050/4060/2230)
  tests/        run.sh  +  shim, assertion lib, fixtures, 10_…40_ test files
```

## Run the tests

```
supabase/tests/run.sh          # throw-away local Postgres 14+; needs initdb/psql, btree_gist
```
No Supabase CLI or pgTAP needed: `00_supabase_shim.sql` stubs `auth.users`/`auth.uid()` and the API roles,
`01_testlib.sql` is a small assert library (`t.ok/eq/throws/lives`). Roles are impersonated with
`SET ROLE authenticated` + `request.jwt.claim.sub`, so RLS and role checks are tested for real.
Test 13 runs 50 genuinely parallel psql sessions. The suite was also mutation-checked: dropping any of the
balance/period/immutability/guard triggers, RLS policies, role checks, audit triggers or the numbering lock fails tests.

| Handoff test | Where |
|---|---|
| 1–4, 7, 15 | `10_integrity.sql` |
| 5, 6, 12 | `20_tax_posting.sql` |
| 8, 9, 10 | `30_security.sql` |
| 11, 14 | `40_reports.sql` |
| 13 | `run.sh` (parallel sessions) |

## How integrity is enforced (all in the DB)

* **Balance / ≥2 lines**: deferred constraint triggers on `journal_lines` and `journal_entries.status`.
* **Immutability**: BEFORE triggers on entries, lines, documents, doc lines, payments, allocations. The only
  allowed change to a posted entry is `posted → reversed`, and only when a posted mirror entry already references it.
* **Period guard / numbering / role check / stamps** run in triggers on the `draft → posted` transition, so a direct
  `UPDATE` gets the same checks as `post_journal_entry()`. Clients cannot forge posted rows (RLS allows drafts only;
  insert triggers refuse non-draft rows).
* **Gap-free numbers**: `next_document_number()` bumps a `document_sequences` row inside the caller's transaction.
* **RLS**: every table; `tenant_id IN (SELECT user_tenant_ids())`. Execute rights on functions are revoked from
  PUBLIC/anon and granted per function to `authenticated`.
* A `NULL auth.uid()` is treated as a trusted backend/system connection (migrations, service key, module posting).
  Never hand that connection to a browser.

## Decisions & deviations from the handoff (please review)

Additive schema changes: `tax_codes.sector` also allows `'any'` (ZERO/EXEMPT/OUT_OF_SCOPE); `coa_templates.sector` allows
`'base'`; `coa_template_accounts.is_contra`; `documents.external_ref` (supplier invoice no. for the MIRA input statement),
`.tax_point` (time of supply actually used), `.memo`; `document_lines.tenant_id` and `.tax_recoverable`;
`payments.number/memo` and a `'void'` status; `payment_allocations.tenant_id`; `bank_transactions.tenant_id/running_balance/dedupe_key`;
`bank_import_batches`; `bank_accounts.csv_mapping`.

Judgement calls:
1. **Firm roles**: `full`→accountant, `review`→viewer + lock, `read`→viewer, as specified; additionally a `firm_viewer`
   is capped at viewer (and cannot lock) whatever the client's access level. Only `firm_admin`s manage `firm_users`.
2. **Control accounts (1100/2000)** accept lines with a `contact_id` from sources `invoice/bill/payment` **and `import`**
   (so opening balances can be loaded). Manual journals cannot touch them — so USD receivable/payable revaluation
   cannot be a plain manual journal in v1; decide how you want that handled.
3. **Credit/debit notes** must reference a posted original (same contact/currency), are capped at its total, and use the
   rate in force at the *original's* tax point. Outstanding = gross − allocations − notes.
4. **Receipts/payments** allocate to invoices/bills only, same currency. Realised FX on settlement goes to 6900.
   Unallocated amounts post to AR/AP "on account" and show as `unapplied` in ageing.
5. **Reversing** a document/payment entry also voids it (blocked while payments/notes reference it).
6. **Cash basis**: payments pass through; invoice/bill entries are re-dated per allocation and scaled (cumulative
   rounding, AR/AP line is the plug so every slice balances to the cent). Credit/debit notes contribute nothing on cash basis.
7. **Time of supply**: `least(supply_date, earliest draft/posted receipt allocated)`; stored as `documents.tax_point`
   and used for the MIRA period.
8. **Balance sheet** shows cumulative unclosed P&L as its own equity line (no year-end close in v1).
9. Non-GST-registered tenants may only use `OUT_OF_SCOPE`/no tax code; GGST/TGST codes also need the tenant flag.
10. `document_sequences` is not audited (counter noise); every other business table is.

## Not seeded on purpose

* `ggst_registration_threshold_mvr = 1,500,000` from 2027-01-01 — announced, not enacted (SQL left commented in `0012`).
* `invoice_issue_deadline_days = 3` **is** seeded, flagged `UNCONFIRMED` in `source_ref`.
* Green Tax is seeded in `0014` (guesthouse USD 6, resort/hotel/vessel USD 12 per guest per night, from 2025-01-01) from MIRA circular summaries — verify against the official table.
* **1 Oct 2026 GST change is not a rate change**: TGST stays 17%; the Eighth Amendment extends it to non-resident inbound-tourism suppliers (possibly postponed to 2027-04-01, unconfirmed). Nothing seeded; irrelevant to resident tenants' rate lookup.

## Needs input before go-live

* MIRAconnect 205/206 **upload layout** and the BML/MIB **CSV column formats** — not in the handoff, so
  `report_mira_*` return the data (whole-MVR summary + statements) but the CSV/Excel writers and bank parsers
  (API layer) are still to be written against the real specs. Quarterly filers are bucketed by calendar quarter — confirm.
* Circular checks in handoff §11.

## Next (weeks 4–10)

API (Express; forward the user JWT to Supabase so `auth.uid()` is set), onboarding UI, documents/payments/journals,
bank CSV import + matching UI, period lock, reports UI + exports, firm panel, audit viewer.
