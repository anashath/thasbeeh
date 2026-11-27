import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
export const notFound = (what = 'resource') => new HttpError(404, `${what} not found`, 'not_found');
export const badRequest = (msg) => new HttpError(400, msg, 'bad_request');

// Postgres SQLSTATE -> HTTP. The database already says *why* (our RAISEs carry readable text).
export function mapError(e) {
  if (e instanceof HttpError) return { status: e.status, body: { error: e.message, code: e.code } };
  if (e instanceof ZodError) {
    return { status: 400, body: { error: 'validation failed', code: 'validation',
      issues: e.issues.map(i => ({ path: i.path.join('.'), message: i.message })) } };
  }
  const s = e?.code;
  const msg = e?.message;
  if (s === '42501') return { status: 403, body: { error: msg, code: 'forbidden' } };
  if (s === 'P0002') return { status: 404, body: { error: msg, code: 'not_found' } };
  if (s === '23505') return { status: 409, body: { error: msg, code: 'conflict' } };
  if (s === '23503') return { status: 409, body: { error: msg, code: 'reference' } };
  if (s === '23P01') return { status: 422, body: { error: msg, code: 'overlap' } };
  if (s === '23514' || s === '23000' || s === 'P0001') return { status: 422, body: { error: msg, code: 'rule_violation' } };
  if (s === '23502' || (s && s.startsWith('22'))) return { status: 400, body: { error: msg, code: 'bad_value' } };
  if (s === '40001' || s === '40P01') return { status: 503, body: { error: 'please retry', code: 'retry' } };
  return null;
}
