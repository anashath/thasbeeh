import { jwtVerify, createRemoteJWKSet } from 'jose';
import { HttpError } from './errors.js';

/** Verifies a Supabase access token; sets req.claims = { sub, role:'authenticated', email, ... }. */
export function makeAuth(cfg) {
  const secret = cfg.jwtSecret ? new TextEncoder().encode(cfg.jwtSecret) : null;
  const jwks = cfg.jwksUrl ? createRemoteJWKSet(new URL(cfg.jwksUrl)) : null;
  const opts = cfg.jwtIssuer ? { issuer: cfg.jwtIssuer } : {};
  return async function auth(req, _res, next) {
    try {
      const h = req.headers.authorization || '';
      const m = /^Bearer (.+)$/i.exec(h);
      if (!m) throw new HttpError(401, 'missing bearer token', 'unauthenticated');
      let payload;
      try {
        ({ payload } = await jwtVerify(m[1], jwks ?? secret, { ...opts, algorithms: jwks ? undefined : ['HS256'] }));
      } catch { throw new HttpError(401, 'invalid or expired token', 'unauthenticated'); }
      if (!payload.sub) throw new HttpError(401, 'token has no subject', 'unauthenticated');
      // Never trust a client-chosen role: the DB role is always `authenticated`.
      req.claims = { sub: payload.sub, role: 'authenticated', email: payload.email, aud: payload.aud };
      next();
    } catch (e) { next(e); }
  };
}
