import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { FILE_IDS, SECTION_IDS } from '@/lib/analytics/sections';
import type { UserActor } from '@/server/auth/session';
import { db } from '@/server/db/client';
import { runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import {
  analyticsRead,
  exportOverviewFile,
  overviewSection,
  overviewToday,
} from '@/server/modules/analytics/service';
import { approvedPartner } from './support/dispatch';
import {
  coupon,
  customer,
  DAY,
  dishes,
  MINUTE,
  noonDaysAgo,
  order,
  staffActor,
  storeDay,
} from './support/analytics';

/*
 * F16 security review (docs M1, L1, L2, L4): the read timeout, the first-order function's
 * callers, the demo admin's scope across every read and file, the view's row-level security
 * and the CSV formula guard on the campaign and dish files.
 */

let migrator: PrismaClient;

const admin = staffActor('admin');
const demoAdmin = staffActor('admin', true);
const editor = staffActor('content_editor');
const kitchen = staffActor('kitchen');

beforeAll(() => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
});

afterAll(async () => {
  await migrator.$disconnect();
});

const customerActor = (userId: string): UserActor => ({
  kind: 'user',
  userId,
  role: 'customer',
  isDemo: false,
});

describe('read timeout (M1)', () => {
  it('cancels a read that runs past 5 s and says it took too long', async () => {
    const started = performance.now();
    await expect(
      analyticsRead((ctx) => db(ctx).$queryRaw`SELECT pg_sleep(10)`),
    ).rejects.toMatchObject({ code: 'READ_TOO_SLOW', status: 503 });
    expect(performance.now() - started).toBeLessThan(9000);
  }, 20_000);
});

/** `app_ordered_before` for a real customer, asked as `actor` (null: not answered). */
const ask = (actor: UserActor | { kind: 'system'; reason: string }, target: string) =>
  runAs(actor, async (ctx) => {
    const rows = await db(ctx).$queryRaw<{ before: boolean | null }[]>`
      SELECT app_ordered_before(${target}::uuid, gen_random_uuid(), now()::timestamp(3)) AS before`;
    return rows[0]?.before ?? null;
  });

describe('app_ordered_before (L1)', () => {
  it('answers the platform, real admins and support, and the demo admin for demo people only', async () => {
    const real = await customer(migrator, 'Before Real');
    const sample = await customer(migrator, 'Before Sample', { sample: true });
    const at = await noonDaysAgo(migrator, 220);
    await order(migrator, { userId: real, at, doorMinutes: 30 });
    await order(migrator, { userId: sample, at, doorMinutes: 30 });

    expect(await ask({ kind: 'system', reason: 'test' }, real)).toBe(true);
    expect(await ask(admin, real)).toBe(true);
    expect(await ask(staffActor('support'), real)).toBe(true);
    expect(await ask(demoAdmin, sample)).toBe(true);

    expect(await ask(demoAdmin, real)).toBeNull();
    expect(await ask(editor, real)).toBeNull();
    expect(await ask(kitchen, real)).toBeNull();
    expect(await ask(customerActor(real), real)).toBeNull();
  });
});

describe('the facts view under row-level security (L4.1)', () => {
  it('runs with the reader’s rights: own orders, demo people for the demo admin, no first orders for the kitchen', async () => {
    const options = await migrator.$queryRaw<{ options: string[] | null }[]>`
      SELECT reloptions AS options FROM pg_class WHERE relname = 'analytics_order_facts'`;
    expect(options[0]?.options).toContain('security_invoker=true');

    const shopper = await customer(migrator, 'View Shopper');
    const other = await customer(migrator, 'View Other');
    const sample = await customer(migrator, 'View Sample', { sample: true });
    const at = await noonDaysAgo(migrator, 230);
    await order(migrator, { userId: shopper, at, doorMinutes: 30 });
    await order(migrator, { userId: shopper, at: new Date(at.getTime() + DAY), doorMinutes: 30 });
    await order(migrator, { userId: other, at, doorMinutes: 30 });
    await order(migrator, { userId: sample, at, doorMinutes: 30 });

    const own = await runAs(
      customerActor(shopper),
      async (ctx) =>
        db(ctx).$queryRaw<{ total: number; mine: number }[]>`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE user_id = ${shopper}::uuid)::int AS mine
        FROM analytics_order_facts`,
    );
    expect(own[0]).toEqual({ total: 2, mine: 2 });

    const demo = await runAs(
      demoAdmin,
      async (ctx) =>
        db(ctx).$queryRaw<{ real: number; sample: number; outside: number }[]>`
        SELECT count(*) FILTER (WHERE user_id IN (${shopper}::uuid, ${other}::uuid))::int AS real,
          count(*) FILTER (WHERE user_id = ${sample}::uuid)::int AS sample,
          count(*) FILTER (WHERE NOT in_demo_scope)::int AS outside
        FROM analytics_order_facts`,
    );
    expect(demo[0]).toEqual({ real: 0, sample: 1, outside: 0 });

    const board = await runAs(
      kitchen,
      async (ctx) =>
        db(ctx).$queryRaw<{ rows: number; known: number }[]>`
        SELECT count(*)::int AS rows, count(first_order)::int AS known
        FROM analytics_order_facts WHERE user_id = ${shopper}::uuid`,
    );
    expect(board[0]).toEqual({ rows: 2, known: 0 });
  });
});

