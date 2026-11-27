import express from 'express';
import { makeAuth } from './auth.js';
import { mapError } from './errors.js';
import { coreRoutes } from './routes/core.js';
import { ledgerRoutes } from './routes/ledger.js';
import { bankRoutes } from './routes/bank.js';
import { reportRoutes } from './routes/reports.js';

export function createApp({ pool, config }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '8mb' }));

  const allowed = new Set(config.corsOrigins ?? []);
  app.use((req, res, next) => {
    const o = req.headers.origin;
    if (o && allowed.has(o)) {
      res.set({ 'Access-Control-Allow-Origin': o, Vary: 'Origin',
                'Access-Control-Allow-Headers': 'Authorization, Content-Type',
                'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS' });
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });

  app.get('/health', async (_req, res) => {
    try { await pool.query('select 1'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
  });

  const v1 = express.Router();
  v1.use(makeAuth(config));
  v1.use(coreRoutes(pool));
  v1.use(ledgerRoutes(pool));
  v1.use(bankRoutes(pool));
  v1.use(reportRoutes(pool));
  app.use('/v1', v1);

  app.use((_req, res) => res.status(404).json({ error: 'not found', code: 'not_found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON', code: 'bad_request' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'payload too large', code: 'too_large' });
    const m = mapError(err);
    if (m) return res.status(m.status).json({ ...m.body, ...(err.details ? { details: err.details } : {}) });
    console.error(err);
    res.status(500).json({ error: 'internal error', code: 'internal' });
  });
  return app;
}
