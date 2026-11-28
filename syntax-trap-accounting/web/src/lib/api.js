export const API_URL = (import.meta.env?.VITE_API_URL ?? '/api').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Request failed (${status})`);
    this.status = status; this.code = body?.code; this.issues = body?.issues; this.details = body?.details;
  }
}

let tokenProvider = async () => null;
export const setTokenProvider = (fn) => { tokenProvider = fn; };

const qs = (q) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q ?? {})) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString(); return s ? `?${s}` : '';
};

async function send(path, { method = 'GET', body, query } = {}) {
  const token = await tokenProvider();
  const res = await fetch(`${API_URL}/v1${path}${qs(query)}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res;
}

export async function api(path, opts) {
  const res = await send(path, opts);
  if (res.status === 204) return null;
  let body = null;
  try { body = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, body);
  return body;
}

/** Authenticated file download (CSV exports). */
export async function download(path, query, filename) {
  const res = await send(path, { query: { ...query, format: 'csv' } });
  if (!res.ok) { let b = null; try { b = await res.json(); } catch { /* */ } throw new ApiError(res.status, b); }
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}

export const T = (tid) => `/tenants/${tid}`;
