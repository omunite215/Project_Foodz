import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { redis } from '@/server/redis';
import { seedDatabase } from '../../prisma/seeding';
import { nextHeaders, newBrowser, requestHeaders, switchBrowser } from './support/browser';

/*
 * F19 D5: "Try the demo" signs in as each side's demo account with the server's own password,
 * lands on that side's home, and is refused when the switch is off or on a production deployment.
 */

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);

const { auth } = await import('@/server/auth');
const { demoSignInAction } = await import('@/server/modules/auth/actions');

const DEMO_PASSWORD = 'demo-password-for-the-buttons';
let migrator: PrismaClient;

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await seedDatabase(migrator, {
    authSecret: process.env.BETTER_AUTH_SECRET ?? '',
    adminEmail: 'owner@foodz.example',
    adminPassword: 'correct horse battery staple',
    demoPassword: DEMO_PASSWORD,
  });
}, 120_000);

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await migrator.$disconnect();
  await redis.quit();
});

const switchOn = () => {
  vi.stubEnv('DEMO_SIGN_IN', '1');
  vi.stubEnv('DEMO_PASSWORD', DEMO_PASSWORD);
};

describe('Try the demo', () => {
  it.each([
    ['customer', 'demo.customer@foodz.example', '/'],
    ['partner', 'demo.partner@foodz.example', '/partner'],
    ['admin', 'demo.admin@foodz.example', '/admin'],
  ] as const)(
    'signs in as the %s demo account and lands on its home',
    async (side, email, home) => {
      switchOn();
      const browser = switchBrowser(newBrowser());
      const result = await demoSignInAction({ side });
      expect(result?.serverError).toBeUndefined();
      expect(result?.data).toEqual({ status: 'signed-in', redirectTo: home });
      const session = await auth.api.getSession({ headers: requestHeaders(browser) });
      expect(session?.user.email).toBe(email);
      expect(session?.user.isDemo).toBe(true);
    },
  );

  it('is refused when the switch is off, and signs nobody in', async () => {
    vi.stubEnv('DEMO_PASSWORD', DEMO_PASSWORD);
    const browser = switchBrowser(newBrowser());
    const result = await demoSignInAction({ side: 'admin' });
    expect(result?.serverError?.code).toBe('FORBIDDEN');
    expect(await auth.api.getSession({ headers: requestHeaders(browser) })).toBeNull();
  });

  it('is refused on a production deployment even with the switch on', async () => {
    switchOn();
    vi.stubEnv('FOODZ_DEPLOYMENT', 'production');
    switchBrowser(newBrowser());
    const result = await demoSignInAction({ side: 'customer' });
    expect(result?.serverError?.code).toBe('FORBIDDEN');
  });

  it('is refused on a site that is not on this machine, even with the switch on', async () => {
    switchOn();
    vi.stubEnv('BETTER_AUTH_URL', 'https://foodz.example');
    const browser = switchBrowser(newBrowser());
    const result = await demoSignInAction({ side: 'admin' });
    expect(result?.serverError?.code).toBe('FORBIDDEN');
    vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3456');
    expect(await auth.api.getSession({ headers: requestHeaders(browser) })).toBeNull();
  });

  it('takes only the three sides, never an email or a password', async () => {
    switchOn();
    switchBrowser(newBrowser());
    const tampered = await demoSignInAction(
      // A script can send anything; the schema refuses what isn't a side.
      JSON.parse('{"side":"admin","email":"owner@foodz.example"}'),
    );
    expect(tampered?.validationErrors).toBeDefined();
    const unknown = await demoSignInAction(JSON.parse('{"side":"kitchen"}'));
    expect(unknown?.validationErrors).toBeDefined();
  });

  it('says the demo is not ready when the accounts have another password', async () => {
    vi.stubEnv('DEMO_SIGN_IN', '1');
    vi.stubEnv('DEMO_PASSWORD', 'not-the-seeded-password');
    switchBrowser(newBrowser());
    const result = await demoSignInAction({ side: 'customer' });
    expect(result?.serverError).toMatchObject({ code: 'UNAVAILABLE' });
  });
});
