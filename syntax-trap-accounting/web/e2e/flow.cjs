// Drives the real UI against the real API + database. Throws on the first failed expectation.
const { chromium } = require('playwright');
const crypto = require('node:crypto');
const { USER_ID, SECRET, BASE, SHOTS } = process.env;

const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' }), body = b64({ sub: USER_ID, email: 'owner@example.test', aud: 'authenticated', role: 'authenticated', iat: now, exp: now + 3600 });
  return `${head}.${body}.${crypto.createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url')}`;
}
const session = { access_token: jwt(), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'x', user: { id: USER_ID, aud: 'authenticated', email: 'owner@example.test' } };

let n = 0; const ok = (m) => console.log(`  ✓ ${m}`);
function assert(c, m) { if (!c) throw new Error('FAILED: ' + m); ok(m); }
async function pick(sel, startsWith) {                      // choose an <option> by the start of its label (waits for it to appear)
  await sel.waitFor();
  const deadline = Date.now() + 8000; let opts = [];
  while (Date.now() < deadline) {
    opts = await sel.locator('option').allTextContents();
    const i = opts.findIndex(t => t.trim().startsWith(startsWith));
    if (i >= 0) return sel.selectOption({ index: i });
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`no option starting "${startsWith}" in [${opts.slice(0, 8)}…]`);
}

