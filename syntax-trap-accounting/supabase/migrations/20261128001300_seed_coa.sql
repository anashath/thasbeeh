-- =====================================================================
-- 0013  CoA templates (generated from handoff section 8)
-- =====================================================================

with t as (insert into coa_templates (sector, name, version) values ('base', 'Base (all sectors)', 1) returning id)
insert into coa_template_accounts (template_id, code, name, type, is_contra, ifrs_class, is_control)
select t.id, v.code, v.name, v.type, v.is_contra, v.ifrs_class, v.is_control from t, (values
  ('1000','Cash on hand','asset',false,'Cash and cash equivalents',false),
  ('1010','Bank – MVR current account','asset',false,'Cash and cash equivalents',false),
  ('1020','Bank – USD account','asset',false,'Cash and cash equivalents',false),
  ('1100','Trade receivables (control)','asset',false,'Trade and other receivables',true),
  ('1150','Allowance for expected credit loss','asset',true,'Trade and other receivables',false),
  ('1200','Prepayments and deposits','asset',false,'Trade and other receivables',false),
  ('1300','GST input tax recoverable','asset',false,'Other current assets',false),
  ('1500','Furniture, fixtures and equipment','asset',false,'Property, plant and equipment',false),
  ('1510','Motor vehicles','asset',false,'Property, plant and equipment',false),
  ('1590','Accumulated depreciation','asset',true,'Property, plant and equipment',false),
  ('1600','Right-of-use assets','asset',false,'Right-of-use assets (IFRS 16)',false),
  ('2000','Trade payables (control)','liability',false,'Trade and other payables',true),
  ('2100','Accrued expenses','liability',false,'Trade and other payables',false),
  ('2200','GGST output tax payable','liability',false,'Other current liabilities',false),
  ('2210','TGST output tax payable','liability',false,'Other current liabilities',false),
  ('2300','Income tax payable','liability',false,'Current tax liabilities',false),
  ('2310','Withholding tax payable','liability',false,'Other current liabilities',false),
  ('2400','Salaries payable','liability',false,'Trade and other payables',false),
  ('2410','Pension payable (employee + employer)','liability',false,'Trade and other payables',false),
  ('2500','Lease liabilities','liability',false,'Lease liabilities (IFRS 16)',false),
  ('2600','Bank loans','liability',false,'Borrowings',false),
  ('3000','Share capital / partners'' capital','equity',false,'Share capital',false),
  ('3100','Retained earnings','equity',false,'Retained earnings',false),
  ('3200','Drawings / dividends','equity',false,'Retained earnings',false),
  ('4900','Other income','income',false,'Other income',false),
  ('6000','Salaries and wages','expense',false,'Employee benefits expense',false),
  ('6010','Pension contribution (employer)','expense',false,'Employee benefits expense',false),
  ('6100','Rent (short-term and low-value)','expense',false,'Other operating expenses',false),
  ('6200','Electricity and water','expense',false,'Other operating expenses',false),
  ('6300','Telephone and internet','expense',false,'Other operating expenses',false),
  ('6400','Professional and audit fees','expense',false,'Other operating expenses',false),
  ('6500','Bank charges','expense',false,'Finance costs',false),
  ('6600','Depreciation','expense',false,'Depreciation and amortisation',false),
  ('6700','Interest on lease liabilities and loans','expense',false,'Finance costs',false),
  ('6800','Expected credit loss expense','expense',false,'Impairment losses on financial assets',false),
  ('6900','Foreign exchange gain/loss','expense',false,'Other gains and losses',false),
  ('7000','Income tax expense','expense',false,'Income tax expense',false)
) as v(code, name, type, is_contra, ifrs_class, is_control);

with t as (insert into coa_templates (sector, name, version) values ('retail', 'Retail and trading', 1) returning id)
insert into coa_template_accounts (template_id, code, name, type, is_contra, ifrs_class, is_control)
select t.id, v.code, v.name, v.type, v.is_contra, v.ifrs_class, v.is_control from t, (values
  ('1400','Inventory – goods for resale','asset',false,'Inventories',false),
  ('1410','Goods in transit','asset',false,'Inventories',false),
  ('4000','Sales – goods','income',false,'Revenue (IFRS 15)',false),
  ('4010','Sales returns and discounts','income',true,'Revenue (IFRS 15)',false),
  ('5000','Cost of goods sold','expense',false,'Cost of sales',false),
  ('5010','Import duty and freight inward','expense',false,'Cost of sales',false),
  ('5020','Inventory write-downs and shrinkage','expense',false,'Cost of sales',false),
  ('6150','Shop and warehouse rent','expense',false,'Other operating expenses',false),
  ('6250','Delivery and distribution','expense',false,'Distribution costs',false)
) as v(code, name, type, is_contra, ifrs_class, is_control);

with t as (insert into coa_templates (sector, name, version) values ('services', 'Services', 1) returning id)
insert into coa_template_accounts (template_id, code, name, type, is_contra, ifrs_class, is_control)
select t.id, v.code, v.name, v.type, v.is_contra, v.ifrs_class, v.is_control from t, (values
  ('1120','Unbilled revenue (contract assets)','asset',false,'Contract assets (IFRS 15)',false),
  ('2700','Advances from customers (contract liabilities)','liability',false,'Contract liabilities (IFRS 15)',false),
  ('4000','Service fees','income',false,'Revenue (IFRS 15)',false),
  ('4020','Retainer and subscription income','income',false,'Revenue (IFRS 15)',false),
  ('5100','Subcontractor costs','expense',false,'Cost of sales',false),
  ('5110','Direct staff costs','expense',false,'Cost of sales',false),
  ('6350','Software subscriptions','expense',false,'Other operating expenses',false),
  ('6450','Travel and transport','expense',false,'Other operating expenses',false)
) as v(code, name, type, is_contra, ifrs_class, is_control);

with t as (insert into coa_templates (sector, name, version) values ('fnb', 'Food and beverage', 1) returning id)
insert into coa_template_accounts (template_id, code, name, type, is_contra, ifrs_class, is_control)
select t.id, v.code, v.name, v.type, v.is_contra, v.ifrs_class, v.is_control from t, (values
  ('1400','Inventory – food','asset',false,'Inventories',false),
  ('1420','Inventory – beverages','asset',false,'Inventories',false),
  ('1430','Inventory – packaging and consumables','asset',false,'Inventories',false),
  ('2220','Service charge payable to staff','liability',false,'Trade and other payables',false),
  ('4000','Food sales','income',false,'Revenue (IFRS 15)',false),
  ('4030','Beverage sales','income',false,'Revenue (IFRS 15)',false),
  ('4040','Delivery and takeaway sales','income',false,'Revenue (IFRS 15)',false),
  ('5000','Cost of food','expense',false,'Cost of sales',false),
  ('5030','Cost of beverages','expense',false,'Cost of sales',false),
  ('5040','Wastage and spoilage','expense',false,'Cost of sales',false),
  ('6260','Delivery platform commissions','expense',false,'Distribution costs',false),
  ('6270','Gas and kitchen fuel','expense',false,'Other operating expenses',false)
) as v(code, name, type, is_contra, ifrs_class, is_control);
