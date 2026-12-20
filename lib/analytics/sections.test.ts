import { describe, expect, it } from 'vitest';
import { overviewLayoutOf, pointsOf, resolveRange } from './sections';

const TODAY = '2027-01-11';
const FIRST = '2026-10-19';

describe('overviewLayoutOf (contract §5.1)', () => {
  it('gives ADMIN today and all nine sections and files', () => {
    expect(overviewLayoutOf('admin', false)).toEqual({
      today: true,
      sections: [
        'sales',
        'orders',
        'payments',
        'refunds',
        'codes',
        'campaigns',
        'dishes',
        'delivery',
        'couriers',
      ],
      files: ['daily', 'refunds', 'codes', 'campaigns', 'dishes', 'delivery', 'couriers'],
      demo: false,
    });
  });

  it('gives the demo admin the same, marked as the demo', () => {
    expect(overviewLayoutOf('admin', true)).toMatchObject({ today: true, demo: true });
    expect(overviewLayoutOf('admin', true)?.sections).toHaveLength(9);
  });

  it('gives SUPPORT today, orders, refunds, codes and delivery, never money or couriers', () => {
    expect(overviewLayoutOf('support', false)).toEqual({
      today: true,
      sections: ['orders', 'refunds', 'codes', 'delivery'],
      files: ['daily', 'refunds', 'codes', 'delivery'],
      demo: false,
    });
  });

  it('gives CONTENT_EDITOR campaigns and dishes, no today and no files', () => {
    expect(overviewLayoutOf('content_editor', false)).toEqual({
      today: false,
      sections: ['campaigns', 'dishes'],
      files: [],
      demo: false,
    });
  });

  it('gives KITCHEN, customers and partners nothing', () => {
    expect(overviewLayoutOf('kitchen', false)).toBeNull();
    expect(overviewLayoutOf('customer', false)).toBeNull();
    expect(overviewLayoutOf('partner', false)).toBeNull();
  });
});

describe('resolveRange (contract §4.1)', () => {
  it('accepts a week and says it is drawn by day', () => {
    expect(resolveRange({ from: '2027-01-04', to: '2027-01-10' }, FIRST, TODAY)).toEqual({
      ok: true,
      range: {
        from: '2027-01-04',
        to: '2027-01-10',
        days: 7,
        clampedFrom: null,
        by: 'day',
        includesToday: false,
      },
    });
  });

  it('refuses reversed, future and unreadable dates', () => {
    for (const input of [
      { from: '2027-01-10', to: '2027-01-04' },
      { from: '2027-01-12', to: '2027-01-12' },
      { from: '2027-01-04', to: '2027-01-12' },
      { from: '2027-02-30', to: '2027-03-01' },
      { from: 'yesterday', to: '2027-01-10' },
    ]) {
      expect(resolveRange(input, FIRST, TODAY)).toEqual({
        ok: false,
        refusal: { code: 'RANGE_INVALID' },
      });
    }
  });

  it('takes 366 days and refuses 367', () => {
    const ok = resolveRange({ from: '2026-01-11', to: '2027-01-11' }, null, TODAY);
    expect(ok.ok && ok.range).toMatchObject({ days: 366, by: 'week', includesToday: true });
    expect(resolveRange({ from: '2026-01-10', to: '2027-01-11' }, null, TODAY)).toEqual({
      ok: false,
      refusal: { code: 'RANGE_TOO_LONG', maxDays: 366 },
    });
  });

  it('refuses a range ending before the first day, and clamps one starting before it', () => {
    expect(resolveRange({ from: '2026-10-01', to: '2026-10-18' }, FIRST, TODAY)).toEqual({
      ok: false,
      refusal: { code: 'RANGE_BEFORE_FIGURES', firstDay: FIRST },
    });
    const clamped = resolveRange({ from: '2026-10-01', to: '2026-10-25' }, FIRST, TODAY);
    expect(clamped.ok && clamped.range).toMatchObject({
      from: FIRST,
      clampedFrom: '2026-10-01',
      days: 7,
    });
  });

  it('draws by day up to 62 days and by week above', () => {
    const at62 = resolveRange({ from: '2026-11-10', to: '2027-01-10' }, null, TODAY);
    const at63 = resolveRange({ from: '2026-11-09', to: '2027-01-10' }, null, TODAY);
    expect(at62.ok && at62.range.by).toBe('day');
    expect(at63.ok && at63.range.by).toBe('week');
  });
});

describe('pointsOf (A216.6)', () => {
  it('gives one point a day', () => {
    expect(pointsOf({ from: '2027-01-04', to: '2027-01-06', by: 'day' })).toEqual([
      { from: '2027-01-04', to: '2027-01-04', days: 1 },
      { from: '2027-01-05', to: '2027-01-05', days: 1 },
      { from: '2027-01-06', to: '2027-01-06', days: 1 },
    ]);
  });

  it('gives Monday-to-Sunday weeks with part weeks at either end', () => {
    expect(pointsOf({ from: '2026-12-30', to: '2027-01-13', by: 'week' })).toEqual([
      { from: '2026-12-30', to: '2027-01-03', days: 5 },
      { from: '2027-01-04', to: '2027-01-10', days: 7 },
      { from: '2027-01-11', to: '2027-01-13', days: 3 },
    ]);
  });
});
