import { describe, expect, it } from 'vitest';
import { AUDIT_DATA_MAX_BYTES, fitAuditData } from './fit';

describe('fitAuditData (F18 security review L5)', () => {
  it('keeps an object within 8 KB as it is', () => {
    const data = { orderId: 'S-1042', amountCents: 1299, nested: { reason: 'late' } };
    expect(fitAuditData(data)).toMatchObject({ data, truncated: false });
  });

  it('passes no data through untouched', () => {
    expect(fitAuditData(undefined)).toEqual({ data: undefined, truncated: false, bytes: 0 });
  });

  it('wraps a value that is not an object, so the row still reads as an object', () => {
    expect(fitAuditData('late').data).toEqual({ value: 'late' });
    expect(fitAuditData([1, 2]).data).toEqual({ value: [1, 2] });
  });

  it('keeps only the key names of an object over 8 KB', () => {
    const fitted = fitAuditData({ note: 'x'.repeat(10_000), orderId: 'S-1042' });
    expect(fitted).toMatchObject({
      data: { truncated: true, keys: ['note', 'orderId'] },
      truncated: true,
    });
    expect(fitted.bytes).toBeGreaterThan(AUDIT_DATA_MAX_BYTES);
  });

  it('caps the kept keys at 50, each at 64 characters', () => {
    const wide = Object.fromEntries(
      Array.from({ length: 400 }, (_, index) => [`${'k'.repeat(100)}${index}`, 'v'.repeat(40)]),
    );
    const fitted = fitAuditData(wide);
    expect(fitted.truncated).toBe(true);
    const kept = fitted.data as { keys: string[] };
    expect(kept.keys).toHaveLength(50);
    expect(kept.keys.every((key) => key.length === 64)).toBe(true);
    expect(JSON.stringify(fitted.data).length).toBeLessThan(AUDIT_DATA_MAX_BYTES);
  });

  it('measures at least what Postgres measures (a space after each colon and comma)', () => {
    // Compact JSON just under the line, which Postgres' text would put over it.
    const entries = Array.from({ length: 900 }, (_, index) => [`k${index}`, 1]);
    const data = Object.fromEntries(entries);
    expect(JSON.stringify(data).length).toBeLessThan(AUDIT_DATA_MAX_BYTES);
    const postgresText = `{${entries.map(([key, value]) => `"${key}": ${value}`).join(', ')}}`;
    expect(postgresText.length).toBeGreaterThan(AUDIT_DATA_MAX_BYTES);
    expect(fitAuditData(data).truncated).toBe(true);
  });
});
