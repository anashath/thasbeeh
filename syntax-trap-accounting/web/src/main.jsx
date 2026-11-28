import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './lib/auth.jsx';
import { TenantProvider } from './lib/tenant.jsx';
import App from './App.jsx';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider><TenantProvider><App /></TenantProvider></AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
