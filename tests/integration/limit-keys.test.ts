import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { redis } from '@/server/redis';
import { seedDatabase } from '../../prisma/seeding';
import { type Browser, asBrowser, nextHeaders, newBrowser, switchBrowser } from './support/browser';
import { storeToday } from './support/earnings';
import { staffMember } from './support/staff';

/*
 * F19 2.1: a shared demo account's limits count per visitor network (F12.5 L3), a page's own read counts
 * against its list's limit (F12.5 L1), and one caller runs at most three overview reads at once
 * (F17 L4).
 */

const mocks = vi.hoisted(() => ({
  /** While set, every overview section waits for it. */
  gate: null as Promise<void> | null,
  running: 0,
  most: 0,
}));

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: async () => ({ ids: ['evt'] }) },
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));
vi.mock('@/server/modules/analytics/service', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/modules/analytics/service')>();
  return {
    ...real,
    overviewSection: async (...args: Parameters<typeof real.overviewSection>) => {
      if (!mocks.gate) return real.overviewSection(...args);
      mocks.running += 1;
      mocks.most = Math.max(mocks.most, mocks.running);
      await mocks.gate;
      mocks.running -= 1;
      return { held: true };
    },
  };
});

const { demoSignInAction } = await import('@/server/modules/auth/actions');
const { overviewSalesAction, overviewTodayAction } =
  await import('@/server/modules/analytics/actions');
const { limitKeyOf, limitedRead } = await import('@/server/limit-key');
const { takeAttempt, POLICIES } = await import('@/server/security/rate-limit');

const DEMO_PASSWORD = 'demo-password-for-the-limits';
const nothing = () => {};
let migrator: PrismaClient;
let demoAdminId: string;
/** The store's date, not the UTC one: from 7 pm in Boston the UTC date is already tomorrow. */
let today: string;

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
  ({ id: demoAdminId } = await migrator.user.findUniqueOrThrow({
    where: { email: 'demo.admin@foodz.example' },
    select: { id: true },
  }));
  today = await storeToday(migrator);
}, 120_000);

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await migrator.$disconnect();
  await redis.quit();
});

const demoCaller = () => ({ userId: demoAdminId, isDemo: true });

/** A new browser signed in to the shared demo admin, from `ip`. */
async function demoVisitor(ip?: string): Promise<Browser> {
  vi.stubEnv('DEMO_SIGN_IN', '1');
  vi.stubEnv('DEMO_PASSWORD', DEMO_PASSWORD);
  const browser = switchBrowser({ ...newBrowser(), ...(ip ? { ip } : {}) });
  const result = await demoSignInAction({ side: 'admin' });
  expect(result?.data?.status).toBe('signed-in');
  return browser;
}

const keyAs = (browser: Browser) => asBrowser(browser, () => limitKeyOf(demoCaller()));

/** Uses up `policy` for `key`, as many calls in a row would. */
async function useUp(policy: keyof typeof POLICIES, key: string) {
  for (let i = 0; i < POLICIES[policy].points; i++) await takeAttempt(policy, key);
}

