-- =====================================================================
-- 0012  Tax seed (system-wide). Every figure is a dated row.
-- =====================================================================
insert into tax_codes (code, name, sector, treatment) values
  ('GGST_STD',     'GGST standard rate',   'general', 'standard'),
  ('TGST_STD',     'TGST standard rate',   'tourism', 'standard'),
  ('ZERO',         'Zero-rated',           'any',     'zero'),
  ('EXEMPT',       'Exempt',               'any',     'exempt'),
  ('OUT_OF_SCOPE', 'Out of scope',         'any',     'out_of_scope');

insert into tax_rates (tax_code_id, rate, effective_from, effective_to, source_ref)
select tc.id, v.rate, v.f::date, v.t::date, v.src
  from (values
    ('GGST_STD',  6, '2012-01-01', '2022-12-31', 'Handoff seed'),
    ('GGST_STD',  8, '2023-01-01', null,         'Handoff seed'),
    ('TGST_STD', 12, '2014-11-01', '2022-12-31', 'Handoff seed'),
    ('TGST_STD', 16, '2023-01-01', '2025-06-30', 'Handoff seed'),
    ('TGST_STD', 17, '2025-07-01', null,         'Handoff seed'),
    ('ZERO',      0, '2011-10-01', null,         'Handoff seed')
  ) as v(code, rate, f, t, src)
  join tax_codes tc on tc.code = v.code and tc.tenant_id is null;

-- Parameters. Values marked UNCONFIRMED must be checked against MIRA circulars
-- before go-live (handoff section 11).
insert into tax_parameters (key, value, unit, effective_from, effective_to, source_ref) values
  ('ggst_registration_threshold_mvr', 1000000, 'MVR',  '2011-10-01', null,         'Handoff seed (current threshold)'),
  ('invoice_issue_deadline_days',            3, 'days', '2026-08-31', null,         'UNCONFIRMED - verify against MIRA circular'),
  ('miraconnect_mandatory',                  1, 'flag', '2027-01-01', null,         'Handoff seed');

-- DELIBERATELY NOT SEEDED (announced, not enacted - add only once confirmed):
--   update tax_parameters set effective_to = '2026-12-31'
--    where key = 'ggst_registration_threshold_mvr' and effective_to is null;
--   insert into tax_parameters (key, value, unit, effective_from, source_ref)
--   values ('ggst_registration_threshold_mvr', 1500000, 'MVR', '2027-01-01', '<MIRA circular ref>');
-- Green Tax per-night rates are seeded in 0014.
--
-- 1 OCT 2026 (Eighth Amendment to the GST Act, ratified 31 Aug 2026): this is NOT a rate change.
-- TGST stays 17% (from 2025-07-01). It extends tourism-rate GST to inbound tourism products /
-- agency and booking services supplied by non-residents without a fixed place of business
-- (s.15(a)(6)), with no registration threshold. One report says the government postponed that to
-- 2027-04-01; unconfirmed. Not seeded. If confirmed, record the effective date as a tax_parameters row.
