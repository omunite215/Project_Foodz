import { describe, expect, it } from 'vitest';
import { PROMOTIONS_DEFAULTS, promotionsTimings } from './timings';

describe('promotionsTimings', () => {
  it('uses the story’s values without the test flag', () => {
    expect(promotionsTimings({ PROMO_UNDO_SECONDS: '2' })).toEqual(PROMOTIONS_DEFAULTS);
  });

  it('shortens under the test flag, never lengthens', () => {
    expect(
      promotionsTimings({
        FOODZ_TEST_TIMING: '1',
        PROMO_UNDO_SECONDS: '3',
        CAMPAIGN_SWEEP_SECONDS: '5',
        CATALOG_CACHE_MAX_SECONDS: '600',
        PROMO_RETRY_MINUTES: '2',
      }),
    ).toEqual({ sweepSeconds: 5, cacheMaxSeconds: 60, undoSeconds: 3, retryMinutes: 2 });
  });

  it('refuses the knobs on a production deployment', () => {
    expect(
      promotionsTimings({
        FOODZ_TEST_TIMING: '1',
        FOODZ_DEPLOYMENT: 'production',
        PROMO_UNDO_SECONDS: '3',
      }),
    ).toEqual(PROMOTIONS_DEFAULTS);
  });
});
