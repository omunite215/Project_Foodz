import { describe, expect, it } from 'vitest';
import { demoSignInOn } from './demo-sign-in';

const PASSWORD = 'a-demo-password';
const LOCAL = { BETTER_AUTH_URL: 'http://localhost:3456' };

describe('"Try the demo" on the sign-in page', () => {
  it('is on only with DEMO_SIGN_IN and a demo password', () => {
    expect(demoSignInOn({ ...LOCAL, DEMO_SIGN_IN: '1', DEMO_PASSWORD: PASSWORD })).toBe(true);
    expect(demoSignInOn({ ...LOCAL, DEMO_SIGN_IN: 'true', DEMO_PASSWORD: PASSWORD })).toBe(true);
    expect(demoSignInOn({ ...LOCAL, DEMO_PASSWORD: PASSWORD })).toBe(false);
    expect(demoSignInOn({ ...LOCAL, DEMO_SIGN_IN: '0', DEMO_PASSWORD: PASSWORD })).toBe(false);
    expect(demoSignInOn({ ...LOCAL, DEMO_SIGN_IN: '1' })).toBe(false);
    expect(demoSignInOn({ ...LOCAL, DEMO_SIGN_IN: '1', DEMO_PASSWORD: 'short' })).toBe(false);
  });

  it('is on only for a site on this machine', () => {
    for (const url of ['http://127.0.0.1:3456', 'http://[::1]:3456', 'http://localhost:4000']) {
      expect(
        demoSignInOn({ BETTER_AUTH_URL: url, DEMO_SIGN_IN: '1', DEMO_PASSWORD: PASSWORD }),
      ).toBe(true);
    }
    for (const url of [
      undefined,
      'not a url',
      'https://foodz.example',
      'https://demo.netlify.app',
      'http://localhost.evil.example',
      'http://192.168.1.20:3456',
    ]) {
      expect(
        demoSignInOn({ BETTER_AUTH_URL: url, DEMO_SIGN_IN: '1', DEMO_PASSWORD: PASSWORD }),
      ).toBe(false);
    }
  });

  it('is never on for a production deployment', () => {
    for (const deployment of [
      { FOODZ_DEPLOYMENT: 'production' },
      { VERCEL_ENV: 'production' },
      { ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/x' },
    ]) {
      expect(
        demoSignInOn({ ...LOCAL, DEMO_SIGN_IN: '1', DEMO_PASSWORD: PASSWORD, ...deployment }),
      ).toBe(false);
    }
  });
});
