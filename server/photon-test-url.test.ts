import { describe, expect, it } from 'vitest';
import { photonTestUrl, photonTestUrlProblem, photonTestUrlWarning } from './photon-test-url';

const stub = 'http://127.0.0.1:3480/api/';

describe('PHOTON_TEST_URL', () => {
  it('is off unless set', () => {
    expect(photonTestUrl({})).toBeNull();
    expect(photonTestUrl({ PHOTON_TEST_URL: '  ' })).toBeNull();
    expect(photonTestUrlProblem({})).toBeNull();
    expect(photonTestUrlWarning({})).toBeNull();
  });

  it('takes a plain http URL on this machine, and says so at boot', () => {
    for (const url of [stub, 'http://localhost:3480/api/', 'http://[::1]:3480/api/']) {
      expect(photonTestUrlProblem({ PHOTON_TEST_URL: url })).toBeNull();
      expect(photonTestUrl({ PHOTON_TEST_URL: url })).toBe(url);
    }
    expect(photonTestUrlWarning({ PHOTON_TEST_URL: stub })).toMatch(/for tests only/);
  });

  it('refuses any other host or scheme, so it can never point searches elsewhere', () => {
    for (const url of [
      'https://127.0.0.1:3480/api/',
      'http://photon.example/api/',
      'http://127.0.0.1.evil.example/api/',
      'http://10.0.0.5/api/',
      'file:///etc/passwd',
      'not a url',
    ]) {
      expect(photonTestUrlProblem({ PHOTON_TEST_URL: url })).toMatch(/on this machine/);
      expect(photonTestUrl({ PHOTON_TEST_URL: url })).toBeNull();
    }
  });

  it('is refused on every production deployment, even with a local URL', () => {
    for (const production of [
      { VERCEL_ENV: 'production' },
      { FOODZ_DEPLOYMENT: 'production' },
      { ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/task' },
    ]) {
      const env = { ...production, PHOTON_TEST_URL: stub };
      expect(photonTestUrlProblem(env)).toMatch(/refused on production/);
      expect(photonTestUrl(env)).toBeNull();
      expect(photonTestUrlWarning(env)).toBeNull();
    }
  });
});
