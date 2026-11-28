import { describe, it, expect, vi, beforeEach } from 'vitest';
import { api, ApiError, setTokenProvider } from '../src/lib/api.js';

const res = (status, body) => ({ ok: status < 400, status, json: async () => body, blob: async () => new Blob(['x']) });
beforeEach(() => { vi.restoreAllMocks(); setTokenProvider(async () => 'tok'); });

describe('api client', () => {
  it('sends the bearer token, JSON body and query string', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(res(200, { ok: 1 }));
    await api('/x', { method: 'POST', body: { a: 1 }, query: { q: 'a b', skip: undefined, e: '' } });
    const [url, init] = f.mock.calls[0];
    expect(url).toMatch(/\/v1\/x\?q=a\+b$/);
    expect(init.headers.Authorization).toBe('Bearer tok'); expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.body).toBe('{"a":1}');
  });
  it('turns server errors into ApiError carrying the database message', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(res(422, { error: 'cannot post into locked period', code: 'rule_violation' }));
    await expect(api('/y')).rejects.toMatchObject({ status: 422, message: 'cannot post into locked period', code: 'rule_violation' });
    await expect(api('/y')).rejects.toBeInstanceOf(ApiError);
  });
  it('204 returns null', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(res(204));
    expect(await api('/z', { method: 'DELETE' })).toBeNull();
  });
});
