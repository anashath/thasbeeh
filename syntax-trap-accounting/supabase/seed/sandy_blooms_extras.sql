-- Sandy Blooms Guesthouse (services template + tourism extras).
-- Run after onboarding the tenant:   psql -v tenant="'<tenant uuid>'" -f sandy_blooms_extras.sql
-- Green Tax rates live in tax_parameters (migration 0014): green_tax_per_night_usd_guesthouse (6).
insert into accounts (tenant_id, code, name, type, is_contra, ifrs_class, is_control)
values (:tenant::uuid, '4050', 'Room revenue',      'income',    false, 'Revenue (IFRS 15)',        false),
       (:tenant::uuid, '4060', 'Excursion revenue', 'income',    false, 'Revenue (IFRS 15)',        false),
       (:tenant::uuid, '2230', 'Green Tax payable', 'liability', false, 'Other current liabilities', false)
on conflict (tenant_id, code) do nothing;
