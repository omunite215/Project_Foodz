import { describe, expect, it } from 'vitest';
import { errorRouteOn, errorRouteRefused } from './e2e-error-route';

describe('the test-only failing page', () => {
  it('is off unless asked for', () => {
    expect(errorRouteOn({})).toBe(false);
    expect(errorRouteOn({ E2E_ERROR_ROUTE: 'true' })).toBe(false);
    expect(errorRouteOn({ E2E_ERROR_ROUTE: '1' })).toBe(true);
  });

  it('never runs on a production deployment, which refuses to start with it', () => {
    for (const env of [
      { E2E_ERROR_ROUTE: '1', FOODZ_DEPLOYMENT: 'production' },
      { E2E_ERROR_ROUTE: '1', VERCEL_ENV: 'production' },
      { E2E_ERROR_ROUTE: '1', ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/x' },
    ]) {
      expect(errorRouteOn(env)).toBe(false);
      expect(errorRouteRefused(env)).toBe(true);
    }
    expect(errorRouteRefused({ FOODZ_DEPLOYMENT: 'production' })).toBe(false);
  });
});
