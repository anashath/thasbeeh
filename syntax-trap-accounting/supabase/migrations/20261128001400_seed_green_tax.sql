-- =====================================================================
-- 0014  Green Tax per-night rates (USD per guest per night), date-effective
-- Source: MIRA circular on Green Tax rate changes effective 2025-01-01 (as summarised
-- by MIRA's Green Tax pages/press). Official rate table not read directly: verify before go-live.
-- Pre-2025 rates are not seeded (not needed for the pilot, which opens 2027-04).
-- Exemptions/rules (children under 2 exempt; stays < 12h not charged for that
-- 24h block) are application logic for the Green Tax calculation, not rates.
-- =====================================================================
insert into tax_parameters (key, value, unit, effective_from, effective_to, source_ref) values
  ('green_tax_per_night_usd_guesthouse', 6,  'USD per guest per night', '2025-01-01', null,
   'MIRA circular re changes to Green Tax rates 2025-01-01 (guesthouses). VERIFY against official rate table'),
  ('green_tax_per_night_usd_resort',     12, 'USD per guest per night', '2025-01-01', null,
   'MIRA circular re changes to Green Tax rates 2025-01-01 (resorts, hotels, safari vessels). VERIFY against official rate table');
