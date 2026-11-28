// Decimal money without floats. Mirrors the database arithmetic (round half away from zero, per line),
// so the editor's preview matches what post_document will compute. The server remains the authority.
const TEN = 10n;
const pow10 = (n) => TEN ** BigInt(n);

export function parseDec(str, scale) {
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(String(str ?? '').trim());
  if (!m || (!m[2] && !m[3])) return null;
  const frac = (m[3] ?? '').padEnd(scale, '0').slice(0, scale);
  const v = BigInt((m[2] || '0') + frac);
  return m[1] ? -v : v;
}
function divRound(n, d) {                       // half away from zero, like Postgres numeric round()
  const neg = (n < 0n) !== (d < 0n);
  const a = n < 0n ? -n : n, b = d < 0n ? -d : d;
  const q = (a * 2n + b) / (b * 2n);
  return neg ? -q : q;
}

/** qty/price as decimal strings, rate as percent string. Returns BigInt cents. */
export function lineCalc({ qty, price, rate = '0', incl = false }) {
  const q = parseDec(qty, 4), p = parseDec(price, 4), r = parseDec(rate, 3);
  if (q === null || p === null || r === null) return null;
  const base = divRound(q * p, pow10(6));       // scale 8 -> 2
  if (incl) {
    const tax = divRound(base * r, 100000n + r);
    return { net: base - tax, tax, gross: base };
  }
  const tax = divRound(base * r, 100000n);
  return { net: base, tax, gross: base + tax };
}

export function centsToStr(c) {
  const neg = c < 0n; const a = neg ? -c : c;
  const s = a.toString().padStart(3, '0');
  return `${neg ? '-' : ''}${s.slice(0, -2)}.${s.slice(-2)}`;
}
const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export function fmtCents(c) {
  const [i, f] = centsToStr(c).split('.');
  return `${i.startsWith('-') ? '-' : ''}${group(i.replace('-', ''))}.${f}`;
}
/** "1234.5" -> "1,234.50"; null/'' -> '' */
export function fmt(v) {
  if (v === null || v === undefined || v === '') return '';
  const c = parseDec(v, 2);
  return c === null ? String(v) : fmtCents(c);
}
export const sumCents = (xs) => xs.reduce((s, x) => s + x, 0n);
export const isZero = (v) => parseDec(v, 2) === 0n;
export const cmp = (a, b) => { const x = parseDec(a, 2) ?? 0n, y = parseDec(b, 2) ?? 0n; return x < y ? -1 : x > y ? 1 : 0; };
