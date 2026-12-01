import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { redis } from '@/server/redis';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders, switchBrowser } from './support/browser';
import { PASSWORD } from './support/checkout';
import { staffMember } from './support/staff';

/*
 * Two-factor sign-in set up by the person (F11 §12, F2 S8.1), through the library: the QR and
 * key, the first code turning it on with ten backup codes shown once, new codes, staff who can't
 * turn it off, Google-only accounts asked for a password, the demo account refused, the limits.
 */

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: [] })),
}));
vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const account = await import('@/server/modules/account/actions');

let migrator: PrismaClient;

/** What an authenticator app does with the typed key: base32 back to the secret. */
const secretOf = (keyWords: string) =>
  new TextDecoder().decode(base32.decode(keyWords.replaceAll(' ', '')));

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
});

beforeEach(async () => {
  const limits = await redis.keys('rl:account.two-factor*');
  if (limits.length > 0) await redis.del(...limits);
});

afterAll(async () => {
  await migrator.$disconnect();
});

describe('setting up two-factor sign-in (A97.4)', () => {
  it('shows a QR and key, turns on with the first code, and shows ten codes once', async () => {
    const priya = await staffMember(migrator, 'customer', { name: 'Priya Shah' });
    switchBrowser(priya.browser);
    const wrong = await account.startTwoFactorSetupAction({ password: 'not my password' });
    expect(wrong?.serverError?.fieldErrors).toEqual({ password: ["That password isn't right."] });

    switchBrowser(priya.browser);
    const started = await account.startTwoFactorSetupAction({ password: PASSWORD });
    expect(started?.serverError).toBeUndefined();
    const { qr, keyWords } = started.data!;
    expect(qr.length).toBeGreaterThanOrEqual(21);
    expect(keyWords).toMatch(/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/);
    expect(
      (await migrator.user.findUniqueOrThrow({ where: { id: priya.userId } })).twoFactorEnabled,
    ).toBe(false);

    switchBrowser(priya.browser);
    const bad = await account.confirmTwoFactorAction({ code: '000 000' });
    expect(bad?.serverError?.fieldErrors).toEqual({
      code: ["That code didn't work. Check your app and try again."],
    });

    const code = await createOTP(secretOf(keyWords), { digits: 6 }).totp();
    switchBrowser(priya.browser);
    const confirmed = await account.confirmTwoFactorAction({
      code: `${code.slice(0, 3)} ${code.slice(3)}`,
    });
    expect(confirmed?.serverError).toBeUndefined();
    expect(confirmed.data!.backupCodes).toHaveLength(10);
    expect(
      (await migrator.user.findUniqueOrThrow({ where: { id: priya.userId } })).twoFactorEnabled,
    ).toBe(true);
    expect(
      await migrator.auditLog.count({
        where: { action: 'account.two-factor-enabled', targetId: priya.userId },
      }),
    ).toBe(1);

    // Still signed in on the rotated session.
    switchBrowser(priya.browser);
    const me = await account.getAccountAction();
    expect(me?.data?.twoFactor).toEqual({
      on: true,
      canTurnOff: true,
      needsPassword: false,
      staffMustSetUp: false,
    });

    switchBrowser(priya.browser);
    const again = await account.startTwoFactorSetupAction({ password: PASSWORD });
    expect(again?.serverError).toMatchObject({ code: 'CONFLICT' });

    // T17: a valid code once it is on never shows the backup codes again.
    const later = await createOTP(secretOf(keyWords), { digits: 6 }).totp();
    switchBrowser(priya.browser);
    const reread = await account.confirmTwoFactorAction({ code: later });
    expect(reread?.serverError).toMatchObject({
      code: 'CONFLICT',
      message: 'Two-factor sign-in is already on.',
    });
    expect(reread?.data).toBeUndefined();

    switchBrowser(priya.browser);
    const renewed = await account.newBackupCodesAction({ password: PASSWORD });
    expect(renewed.data!.backupCodes).toHaveLength(10);
    expect(renewed.data!.backupCodes).not.toEqual(confirmed.data!.backupCodes);

    switchBrowser(priya.browser);
    const off = await account.turnOffTwoFactorAction({ password: PASSWORD });
    expect(off?.data).toEqual({ on: false });
    expect(
      (await migrator.user.findUniqueOrThrow({ where: { id: priya.userId } })).twoFactorEnabled,
    ).toBe(false);
  });

  it('keeps staff on, asks a Google-only account for a password, and refuses the demo account', async () => {
    const morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
    switchBrowser(morgan.browser);
    expect(
      (await account.turnOffTwoFactorAction({ password: PASSWORD }))?.serverError,
    ).toMatchObject({
      code: 'STAFF_TWO_FACTOR_REQUIRED',
      message: 'Staff accounts must keep two-factor sign-in.',
    });

    const google = await staffMember(migrator, 'customer', { name: 'Gina Lee' });
    await migrator.account.updateMany({
      where: { userId: google.userId, providerId: 'credential' },
      data: { providerId: 'google', accountId: `google-${google.userId}`, password: null },
    });
    switchBrowser(google.browser);
    expect(
      (await account.startTwoFactorSetupAction({ password: PASSWORD }))?.serverError,
    ).toMatchObject({
      code: 'PASSWORD_REQUIRED',
      message: 'Two-factor sign-in needs a password. Set one first.',
    });

    const demo = await staffMember(migrator, 'customer', { demo: true });
    switchBrowser(demo.browser);
    expect(
      (await account.startTwoFactorSetupAction({ password: PASSWORD }))?.serverError,
    ).toMatchObject({
      code: 'DEMO_READ_ONLY',
      message: 'Not available on the demo account.',
    });
  });

  it('stops after five wrong passwords', async () => {
    const theo = await staffMember(migrator, 'customer', { name: 'Theo Park' });
    for (let i = 0; i < 5; i += 1) {
      switchBrowser(theo.browser);
      const wrong = await account.startTwoFactorSetupAction({ password: `wrong ${i}` });
      expect(wrong?.serverError?.code).toBe('INVALID_INPUT');
    }
    switchBrowser(theo.browser);
    expect(
      (await account.startTwoFactorSetupAction({ password: PASSWORD }))?.serverError,
    ).toMatchObject({
      code: 'RATE_LIMITED',
      message: 'Too many attempts. Try again in 5 minutes.',
    });
  });
});
