import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import {
  FREE_DELIVERY_SUBTITLE,
  type PromotionPeople,
  promoSeedId,
  resetPromotionFixtures,
} from '../../prisma/seeding/promotions';

/*
 * `seed:promotions` (contract §23): every campaign state with its history, the fixture codes,
 * KBBQ5's uses, and a rerun that starts clean.
 */

let migrator: PrismaClient;
let people: PromotionPeople;
const at = new Date();

async function person(name: string, role = 'customer') {
  const id = uuid();
  await migrator.user.create({
    data: {
      id,
      name,
      email: `${name.split(' ')[0]?.toLowerCase()}-${id}@test.dev`,
      role,
      emailVerified: true,
    },
  });
  return { id, name };
}

/** Thrown at the end so the fixtures never reach the suites that share this database. */
const ROLLBACK = new Error('roll back the promotion fixtures');

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  people = {
    admin: await person('Foodz Admin', 'admin'),
    taylor: await person('Taylor Brooks', 'content_editor'),
    mila: await person('Mila Novak'),
    ezra: await person('Ezra Cole'),
    hana: await person('Hana Kim'),
    jordan: await person('Jordan Lee'),
    sam: await person('Sam Rivera'),
  };
});

afterAll(async () => {
  await migrator.$disconnect();
});

describe('seed:promotions', () => {
  it('puts every campaign state, the codes and the uses in place, and runs again cleanly', async () => {
    const checked = migrator.$transaction(
      async (tx) => {
        await resetPromotionFixtures(tx, people, at);
        // A run that switched LASTONE off and stopped there: the next reset puts it back on.
        await tx.coupon.upsert({
          where: { code: 'LASTONE' },
          update: { isActive: false, usedCount: 1, disabledAt: at },
          create: {
            code: 'LASTONE',
            description: '$2 off, while it lasts',
            type: 'FIXED',
            value: 200,
            usageLimit: 1,
            usedCount: 1,
            isActive: false,
            disabledAt: at,
          },
        });
        const second = await resetPromotionFixtures(tx, people, at);
        expect(second.campaigns).toBeGreaterThanOrEqual(5);
        expect(
          await tx.coupon.findUniqueOrThrow({
            where: { code: 'LASTONE' },
            select: { isActive: true, usedCount: true, disabledAt: true },
          }),
        ).toEqual({ isActive: true, usedCount: 0, disabledAt: null });

        const statuses = await tx.$queryRaw<{ title: string; status: string }[]>`
          SELECT title, app_campaign_status(c, app_now()) AS status FROM campaigns c
          WHERE id = ANY (${['thai-flash', 'lunar-new-year', 'first-100', 'noodle-night', 'soup-special'].map((k) => promoSeedId(`campaign:${k}`))}::uuid[])
          ORDER BY title`;
        expect(statuses).toEqual([
          { title: 'First 100 orders', status: 'live' },
          { title: 'Lunar New Year feast', status: 'draft' },
          { title: 'Noodle night', status: 'paused' },
          { title: 'Soup special', status: 'ended' },
          { title: 'Thai Friday flash', status: 'scheduled' },
        ]);

        const kbbq5 = await tx.coupon.findUniqueOrThrow({
          where: { code: 'KBBQ5' },
          select: { id: true, usedCount: true },
        });
        expect(kbbq5.usedCount).toBe(4);
        expect(await tx.couponRedemption.count({ where: { couponId: kbbq5.id } })).toBe(5);
        for (const code of ['THAI20', 'FIRSTBITE']) {
          const row = await tx.coupon.findUniqueOrThrow({ where: { code }, select: { id: true } });
          expect(await tx.couponEvent.count({ where: { couponId: row.id, kind: 'created' } })).toBe(
            1,
          );
        }
        const first100 = await tx.coupon.findUniqueOrThrow({
          where: { code: 'FIRST100' },
          select: { usedCount: true, usageLimit: true },
        });
        expect(first100).toEqual({ usedCount: 100, usageLimit: 100 });
        const bar = await tx.campaign.findFirstOrThrow({
          where: { title: 'Free delivery on orders over $30' },
          select: { subtitle: true },
        });
        expect(bar.subtitle).toBe(FREE_DELIVERY_SUBTITLE);
        const bbq = await tx.campaign.findFirstOrThrow({
          where: { title: 'Korean BBQ weekend' },
          select: { version: true, id: true },
        });
        expect(bbq.version).toBe(3);
        expect(await tx.campaignVersion.count({ where: { campaignId: bbq.id } })).toBe(3);
        throw ROLLBACK;
      },
      { timeout: 120_000 },
    );
    await expect(checked).rejects.toBe(ROLLBACK);
    // Nothing stayed behind for the next suite.
    expect(
      await migrator.campaign.count({ where: { id: promoSeedId('campaign:first-100') } }),
    ).toBe(0);
  });
});
