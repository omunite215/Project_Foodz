import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { redis } from '@/server/redis';
import { clockAt, type RateLimitPolicy } from '@/server/security/rate-limit';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders, switchBrowser } from './support/browser';
import { type StaffMember, staffMember } from './support/staff';

/*
 * F12's rate limits (contract §16) through the Server Actions: each action counts against its
 * own policy, and the hourly write limits name the clock time in the store's zone.
 */

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: async () => ({ ids: [] }) },
}));
vi.mock('@/server/realtime/pusher', () => ({
  publish: async () => undefined,
  signSubscription: () => undefined,
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const campaigns = await import('@/server/modules/campaigns/actions');
const coupons = await import('@/server/modules/coupons/actions');

let migrator: PrismaClient;
let admin: StaffMember;

interface Refusal {
  code: string;
  message: string;
  retryAfterSeconds?: number;
  details?: Record<string, unknown>;
}

const terms = {
  code: { value: 'LIMITTEST1', generated: false },
  description: '20% off Thai dishes',
  discount: { kind: 'percent' as const, percent: 20, maxCents: 800 },
  cuisines: ['THAI' as const],
  minSubtotalCents: 0,
  who: 'everyone' as const,
  usageLimit: 200,
  perUserLimit: 1,
  starts: { kind: 'now' as const },
  ends: { kind: 'none' as const },
};

/** Spends every point of `policy` for this member, as if they had used it all this window. */
async function spend(policy: RateLimitPolicy, points: number, seconds: number) {
  await redis.set(`rl:${policy}:user:${admin.userId}`, points, 'PX', seconds * 1000);
}

async function refusedBy(
  policy: RateLimitPolicy,
  points: number,
  seconds: number,
  run: () => Promise<{ serverError?: Refusal } | undefined>,
) {
  await spend(policy, points, seconds);
  switchBrowser(admin.browser);
  const refused = (await run())?.serverError;
  expect(refused?.code).toBe('RATE_LIMITED');
  expect(refused?.retryAfterSeconds).toBeGreaterThan(0);
  // Redis's clock can run a second or two ahead of ours on a laptop's Docker VM.
  expect(refused?.retryAfterSeconds).toBeLessThanOrEqual(seconds + 2);
  await redis.del(`rl:${policy}:user:${admin.userId}`);
  return refused!;
}

/** The refusal names the clock time it gives back, in the store's zone. */
function namesTheTime(refused: Refusal, words: (at: string) => string) {
  const retryAt = refused.details?.retryAt;
  expect(typeof retryAt).toBe('string');
  const at = new Date(String(retryAt));
  expect(Math.abs(at.getTime() - Date.now() - refused.retryAfterSeconds! * 1000)).toBeLessThan(
    5000,
  );
  expect(refused.message).toBe(words(clockAt(at, 'America/New_York')));
  expect(refused.message).toMatch(/at \d{1,2}:\d\d [ap]m[.,]/);
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  admin = await staffMember(migrator, 'admin', { name: 'Limit Admin' });
}, 120_000);

afterAll(async () => {
  await migrator.$disconnect();
  await redis.quit();
});

describe('campaign limits', () => {
  it('counts reads, notes and writes each under its own policy', async () => {
    const campaignId = uuid();
    const read = await refusedBy('campaign.read', 120, 60, () => campaigns.campaignsListAction({}));
    expect(read.message).toMatch(/^Too many requests\. Try again in /);
    await refusedBy('campaign.read', 120, 60, () => campaigns.campaignAction({ campaignId }));
    await refusedBy('campaign.read', 120, 60, () => campaigns.placementsNowAction());
    await refusedBy('campaign.notes', 240, 60, () => campaigns.campaignNotesAction({}));

    const pause = await refusedBy('campaign.write', 120, 3600, () =>
      campaigns.pauseCampaignAction({ campaignId, idempotencyKey: uuid() }),
    );
    namesTheTime(
      pause,
      (at) => `You've saved a lot of campaign changes this hour. Try again at ${at}.`,
    );
    await refusedBy('campaign.write', 120, 3600, () =>
      campaigns.deleteCampaignDraftAction({ campaignId, expectedVersion: 1 }),
    );
    await refusedBy('campaign.write', 120, 3600, () =>
      campaigns.undoCampaignAction({ eventId: uuid() }),
    );
  });
});

describe('coupon limits', () => {
  it('counts reads, previews, uses and suggestions each under its own policy', async () => {
    const couponId = uuid();
    const read = await refusedBy('coupon.read', 120, 60, () => coupons.couponsListAction({}));
    expect(read.message).toMatch(/^Too many requests\. Try again in /);
    await refusedBy('coupon.read', 120, 60, () => coupons.couponAction({ couponId }));
    await refusedBy('coupon.preview', 240, 60, () => coupons.previewCustomerWordsAction({ terms }));
    const uses = await refusedBy('coupon.uses', 300, 3600, () =>
      coupons.couponUsesAction({ couponId }),
    );
    namesTheTime(uses, (at) => `You've looked up a lot of uses this hour. Try again at ${at}.`);
    await refusedBy('coupon.uses', 300, 3600, () => coupons.couponFiguresAction({ couponId }));
    await refusedBy('coupon.suggest', 30, 600, () => coupons.suggestCouponCodeAction());
  });

  it('stops creates at 20 an hour and names the time, and limits changes and switches', async () => {
    const couponId = uuid();
    const create = await refusedBy('coupon.create', 20, 3600, () =>
      coupons.createCouponAction({ idempotencyKey: uuid(), terms }),
    );
    namesTheTime(
      create,
      (at) => `You've created 20 coupons this hour. Try again at ${at}, or ask another admin.`,
    );
    expect(await migrator.coupon.count({ where: { code: 'LIMITTEST1' } })).toBe(0);

    const update = await refusedBy('coupon.update', 60, 3600, () =>
      coupons.updateCouponAction({
        couponId,
        expectedVersion: 1,
        idempotencyKey: uuid(),
        terms,
      }),
    );
    namesTheTime(update, (at) => `You've changed a lot of coupons this hour. Try again at ${at}.`);
    await refusedBy('coupon.update', 60, 3600, () =>
      coupons.deleteCouponAction({ couponId, expectedVersion: 1 }),
    );

    const off = await refusedBy('coupon.switch', 60, 3600, () =>
      coupons.switchCouponAction({
        couponId,
        expectedVersion: 1,
        idempotencyKey: uuid(),
        on: false,
      }),
    );
    namesTheTime(
      off,
      (at) => `You've switched a lot of coupons on or off this hour. Try again at ${at}.`,
    );
    await refusedBy('coupon.switch', 60, 3600, () =>
      coupons.undoCouponSwitchAction({ eventId: uuid() }),
    );
  });
});