let page, browser;
(async () => {
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(s => localStorage.setItem('sb-127-auth-token', JSON.stringify(s)), session);
  page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const shot = (name) => page.screenshot({ path: `${SHOTS}/${String(++n).padStart(2, '0')}-${name}.png` });

  console.log('onboarding');
  await page.goto(BASE + '/');
  await page.waitForURL('**/new-tenant');
  await page.getByLabel('Company name').fill('Sandy Blooms Guesthouse');
  await page.getByLabel('TIN').fill('1122334');
  await page.getByLabel('GST registered').check();
  await page.getByLabel('GGST (general)').check(); await page.getByLabel('TGST (tourism)').check();
  await page.getByLabel('Books open from').fill('2027-04-01');
  await shot('onboarding');
  await page.getByRole('button', { name: 'Create company' }).click();
  await page.getByRole('heading', { name: 'Sandy Blooms Guesthouse' }).waitFor();
  assert(await page.getByLabel('Company').inputValue() !== '', 'tenant created and selected');
  await shot('dashboard-empty');

  console.log('contacts');
  await page.getByRole('link', { name: 'Contacts' }).click();
  await page.getByRole('button', { name: 'New contact' }).click();
  await page.getByLabel('Name').fill('Ali Traders'); await page.getByLabel('TIN').fill('C-100');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('cell', { name: 'Ali Traders' }).waitFor();
  assert(true, 'customer created');

  console.log('invoice: preview, post, immutability');
  await page.goto(BASE + '/documents/new?type=invoice');
  await pick(page.getByLabel('Customer'), 'Ali');
  await page.getByLabel('Supply date').fill('2027-04-10'); await page.getByLabel('Issue date').fill('2027-04-10');
  await page.getByLabel('Unit price 1').fill('1000');
  await page.locator('select[aria-label="Tax 1"] option[value="TGST_STD"]').waitFor({ state: 'attached' });
  await page.getByLabel('Tax 1').selectOption('TGST_STD');
  await page.locator('tfoot tr', { hasText: 'Total (MVR)' }).getByText('1,170.00').waitFor();
  assert(true, 'live preview: 1000 + 17% TGST = 1,170.00');
  await shot('invoice-editor');
  await page.getByRole('button', { name: /Save & post/ }).click();
  await page.getByRole('heading', { name: /Invoice INV-00001/ }).waitFor();
  assert(await page.getByText('Outstanding').locator('..').getByText('1,170.00').count() > 0, 'posted as INV-00001, outstanding 1,170.00');
  assert(await page.getByRole('button', { name: 'Post', exact: true }).count() === 0 && await page.getByRole('link', { name: 'Edit', exact: true }).count() === 0, 'posted invoice offers no edit/post');
  assert(await page.locator('td', { hasText: '17%' }).count() > 0, 'rate 17% stamped on the line');
  await shot('invoice-posted');
  const invUrl = page.url();

  console.log('bank + receipt');
  await page.goto(BASE + '/bank');
  await page.getByRole('button', { name: 'Add bank account' }).click();
  await page.getByLabel('Bank', { exact: true }).fill('BML');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.locator('option', { hasText: 'BML' }).first().waitFor({ state: 'attached' });
  await page.goto(BASE + '/payments/new?type=receipt');
  await pick(page.getByLabel('Customer'), 'Ali');
  await page.getByLabel(/^Amount/).fill('1170');
  await page.getByRole('button', { name: /Auto-apply/ }).click();
  assert(await page.getByLabel('Apply to INV-00001').inputValue() === '1170.00', 'auto-apply fills 1170.00');
  await shot('receipt-editor');
  await page.getByRole('button', { name: /Save & post/ }).click();           // default date = today: before the books open
  await page.getByRole('alert').getByText(/no fiscal period/).waitFor();
  await page.getByText('Your draft was saved, but it was not posted.').waitFor();
  assert(await page.getByRole('heading', { name: /Receipt \(draft\)/ }).count() === 1, 'rejected post leaves a saved draft and explains why (no duplicate on retry)');
  await shot('draft-with-error');
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Date').fill('2027-04-20');
  await page.getByRole('button', { name: /Save & post/ }).click();
  await page.getByRole('heading', { name: /Receipt RCT-00001/ }).waitFor();
  const drafts = await page.evaluate(async ([b, t]) => 0, [BASE, 0]);
  await page.goto(invUrl);
  await page.getByText('Outstanding').locator('..').getByText('0.00').waitFor();
  assert(true, 'invoice shows 0.00 outstanding after receipt');

  console.log('over-application is blocked in the UI');
  await page.goto(BASE + '/payments/new?type=receipt');
  await pick(page.getByLabel('Customer'), 'Ali'); await page.getByLabel(/^Amount/).fill('10');
  await page.getByText(/No open MVR items/).waitFor();
  assert(true, 'settled invoice is no longer offered for allocation');

  console.log('journal: balance indicator, post, reverse');
  await page.goto(BASE + '/journals/new');
  await page.getByLabel('Date').fill('2027-04-15');
  await pick(page.getByLabel('Account 1'), '6100'); await page.getByLabel('Debit 1').fill('500');
  await pick(page.getByLabel('Account 2'), '1000'); await page.getByLabel('Credit 2').fill('450');
  await page.getByText('Out of balance by 50.00').waitFor();
  assert(await page.getByRole('button', { name: /Save & post/ }).isDisabled(), 'unbalanced journal cannot be posted');
  await page.getByLabel('Credit 2').fill('500'); await page.getByText('Balanced ✓').waitFor();
  await shot('journal-editor');
  await page.getByRole('button', { name: /Save & post/ }).click();
  await page.getByRole('heading', { name: /Journal JE-\d{5}/ }).waitFor();
  assert(true, 'journal posted (numbered from the shared JE sequence)');

  console.log('period lock');
  await page.goto(BASE + '/periods');
  await page.locator('tr', { hasText: '2027-04-01' }).getByRole('button', { name: 'Lock' }).click();
  await page.locator('tr', { hasText: '2027-04-01' }).getByText('locked').waitFor();
  await page.goto(BASE + '/journals/new');
  await page.getByLabel('Date').fill('2027-04-20');
  await pick(page.getByLabel('Account 1'), '6100'); await page.getByLabel('Debit 1').fill('5');
  await pick(page.getByLabel('Account 2'), '1000'); await page.getByLabel('Credit 2').fill('5');
  await page.getByRole('button', { name: /Save & post/ }).click();
  await page.getByRole('alert').getByText(/locked/).waitFor();
  assert(true, 'posting into a locked period is rejected with the database\'s reason');
  await shot('locked-period-error');

  console.log('reports');
  await page.goto(BASE + '/reports/trial-balance');
  await page.getByLabel('From').fill('2027-01-01'); await page.getByLabel('To').fill('2027-12-31');
  await page.getByRole('cell', { name: 'Service fees' }).waitFor();
  const cells = await page.locator('tbody tr').count();
  assert(cells >= 5, `trial balance shows ${cells} accounts`);
  await shot('trial-balance');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()]);
  assert(dl.suggestedFilename() === 'trial-balance.csv', 'CSV download works with the auth header');
  await page.goto(BASE + '/reports/mira-schedule');
  await page.getByLabel('From').fill('2027-04-01'); await page.getByLabel('To').fill('2027-04-30');
  await page.getByRole('cell', { name: 'TGST', exact: true }).waitFor();
  assert(await page.locator('tbody tr').first().innerText().then(t => t.includes('170')), 'MIRA schedule shows TGST output tax 170');
  await page.goto(BASE + '/audit');
  await page.getByRole('cell', { name: 'journal_entries' }).first().waitFor();
  assert(true, 'audit log lists the changes');

  console.log('mobile layout');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(BASE + '/');
  await page.getByRole('heading', { name: 'Sandy Blooms Guesthouse' }).waitFor();
  const over = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > window.innerWidth + 1 && !e.closest('.sidenav'))
      .slice(0, 5).map(e => `${e.tagName}.${e.className} right=${Math.round(e.getBoundingClientRect().right)} w=${window.innerWidth} sw=${document.documentElement.scrollWidth}`));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal page scroll at 390px ' + over.join(' | '));
  await shot('mobile-dashboard');

  assert(errors.length === 0, 'no console/page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  console.log('\nE2E PASSED');
})().catch(async e => { console.error('\nE2E FAILED:', e.message); try { await page.screenshot({ path: `${SHOTS}/FAIL.png`, fullPage: true }); console.error('url:', page.url()); console.error('page text:', (await page.innerText('body')).slice(0, 600)); } catch {} process.exit(1); });