describe("the demo admin's scope across every read and file (L2)", () => {
  it('shows the demo admin the same overview, Today and files before and after real store activity', async () => {
    const start = await noonDaysAgo(migrator, 76);
    const from = await storeDay(migrator, start);
    const to = await storeDay(migrator, new Date(start.getTime() + 6 * DAY));
    const range = { from, to, compare: 'previous' as const };

    const snapshot = async () => {
      const sections: Record<string, unknown> = {};
      for (const section of SECTION_IDS) {
        sections[section] = await overviewSection(demoAdmin, section, range);
      }
      const files: Record<string, string> = {};
      for (const file of FILE_IDS) {
        files[file] = (await exportOverviewFile(demoAdmin, { file, from, to })).body;
      }
      const all = { sections, files, today: await overviewToday(demoAdmin) };
      // The read time may differ, and so may Today's last-week cutoff (the same minute a week
      // ago) when the test crosses a minute.
      return JSON.parse(
        JSON.stringify(all, (key, item) => (key === 'asOf' || key === 'until' ? undefined : item)),
      );
    };

    const before = await snapshot();
    const storeBefore = await overviewSection(admin, 'orders', range);

    // Real store activity in the range and today: orders with a public code and a dish, a
    // courier's session and a delivery.
    const real = await customer(migrator, 'Scope Real');
    const [dish] = await dishes(migrator, 1);
    const code = await coupon(migrator, `SCOPE${Date.now()}`);
    const courier = await approvedPartner(migrator, `Scope Courier ${uuid().slice(0, 6)}`);
    for (let index = 0; index < 6; index += 1) {
      const at = new Date(start.getTime() + index * DAY + index * MINUTE);
      const made = await order(migrator, {
        userId: real,
        at,
        doorMinutes: 30,
        discount: 500,
        redemption: { couponId: code, discount: 500 },
        items: [{ menuItemId: dish ?? '', quantity: 2, price: 1500 }],
      });
      await migrator.delivery.create({
        data: {
          orderId: made.id,
          partnerId: courier.partnerId,
          status: 'DELIVERED',
          assignedAt: new Date(at.getTime() + 5 * MINUTE),
          pickedUpAt: new Date(at.getTime() + 16 * MINUTE),
          deliveredAt: new Date(at.getTime() + 30 * MINUTE),
        },
      });
    }
    await migrator.partnerOnlineSession.create({
      data: {
        partnerId: courier.partnerId,
        startedAt: start,
        endedAt: new Date(start.getTime() + 120 * MINUTE),
      },
    });
    await order(migrator, { userId: real, at: new Date(Date.now() - MINUTE), doorMinutes: 0 });

    const storeAfter = await overviewSection(admin, 'orders', range);
    expect(storeAfter).not.toEqual(storeBefore);
    expect(await snapshot()).toEqual(before);
  }, 120_000);
});

describe('the formula guard on the campaign and dish files (L4.3)', () => {
  it('quotes a campaign title and a dish name that start like a formula', async () => {
    const start = await noonDaysAgo(migrator, 66);
    const from = await storeDay(migrator, start);
    const to = await storeDay(migrator, new Date(start.getTime() + 6 * DAY));
    const shopper = await customer(migrator, 'Formula Shopper');
    const dish = await migrator.menuItem.create({
      data: {
        title: '@SUM(1)',
        slug: `formula-${uuid()}`,
        description: 'A dish named like a formula.',
        priceCents: 1500,
        cuisine: 'KOREAN',
      },
      select: { id: true },
    });
    const code = await coupon(migrator, `FORMULA${Date.now()}`);
    await migrator.campaign.create({
      data: {
        title: '=HYPERLINK("http://x")',
        placement: 'HOME_CAROUSEL',
        couponId: code,
        startsAt: new Date(start.getTime() - DAY),
        endsAt: new Date(start.getTime() + 5 * DAY),
        publishedAt: new Date(start.getTime() - 2 * DAY),
        firstLiveAt: new Date(start.getTime() - DAY),
        menuItems: { connect: [{ id: dish.id }] },
      },
    });
    await order(migrator, {
      userId: shopper,
      at: new Date(start.getTime() + DAY),
      doorMinutes: 30,
      discount: 500,
      redemption: { couponId: code, discount: 500 },
      items: [{ menuItemId: dish.id, quantity: 1, price: 1500 }],
    });

    const campaigns = (await exportOverviewFile(admin, { file: 'campaigns', from, to })).body;
    expect(campaigns).toContain(`"'=HYPERLINK(""http://x"")"`);
    const dishFile = (await exportOverviewFile(admin, { file: 'dishes', from, to })).body;
    expect(dishFile).toMatch(/(^|,)'@SUM\(1\)(,|\r\n)/m);

    // Codes can't start like a formula at all: the database refuses them.
    await expect(coupon(migrator, '+SUM1')).rejects.toThrow(/coupons_code_format/);
    await expect(coupon(migrator, '-SUM1')).rejects.toThrow(/coupons_code_format/);
  });
});
