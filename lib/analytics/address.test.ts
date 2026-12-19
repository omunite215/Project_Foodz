import { describe, expect, it } from 'vitest';
import { overviewHref, overviewQueryOf } from './address';

const today = '2026-12-19';

describe('the overview address (F16 A217.4)', () => {
  it('opens on the last 7 days, compared, with no dates', () => {
    expect(overviewQueryOf({}, today)).toEqual({
      query: { from: '2026-12-12', to: '2026-12-18', compare: 'previous' },
      refusal: null,
    });
  });

  it('keeps dates and compare from the address', () => {
    const read = overviewQueryOf({ from: '2026-12-01', to: '2026-12-10', compare: 'none' }, today);
    expect(read).toEqual({
      query: { from: '2026-12-01', to: '2026-12-10', compare: 'none' },
      refusal: null,
    });
    expect(overviewHref(read.query)).toBe(
      '/admin/overview?from=2026-12-01&to=2026-12-10&compare=none',
    );
  });

  it('says what is wrong with refused dates', () => {
    expect(overviewQueryOf({ from: '2026-12-10', to: '2026-12-01' }, today).refusal).toEqual({
      code: 'RANGE_INVALID',
    });
    expect(overviewQueryOf({ from: '2025-01-01', to: '2026-12-18' }, today).refusal).toEqual({
      code: 'RANGE_TOO_LONG',
      maxDays: 366,
    });
    expect(overviewQueryOf({ from: '2026-12-20', to: '2026-12-21' }, today).refusal?.code).toBe(
      'RANGE_INVALID',
    );
  });
});
