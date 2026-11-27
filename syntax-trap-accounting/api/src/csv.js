// Small RFC-4180 CSV parser + bank-statement row mapper (mapping is stored per bank account).
import { z } from 'zod';

export function parseCsv(text, delimiter = ',') {
  const out = []; let row = []; let cur = ''; let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delimiter) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some(v => v.trim() !== '')) out.push(row);
      row = [];
    } else cur += ch;
  }
  row.push(cur);
  if (row.some(v => v.trim() !== '')) out.push(row);
  return out;
}

export const mappingSchema = z.object({
  date: z.string(),
  date_format: z.enum(['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD-MM-YYYY', 'DD-MMM-YYYY']).default('DD/MM/YYYY'),
  description: z.union([z.string(), z.array(z.string()).min(1)]),
  amount: z.string().optional(),                 // single signed column (+ in / - out)
  debit: z.string().optional(),                  // money out column
  credit: z.string().optional(),                 // money in column
  balance: z.string().optional(),
  delimiter: z.string().length(1).default(','),
  skip_rows: z.number().int().min(0).default(0), // junk lines above the header
}).refine(m => m.amount || (m.debit && m.credit), { message: 'give amount, or both debit and credit columns' });

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
export function parseDate(v, fmt) {
  const s = String(v ?? '').trim();
  let y, m, d, g;
  if (fmt === 'YYYY-MM-DD' && (g = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) [y, m, d] = [g[1], g[2], g[3]];
  else if (fmt === 'DD/MM/YYYY' && (g = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s))) [d, m, y] = [g[1], g[2], g[3]];
  else if (fmt === 'MM/DD/YYYY' && (g = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s))) [m, d, y] = [g[1], g[2], g[3]];
  else if (fmt === 'DD-MM-YYYY' && (g = /^(\d{1,2})-(\d{1,2})-(\d{4})/.exec(s))) [d, m, y] = [g[1], g[2], g[3]];
  else if (fmt === 'DD-MMM-YYYY' && (g = /^(\d{1,2})-([A-Za-z]{3})[a-z]*-(\d{4})/.exec(s))) [d, m, y] = [g[1], MON[g[2].toLowerCase()], g[3]];
  if (!y || !m || !d) throw new Error(`unreadable date "${s}" (expected ${fmt})`);
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const dt = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== iso) throw new Error(`invalid date "${s}"`);
  return iso;
}

// "1,234.50" -> "1234.50"; "(50.00)" -> "-50.00"; "50.00 CR" ignored; blank -> null. Decimal string, never a float.
export function parseAmount(v) {
  let s = String(v ?? '').trim();
  if (s === '') return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[A-Za-z$\s]/g, '').replace(/,/g, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`unreadable amount "${v}"`);
  const out = s.replace(/^0+(?=\d)/, '');
  return (neg && Number(out) !== 0 ? '-' : '') + out;
}
const negate = (a) => (a === null ? null : a.startsWith('-') ? a.slice(1) : (Number(a) === 0 ? a : '-' + a));

export function mapStatement(text, mapping) {
  const grid = parseCsv(text, mapping.delimiter).slice(mapping.skip_rows);
  if (grid.length < 2) throw new Error('no data rows found');
  const head = grid[0].map(h => h.trim());
  const col = (name) => {
    const i = head.findIndex(h => h.toLowerCase() === name.toLowerCase());
    if (i < 0) throw new Error(`column "${name}" not found in header [${head.join(', ')}]`);
    return i;
  };
  const iDate = col(mapping.date);
  const iDesc = [].concat(mapping.description).map(col);
  const iAmt = mapping.amount ? col(mapping.amount) : null;
  const iDr = mapping.debit ? col(mapping.debit) : null, iCr = mapping.credit ? col(mapping.credit) : null;
  const iBal = mapping.balance ? col(mapping.balance) : null;
  const ok = [], errors = [];
  grid.slice(1).forEach((r, k) => {
    try {
      let amount;
      if (iAmt !== null) amount = parseAmount(r[iAmt]);
      else { const dr = parseAmount(r[iDr]), cr = parseAmount(r[iCr]); amount = cr && Number(cr) !== 0 ? cr : negate(dr); }
      if (amount === null) throw new Error('no amount');
      ok.push({ date: parseDate(r[iDate], mapping.date_format),
                description: iDesc.map(i => (r[i] ?? '').trim()).filter(Boolean).join(' ').slice(0, 500),
                amount, running_balance: iBal === null ? null : parseAmount(r[iBal]) });
    } catch (e) { errors.push({ row: k + 2 + mapping.skip_rows, message: e.message }); }
  });
  return { rows: ok, errors };
}
