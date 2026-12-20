import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from './cursor';
import { CATEGORY_ROWS, lockedWords, rowsFor, SWITCHABLE } from './categories';

const migration = () => {
  const dir = join(process.cwd(), 'prisma', 'migrations');
  const name = readdirSync(dir).find((entry) => entry.endsWith('_f17_notifications'));
  return readFileSync(join(dir, name ?? '', 'migration.sql'), 'utf8');
};

describe('settings rows (F17 §1.2)', () => {
  it("match the migration's CHECK list of switchable rows", () => {
    const sql = migration();
    const start = sql.indexOf('notification_settings_row_check');
    const check = sql.slice(start, sql.indexOf(');', start));
    const rows = [...(check ?? '').matchAll(/\('([a-z-]+)', '([a-z-]+)', '([a-z]+)'\)/g)].map(
      ([, audience, category, channel]) => ({ audience, category, channel }),
    );
    expect(rows.toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual(
      [...SWITCHABLE].toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
  });

  it('keeps offers by email off and everything else on until someone changes them', () => {
    const offers = CATEGORY_ROWS.customer.find((row) => row.category === 'offers');
    expect(offers?.defaults?.email).toBe(false);
    const statement = CATEGORY_ROWS.partner.find((row) => row.category === 'weekly-statement');
    expect(statement?.defaults?.email).toBe(true);
  });

  it('reads locked cells as words', () => {
    const orders = CATEGORY_ROWS.customer.find((row) => row.category === 'orders');
    const account = CATEGORY_ROWS.customer.find((row) => row.category === 'account');
    expect(orders && lockedWords(orders, 'app')).toBe('Always');
    expect(orders && lockedWords(orders, 'email')).toBe('Receipts and cancellations');
    expect(account && lockedWords(account, 'app')).toBe('Not sent');
  });

  it('shows staff rows by role', () => {
    expect(rowsFor('staff', 'support').map((row) => row.category)).toEqual(['cases', 'attention']);
    expect(rowsFor('staff', 'content_editor').map((row) => row.category)).toEqual(['attention']);
  });
});

describe('the paging cursor', () => {
  const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

  it('round-trips a time and an id', () => {
    const at = new Date('2026-12-19T18:30:00.123Z');
    expect(decodeCursor(encodeCursor({ at, id }))).toEqual({ at, id });
  });

  it('reads anything malformed as no cursor', () => {
    for (const bad of [
      '',
      'abc',
      `.${id}`,
      `zz.${id}x`,
      `-1.${id}`,
      `1.${id}'; DROP`,
      'x'.repeat(80),
    ]) {
      expect(decodeCursor(bad), `cursor ${bad}`).toBeNull();
    }
  });
});
