import { describe, it, expect } from 'vitest';
import { lineCalc, fmt, fmtCents, centsToStr, parseDec, cmp } from '../src/lib/money.js';

const s = (r) => [r.net, r.tax, r.gross].map(centsToStr).join('/');

describe('lineCalc mirrors post_document arithmetic', () => {
  it('MVR 108.00 incl. 8% -> tax 8.00, net 100.00 (acceptance test 12)', () => expect(s(lineCalc({ qty: '1', price: '108.00', rate: '8', incl: true }))).toBe('100.00/8.00/108.00'));
  it('MVR 117.00 incl. 17% -> tax 17.00, net 100.00', () => expect(s(lineCalc({ qty: '1', price: '117', rate: '17', incl: true }))).toBe('100.00/17.00/117.00'));
  it('exclusive: 1000 + 17%', () => expect(s(lineCalc({ qty: '1', price: '1000', rate: '17' }))).toBe('1000.00/170.00/1170.00'));
  it('333.33 + 8% -> tax 26.67 (round half up per line)', () => expect(s(lineCalc({ qty: '1', price: '333.33', rate: '8' }))).toBe('333.33/26.67/360.00'));
  it('qty x price with 4dp', () => expect(s(lineCalc({ qty: '2.5', price: '10.1234', rate: '0' }))).toBe('25.31/0.00/25.31'));
  it('rounds half away from zero, also for negatives (discount lines)', () => {
    expect(s(lineCalc({ qty: '1', price: '0.125', rate: '0' }))).toBe('0.13/0.00/0.13');
    expect(s(lineCalc({ qty: '1', price: '-0.125', rate: '0' }))).toBe('-0.13/0.00/-0.13');
  });
  it('is exact on values that break floats', () => expect(s(lineCalc({ qty: '3', price: '0.1', rate: '0' }))).toBe('0.30/0.00/0.30'));
  it('rejects garbage', () => { expect(lineCalc({ qty: 'x', price: '1' })).toBeNull(); expect(lineCalc({ qty: '1', price: '' })).toBeNull(); });
  it('fractional rate (3dp)', () => expect(s(lineCalc({ qty: '1', price: '100', rate: '6.5' }))).toBe('100.00/6.50/106.50'));
});

describe('formatting', () => {
  it('groups thousands, keeps 2dp', () => { expect(fmt('1234567.8')).toBe('1,234,567.80'); expect(fmt('-1234.5')).toBe('-1,234.50'); expect(fmt('0')).toBe('0.00'); });
  it('empty stays empty', () => { expect(fmt(null)).toBe(''); expect(fmt('')).toBe(''); });
  it('handles big values exactly', () => expect(fmt('9007199254740993.01')).toBe('9,007,199,254,740,993.01'));
  it('fmtCents / parseDec round trip', () => expect(fmtCents(parseDec('12345.67', 2))).toBe('12,345.67'));
  it('cmp compares decimals', () => { expect(cmp('10.00', '9.99')).toBe(1); expect(cmp('0.10', '0.1')).toBe(0); });
});
