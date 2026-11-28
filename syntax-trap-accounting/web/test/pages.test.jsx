import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as apiMod from '../src/lib/api.js';
import { TenantProvider, useTenant } from '../src/lib/tenant.jsx';
import { AuthProvider } from '../src/lib/auth.jsx';
import JournalEditor from '../src/pages/JournalEditor.jsx';
import DocumentEditor from '../src/pages/DocumentEditor.jsx';

const TID = '11111111-1111-1111-1111-111111111111';
const me = { user_id: 'u', tenants: [{ id: TID, name: 'Co', role: 'accountant', can_lock: true, base_currency: 'MVR' }], firms: [] };
const accounts = [
  { id: 'a1', code: '1000', name: 'Cash', type: 'asset', is_control: false },
  { id: 'a4', code: '4000', name: 'Service fees', type: 'income', is_control: false },
  { id: 'a6', code: '6100', name: 'Rent', type: 'expense', is_control: false },
  { id: 'ar', code: '1100', name: 'Receivables', type: 'asset', is_control: true },
];
const fakeAuth = { auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } };

function routes(extra = {}) {
  return vi.spyOn(apiMod, 'api').mockImplementation(async (path, opts = {}) => {
    if (path === '/me') return me;
    if (path.endsWith('/accounts')) return accounts;
    if (path.endsWith('/contacts')) return [{ id: 'c1', name: 'Ali Traders', type: 'customer', is_active: true }];
    if (path.includes('/tax-codes')) return [{ id: 't1', code: 'GGST_STD', treatment: 'standard', rate_on: '8' }, { id: 't2', code: 'TGST_STD', treatment: 'standard', rate_on: '17' }];
    for (const [k, v] of Object.entries(extra)) if (path.includes(k)) return typeof v === 'function' ? v(path, opts) : v;
    throw new Error('unexpected ' + path);
  });
}
const Gate = ({ children }) => (useTenant().tenant ? children : null);   // App's <Guarded/> does this in the real app
const mount = (ui, path) => render(
  <MemoryRouter initialEntries={[path]}><AuthProvider client={fakeAuth}><TenantProvider>
    <Routes><Route path="*" element={<Gate>{ui}</Gate>} /></Routes></TenantProvider></AuthProvider></MemoryRouter>);
beforeEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe('JournalEditor', () => {
  it('shows the imbalance live and only allows posting when balanced', async () => {
    const user = userEvent.setup(); routes(); 
    const { findByLabelText } = mount(<JournalEditor />, '/journals/new');
    await user.selectOptions(await findByLabelText('Account 1'), 'a6'); await user.type(screen.getByLabelText('Debit 1'), '500');
    await user.selectOptions(screen.getByLabelText('Account 2'), 'a1'); await user.type(screen.getByLabelText('Credit 2'), '450');
    expect(screen.getByRole('status')).toHaveTextContent('Out of balance by 50.00');
    expect(screen.getByRole('button', { name: /save & post/i })).toBeDisabled();
    await user.clear(screen.getByLabelText('Credit 2')); await user.type(screen.getByLabelText('Credit 2'), '500');
    expect(screen.getByRole('status')).toHaveTextContent('Balanced');
    expect(screen.getByRole('button', { name: /save & post/i })).toBeEnabled();
  });
  it('typing a debit clears the credit on the same line', async () => {
    const user = userEvent.setup(); routes();
    const { findByLabelText } = mount(<JournalEditor />, '/journals/new');
    const cr = await findByLabelText('Credit 1'); await user.type(cr, '10'); await user.type(screen.getByLabelText('Debit 1'), '5');
    expect(cr).toHaveValue('');
  });
  it('hides Save & post from a clerk', async () => {
    routes(); me.tenants[0].role = 'clerk';
    try { const { findByRole } = mount(<JournalEditor />, '/journals/new'); await findByRole('button', { name: /save draft/i }); expect(screen.queryByRole('button', { name: /save & post/i })).toBeNull(); }
    finally { me.tenants[0].role = 'accountant'; }
  });
});

describe('DocumentEditor', () => {
  it('previews tax at the rate in force and posts nothing until asked', async () => {
    const user = userEvent.setup(); const spy = routes();
    const { findByLabelText } = mount(<DocumentEditor />, '/documents/new?type=invoice');
    await user.type(await findByLabelText('Unit price 1'), '1000');
    await waitFor(() => expect(screen.getByLabelText('Tax 1').querySelector('option[value="TGST_STD"]')).not.toBeNull());
    await user.selectOptions(screen.getByLabelText('Tax 1'), 'TGST_STD');
    expect(screen.getByText('Total (MVR)').nextSibling).toHaveTextContent('1,170.00');
    await user.click(screen.getByLabelText('Tax inclusive 1'));          // 1000 incl 17% -> net 854.70
    expect(screen.getByText('Net (estimate)').nextSibling).toHaveTextContent('854.70');
    expect(spy.mock.calls.some(([, o]) => o?.method === 'POST')).toBe(false);
  });
  it('saves a draft with the entered lines, as strings', async () => {
    const user = userEvent.setup();
    const spy = routes({ '/documents': (p, o) => (o.method === 'POST' ? { id: 'd1' } : []) });
    const { findByLabelText } = mount(<DocumentEditor />, '/documents/new?type=invoice');
    await user.selectOptions(await findByLabelText('Customer'), 'c1');
    await user.type(screen.getByLabelText('Unit price 1'), '12.50');
    await user.click(screen.getByRole('button', { name: /save draft/i }));
    await waitFor(() => expect(spy.mock.calls.find(([, o]) => o?.method === 'POST')).toBeTruthy());
    const body = spy.mock.calls.find(([, o]) => o?.method === 'POST')[1].body;
    expect(body.type).toBe('invoice'); expect(body.contact_id).toBe('c1');
    expect(body.lines[0]).toMatchObject({ account_id: 'a4', unit_price: '12.50', qty: '1', tax_code: null });   // defaults to the first income account
  });
});