describe('limit keys (F12.5 L3)', () => {
  it('counts an ordinary account per account', async () => {
    const admin = await staffMember(migrator, 'admin');
    expect(await asBrowser(admin.browser, () => limitKeyOf(admin.actor))).toBe(
      `user:${admin.userId}`,
    );
  });

  it('counts the shared demo admin per visitor network', async () => {
    const first = await demoVisitor('2001:db8:5:6::10');
    const key = await keyAs(first);
    expect(key).toBe(`demo:${demoAdminId}:2001:db8:5:6::/64`);
    // The same visitor moving within the /64 keeps the count.
    expect(await keyAs({ ...first, ip: '2001:db8:5:6::99' })).toBe(key);
    // Another network counts on its own.
    expect(await keyAs({ ...first, ip: '2001:db8:5:7::10' })).not.toBe(key);
  });

  it('signing in to the demo again from the same network brings no fresh limits', async () => {
    const ip = `2001:db8:${Math.floor(Math.random() * 0xffff).toString(16)}:9::1`;
    const spent = await demoVisitor(ip);
    await useUp('analytics.read', await keyAs(spent));
    const again = await demoVisitor(ip);
    expect(await keyAs(again)).toBe(await keyAs(spent));
    const refused = await asBrowser(again, () => overviewTodayAction({}));
    expect(refused?.serverError?.code).toBe('RATE_LIMITED');
  });

  it('one demo visitor using up the reads leaves the others theirs', async () => {
    const spent = await demoVisitor();
    const other = await demoVisitor();
    await useUp('analytics.read', await keyAs(spent));
    const refused = await asBrowser(spent, () => overviewTodayAction({}));
    expect(refused?.serverError?.code).toBe('RATE_LIMITED');
    const answered = await asBrowser(other, () => overviewTodayAction({}));
    expect(answered?.serverError).toBeUndefined();
    expect(answered?.data).toBeDefined();
  });
});

describe('network keys', () => {
  it('counts every address in an IPv6 /64 together', async () => {
    const block = `2001:db8:${Math.floor(Math.random() * 0xffff).toString(16)}:1`;
    await useUp('delivery.otp', `ip:${block}::1`);
    await expect(takeAttempt('delivery.otp', `ip:${block}:abcd::2`)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    await expect(
      takeAttempt('delivery.otp', `ip:${block.slice(0, -1)}2::1`),
    ).resolves.toBeDefined();
  });
});

describe('page reads (F12.5 L1)', () => {
  it("a page's own read spends the list's limit, and is refused past it", async () => {
    const spent = await demoVisitor();
    const other = await demoVisitor();
    const caller = demoCaller();
    await useUp('menu.read', await keyAs(spent));
    const read = vi.fn<() => Promise<string>>(async () => 'rows');
    await expect(
      asBrowser(spent, () => limitedRead('menu.read', caller, read)),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(read).not.toHaveBeenCalled();
    expect(await asBrowser(other, () => limitedRead('menu.read', caller, read))).toBe('rows');
  });
});

describe('overview reads at once (F17 L4)', () => {
  it('runs at most three of one caller at a time and refuses the rest', async () => {
    const admin = await staffMember(migrator, 'admin');
    const other = await staffMember(migrator, 'admin');
    let open = nothing;
    mocks.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    mocks.most = 0;
    try {
      let answered = 0;
      const calls = Array.from({ length: 10 }, () =>
        asBrowser(admin.browser, () =>
          overviewSalesAction({ from: today, to: today, compare: 'none' }),
        ).finally(() => {
          answered += 1;
        }),
      );
      await vi.waitFor(
        () => {
          expect(mocks.running).toBe(3);
          expect(answered).toBe(7);
        },
        { timeout: 10_000 },
      );
      // Another account is not held up by the first one's reads (started once the first one's
      // calls have read their cookies, as the browser stand-in is shared).
      const elsewhere = asBrowser(other.browser, () =>
        overviewSalesAction({ from: today, to: today, compare: 'none' }),
      );
      await vi.waitFor(() => expect(mocks.running).toBe(4), { timeout: 10_000 });
      open();
      const results = [...(await Promise.all(calls)), await elsewhere];
      const refused = results.filter((result) => result?.serverError?.code === 'RATE_LIMITED');
      const ran = results.filter((result) => result?.data);
      expect(refused).toHaveLength(7);
      expect(ran).toHaveLength(4);
      expect(mocks.most).toBe(4);
    } finally {
      open();
      mocks.gate = null;
    }
    // The slots are given back once the reads end.
    const after = await asBrowser(admin.browser, () =>
      overviewSalesAction({ from: today, to: today, compare: 'none' }),
    );
    expect(after?.serverError).toBeUndefined();
  }, 60_000);
});
