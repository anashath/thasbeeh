import { SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
import { makePool } from '../src/db.js';
import { createApp } from '../src/app.js';

export const SECRET = 'test-secret-test-secret-test-secret-123';
export const admin = makePool(process.env.DATABASE_URL, 4);     // superuser: fixtures only

export async function boot() {
  const pool = makePool(process.env.DATABASE_URL, 10);
  const app = createApp({ pool, config: { jwtSecret: SECRET, corsOrigins: ['https://app.example.test'] } });
  const server = await new Promise(res => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => { await new Promise(r => server.close(r)); await pool.end(); await admin.end(); };
  return { base, close };
}

export async function newUser(name) {
  const id = randomUUID();
  await admin.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${name}-${id.slice(0, 6)}@example.test`]);
  return { id, name };
}
export const token = (u, extra = {}) => new SignJWT({ role: 'service_role', email: `${u.name}@example.test`, ...extra })   // hostile role claim on purpose
  .setProtectedHeader({ alg: 'HS256' }).setSubject(u.id).setIssuedAt().setExpirationTime('1h')
  .sign(new TextEncoder().encode(SECRET));

export function client(base) {
  return async (u, method, path, body, { raw = false } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (u) headers.Authorization = `Bearer ${typeof u === 'string' ? u : await token(u)}`;
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* csv or empty */ }
    return raw ? { status: res.status, text, headers: res.headers } : { status: res.status, body: json, text };
  };
}
