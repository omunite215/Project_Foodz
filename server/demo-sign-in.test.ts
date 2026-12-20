import { describe, expect, it } from 'vitest';
import { demoSignInOn } from './demo-sign-in';

const PASSWORD = 'a-demo-password';

describe('"Try the demo" on the sign-in page', () => {
  it('is on only with DEMO_SIGN_IN and a demo password', () => {
    expect(demoSignInOn({ DEMO_SIGN_IN: '1', DEMO_PASSWORD: PASSWORD })).toBe(true);
    expect(demoSignInOn({ DEMO_SIGN_IN: 'true', DEMO_PASSWORD: PASSWORD })).toBe(true);
    expect(demoSignInOn({ DEMO_PASSWORD: PASSWORD })).toBe(false);
    expect(demoSignInOn({ DEMO_SIGN_IN: '0', DEMO_PASSWORD: PASSWORD })).toBe(false);
    expect(demoSignInOn({ DEMO_SIGN_IN: '1' })).toBe(false);
    expect(demoSignInOn({ DEMO_SIGN_IN: '1', DEMO_PASSWORD: 'short' })).toBe(false);
  });

  it('is never on for a production deployment', () => {
    for (const deployment of [
      { FOODZ_DEPLOYMENT: 'production' },
      { VERCEL_ENV: 'production' },
      { ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/x' },
    ]) {
      expect(demoSignInOn({ DEMO_SIGN_IN: '1', DEMO_PASSWORD: PASSWORD, ...deployment })).toBe(
        false,
      );
    }
  });
});
