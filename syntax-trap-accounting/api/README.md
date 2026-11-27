# Syntax Trap API

Express service in front of the Supabase database. It is deliberately thin: **all accounting integrity lives in
Postgres** (see `../supabase`). The API never computes tax, balances or numbers.

## How a request runs
1. `Authorization: Bearer <Supabase access token>` is verified (HS256 secret or JWKS). The token's own `role` claim is ignored.
2. One transaction per request: `request.jwt.claims`/`sub` are set and `SET LOCAL ROLE authenticated`, exactly like PostgREST.
   So `auth.uid()`, RLS and the role checks in the posting functions all see the real user.
3. The handler runs, then `COMMIT`. Deferred triggers (debits = credits) fire at commit; any failure rolls the whole request back.
4. Postgres errors map to HTTP: `42501`→403, `P0002`→404, `23505/23503`→409, `23514/23000/P0001/23P01`→422, bad input→400.
   The DB's own message is returned (it says why: *"cannot post into locked period"*, *"journal entry … is unbalanced"*).
* A tenant you cannot see is a **404**, not 403. Every id in a path is also checked against the path's tenant, so a document
  of tenant X can't be driven through `/tenants/Y/...` even by a user who has both.
* Money/dates are strings end to end (no floats). Accepts numbers or numeric strings.

## Endpoints (`/v1`, all authenticated)
| Area | Routes |
|---|---|
| Me / firm | `GET /me` · `GET /firms/:fid/clients` |
| Tenants | `POST /tenants` (onboard: tenant + CoA clone + periods + access) · `GET/PATCH /tenants/:tid` · `GET/PUT/DELETE /tenants/:tid/users[/:user_id]` |
| Master data | `…/contacts` · `…/accounts` · `…/tax-codes?on=` · `GET /tax-parameters` |
| Periods | `GET …/periods` · `POST …/periods/ensure-year` · `POST …/periods/:id/status` |
| Documents | `…/documents` (list/create/get/PUT draft/DELETE draft) · `POST …/:id/post` · `POST …/:id/void` |
| Payments | `…/payments` (same shape, with `allocations`) · `POST …/:id/post` · `POST …/:id/void` |
| Journals | `…/journals` (drafts) · `POST …/:id/post` · `POST …/:id/reverse` |
| Bank | `…/bank-accounts` · `PUT …/:id/csv-mapping` · `POST …/:id/import` · `…/bank-transactions` · `…/:id/candidates` · `…/:id/match` · `…/:id/unmatch` |
| Reports (`?format=csv` supported) | `…/reports/trial-balance · profit-and-loss · gl · balance-sheet?as_at= · ageing/ar|ap?as_at= · mira/schedule · mira/output-statement · mira/input-statement · compliance/invoice-issue` (`from`,`to`,`basis=accrual|cash`) |
| Audit | `GET …/audit?table=&row_id=&before_id=&limit=` |

Bank CSV: a per-account **mapping** (`date`, `date_format`, `description`, `amount` *or* `debit`+`credit`, `balance`, `skip_rows`,
`delimiter`) is sent once with `save_mapping:true`. Bad rows are reported with row numbers; re-imports dedupe on
(date, amount, description, running balance). BML/MIB presets are not included — their real formats aren't in hand.

## Run
```
cp .env.example .env     # fill in, then:  node --env-file=.env src/server.js
npm test                 # throw-away Postgres + all migrations + 32 end-to-end tests
```
Node ≥ 20. The DB role in `DATABASE_URL` must be allowed to `SET ROLE authenticated` (Supabase's `postgres` is).

## Not done yet
* **MIRAconnect CSV/Excel layout** — `format=csv` on `mira/*` is a generic flat export until the v25.1 templates are available.
* BML/MIB bank presets; rate limiting; request logging/metrics; OpenAPI document; deployment config (Railway/Render).
* User-email lookup (needs the service role; `authenticated` can't read `auth.users`).
