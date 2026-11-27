-- Sandy Blooms Guesthouse (services template + tourism extras).
-- Run after onboarding the tenant:   psql -v tenant="'<tenant uuid>'" -f sandy_blooms_extras.sql
-- Green Tax: the per-night rate is NOT hard-coded anywhere. Add it as a dated
-- tax_parameters row once confirmed, e.g.
--   insert into tax_parameters (key, value, unit, effective_from, source_ref)
--   values ('green_tax_per_night_usd', <rate>, 'USD', '<date>', '<circular>');
insert into accounts (tenant_id, code, name, type, is_contra, ifrs_class, is_control)
values (:tenant::uuid, '4050', 'Room revenue',      'income',    false, 'Revenue (IFRS 15)',        false),
       (:tenant::uuid, '4060', 'Excursion revenue', 'income',    false, 'Revenue (IFRS 15)',        false),
       (:tenant::uuid, '2230', 'Green Tax payable', 'liability', false, 'Other current liabilities', false)
on conflict (tenant_id, code) do nothing;
