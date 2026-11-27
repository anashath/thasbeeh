-- Fixtures: users, firms, tenants A (rich), B (isolation target), G (clean, for reports), C/D/E/F (firm access).
do $$
declare
  v_tpl uuid := (select id from coa_templates where sector = 'services');
  v_u uuid; n text; v_tenant uuid; v_firm1 uuid; v_firm2 uuid; v_acc uuid;
begin
  foreach n in array array['owner_a','acct_a','clerk_a','viewer_a','owner_b','owner_g',
                           'firm_admin','firm_acct','firm_viewer','firm2_user','nobody'] loop
    insert into auth.users (email) values (n || '@example.test') returning id into v_u;
    perform t.reg(n, v_u);
  end loop;

  -- tenant A: GGST + TGST, monthly. Periods for 2025..2027.
  v_tenant := onboard_tenant('Tenant A', 'A-TIN', v_tpl, true, true, true, 'monthly', 1, null, 'full',
                             t.id('owner_a'), date '2025-01-01');
  perform t.reg('A', v_tenant);
  perform ensure_fiscal_year(v_tenant, date '2026-01-01');
  perform ensure_fiscal_year(v_tenant, date '2027-01-01');
  insert into tenant_users values (v_tenant, t.id('acct_a'), 'accountant'),
                                  (v_tenant, t.id('clerk_a'), 'clerk'),
                                  (v_tenant, t.id('viewer_a'), 'viewer');

  -- tenant B: GGST only
  v_tenant := onboard_tenant('Tenant B', 'B-TIN', v_tpl, true, true, false, 'quarterly', 1, null, 'full',
                             t.id('owner_b'), date '2027-01-01');
  perform t.reg('B', v_tenant);

  -- tenant G: clean books for report tests
  v_tenant := onboard_tenant('Tenant G', 'G-TIN', v_tpl, true, true, false, 'monthly', 1, null, 'full',
                             t.id('owner_g'), date '2027-01-01');
  perform t.reg('G', v_tenant);

  -- firms
  insert into firms (name, tin) values ('Firm One', 'F1') returning id into v_firm1;
  insert into firms (name, tin) values ('Firm Two', 'F2') returning id into v_firm2;
  perform t.reg('firm1', v_firm1); perform t.reg('firm2', v_firm2);
  insert into firm_users values (v_firm1, t.id('firm_admin'), 'firm_admin'),
                                (v_firm1, t.id('firm_acct'), 'firm_accountant'),
                                (v_firm1, t.id('firm_viewer'), 'firm_viewer'),
                                (v_firm2, t.id('firm2_user'), 'firm_admin');
  perform t.reg('C', onboard_tenant('Client C (full)',   'C', v_tpl, true, true, false, 'monthly', 1, v_firm1, 'full',   null, date '2027-01-01'));
  perform t.reg('D', onboard_tenant('Client D (review)', 'D', v_tpl, true, true, false, 'monthly', 1, v_firm1, 'review', null, date '2027-01-01'));
  perform t.reg('E', onboard_tenant('Client E (read)',   'E', v_tpl, true, true, false, 'monthly', 1, v_firm1, 'read',   null, date '2027-01-01'));
  perform t.reg('F', onboard_tenant('Client F (firm2)',  'F', v_tpl, true, true, false, 'monthly', 1, v_firm2, 'full',   null, date '2027-01-01'));

  -- contacts & banks
  foreach n in array array['A','B','G','C'] loop
    v_tenant := t.id(n);
    insert into contacts (tenant_id, type, name, tin, gst_registered)
      values (v_tenant, 'customer', 'Customer ' || n, 'CT-' || n, true) returning id into v_acc;
    perform t.reg('cust_' || n, v_acc);
    insert into contacts (tenant_id, type, name, tin, gst_registered)
      values (v_tenant, 'vendor', 'Vendor ' || n, 'VT-' || n, true) returning id into v_acc;
    perform t.reg('vend_' || n, v_acc);
    insert into bank_accounts (tenant_id, account_id, bank_name, currency, number_last4)
      values (v_tenant, t.acct(v_tenant, '1010'), 'BML', 'MVR', '1234') returning id into v_acc;
    perform t.reg('bank_' || n, v_acc);
  end loop;
  insert into bank_accounts (tenant_id, account_id, bank_name, currency, number_last4)
    values (t.id('A'), t.acct(t.id('A'), '1020'), 'BML', 'USD', '9999') returning id into v_acc;
  perform t.reg('bankusd_A', v_acc);
end $$;
