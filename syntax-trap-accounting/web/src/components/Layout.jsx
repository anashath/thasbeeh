import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { useTenant } from '../lib/tenant.jsx';
import { roleLabel } from './ui.jsx';

const NAV = [
  ['/', 'Dashboard'], ['/sales', 'Sales'], ['/purchases', 'Purchases'], ['/payments', 'Payments'],
  ['/journals', 'Journals'], ['/bank', 'Bank'], ['/contacts', 'Contacts'], ['/reports', 'Reports'],
  ['/periods', 'Periods'], ['/audit', 'Audit'], ['/settings', 'Settings'],
];

export default function Layout() {
  const { signOut } = useAuth();
  const { tenants, tenant, select, firms } = useTenant();
  const nav = useNavigate();
  return (
    <div className="shell">
      <header className="topbar">
        <strong className="brand">Syntax Trap</strong>
        <select aria-label="Company" value={tenant?.id ?? ''} onChange={e => { if (e.target.value === '__new') nav('/new-tenant'); else { select(e.target.value); nav('/'); } }}>
          {tenants.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          <option value="__new">+ New company…</option>
        </select>
        {tenant && <span className="chip" title={tenant.can_lock ? 'Can lock periods' : ''}>{roleLabel[tenant.role]}{tenant.can_lock && tenant.role === 'viewer' ? ' · can lock' : ''}</span>}
        <span className="spacer" />
        {firms.length > 0 && <NavLink to="/firm" className="toplink">Firm</NavLink>}
        <button className="link" onClick={signOut}>Sign out</button>
      </header>
      <nav className="sidenav" aria-label="Main">
        {NAV.map(([to, label]) => <NavLink key={to} to={to} end={to === '/'}>{label}</NavLink>)}
      </nav>
      <main><Outlet /></main>
    </div>
  );
}
