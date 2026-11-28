# Syntax Trap web (React + Vite PWA)

Thin client over the API in `../api`. It never computes accounting results: totals, tax rates and numbers come from
the ledger. The only client-side arithmetic is the **editor preview** (`src/lib/money.js`, BigInt decimals, same
rounding as the database), labelled "estimate" in the UI.

## Screens
Login (Supabase) · company switcher + onboarding (tenant, CoA sector, GST flags, FY month) · dashboard (receivables, payables,
drafts, unmatched bank lines, late invoices) · contacts · sales & purchases (invoice/credit note, bill/debit note: list, editor with
live tax preview, view, post, void, "credit note against this") · receipts & supplier payments (open-item allocation, auto-apply,
on-account) · journals (live balance indicator, post, reverse) · bank (accounts, CSV import with saved column mapping, match/unmatch) ·
reports (TB, P&L, balance sheet, GL, ageing, MIRA schedule + statements, late invoices; accrual/cash; CSV download) ·
fiscal periods (lock/reopen/close) · audit log · firm panel (client list → switch into a client) · settings & team.

Buttons follow the user's role (clerk = drafts only, viewer = read, accountant/owner post; firm "review" access can lock) — but that is
cosmetic: the database enforces every rule. If a post is refused (locked period, unbalanced, …) the draft is kept and the reason shown.

## Run
```
cp .env.example .env          # VITE_API_URL, VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY
npm run dev                   # proxies /api -> http://localhost:8080
npm test                      # 22 unit/component tests (vitest)
scripts/e2e.sh                # full stack: throw-away Postgres + API + production build + headless Chromium
```
`scripts/e2e.sh` drives onboarding → customer → invoice (17% TGST preview, post) → bank account → receipt (rejected, then fixed) →
journal → period lock rejection → reports/CSV/MIRA schedule → audit log → 390px mobile layout, and fails on any console error.
It signs a session with a test secret instead of calling Supabase Auth, so real login against Supabase is not covered.

## Not done yet
Real-Supabase login/refresh test; credit/debit note line pre-fill from the original; bank matching to journal lines (API supports it);
Green Tax calculation screen for guesthouses; MIRAconnect-format export (template needed); offline write queue (PWA currently caches the
app shell only — API data is deliberately never cached); i18n (Dhivehi); accessibility audit.
