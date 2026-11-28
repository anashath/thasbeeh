import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './lib/auth.jsx';
import { useTenant } from './lib/tenant.jsx';
import Layout from './components/Layout.jsx';
import { Loading, ErrorBox } from './components/ui.jsx';
import Login from './pages/Login.jsx';
import NewTenant from './pages/NewTenant.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Contacts from './pages/Contacts.jsx';
import Documents from './pages/Documents.jsx';
import DocumentEditor from './pages/DocumentEditor.jsx';
import DocumentView from './pages/DocumentView.jsx';
import Payments from './pages/Payments.jsx';
import PaymentEditor from './pages/PaymentEditor.jsx';
import PaymentView from './pages/PaymentView.jsx';
import Journals from './pages/Journals.jsx';
import JournalEditor from './pages/JournalEditor.jsx';
import Bank from './pages/Bank.jsx';
import Reports from './pages/Reports.jsx';
import Periods from './pages/Periods.jsx';
import Audit from './pages/Audit.jsx';
import Firm from './pages/Firm.jsx';
import Settings from './pages/Settings.jsx';

function Guarded() {
  const { session } = useAuth();
  const { loading, error, tenants } = useTenant();
  if (session === undefined) return <Loading what="Signing in" />;
  if (!session) return <Navigate to="/login" replace />;
  if (loading) return <Loading />;
  if (error) return <div style={{ padding: '2rem' }}><ErrorBox error={error} /></div>;
  return <Layout key={tenants.length} />;
}

export default function App() {
  const { tenant, firms, loading } = useTenant();
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<Guarded />}>
        <Route path="/new-tenant" element={<NewTenant />} />
        <Route path="/firm" element={<Firm />} />
        {!tenant && !loading ? (
          <Route path="*" element={firms.length ? <Navigate to="/firm" replace /> : <Navigate to="/new-tenant" replace />} />
        ) : (<>
          <Route index element={<Dashboard />} />
          <Route path="/contacts" element={<Contacts />} />
          <Route path="/sales" element={<Documents kind="sales" />} />
          <Route path="/purchases" element={<Documents kind="purchases" />} />
          <Route path="/documents/new" element={<DocumentEditor />} />
          <Route path="/documents/:id" element={<DocumentView />} />
          <Route path="/documents/:id/edit" element={<DocumentEditor />} />
          <Route path="/payments" element={<Payments />} />
          <Route path="/payments/new" element={<PaymentEditor />} />
          <Route path="/payments/:id" element={<PaymentView />} />
          <Route path="/payments/:id/edit" element={<PaymentEditor />} />
          <Route path="/journals" element={<Journals />} />
          <Route path="/journals/new" element={<JournalEditor />} />
          <Route path="/journals/:id" element={<JournalEditor />} />
          <Route path="/bank" element={<Bank />} />
          <Route path="/reports/:name?" element={<Reports />} />
          <Route path="/periods" element={<Periods />} />
          <Route path="/audit" element={<Audit />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </>)}
      </Route>
    </Routes>
  );
}
