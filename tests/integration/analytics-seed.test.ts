import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import {
  HISTORY_COURIERS,
  HISTORY_CUSTOMERS,
  writeAnalyticsHistory,
} from '../../prisma/seeding/analytics-history';

/*
 * `seed:analytics` (F19 D2, F16 brief §8): 28 days ending today give the last 7 days a figure
 * for every Overview section in the demo admin's scope, nothing ends after now, and a rerun
 * writes the same history again while leaving everyone else's orders alone. Rolled back at the
 * end, so the suites sharing this database never see it.
 */

let migrator: PrismaClient;
let people = { morgan: '', admin: '' };
const at = new Date();
const ROLLBACK = new Error('roll back the sample history');

async function staff(name: string, role: string) {
  const id = uuid();
  await migrator.user.create({
    data: { id, name, email: `${role}-${id}@test.dev`, role, emailVerified: true },
  });
  return id;
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  people = { morgan: await staff('Morgan Diaz', 'support'), admin: await staff('Admin', 'admin') };
});

afterAll(async () => {
  await migrator.$disconnect();
});

interface WeekFacts {
  counted: number;
  card: number;
  cash: number;
  cancelled: number;
  inProgress: number;
  refunded: number;
  credited: number;
  lost: number;
  delivered: number;
  codes: number;
  dishes: number;
}

describe('seed:analytics', () => {
  it('fills every section for the last 7 days and runs again to the same history', async () => {
    const checked = migrator.$transaction(
      async (tx) => {
        const first = await writeAnalyticsHistory(tx, people, { at, days: 28 });
        expect(first.customers).toBe(HISTORY_CUSTOMERS.length);
        expect(first.couriers).toBe(HISTORY_COURIERS.length);
        expect(first.orders).toBeGreaterThan(27 * 15 * 0.9);
        expect(first.orders).toBeLessThanOrEqual(28 * 30);
        expect(first.cancelled).toBeGreaterThan(0);
        expect(first.abandoned).toBeGreaterThan(0);

        // Someone else's order stays through the rerun.
        const other = uuid();
        await tx.user.create({
          data: { id: other, name: 'Not In The History', email: `other-${other}@test.dev` },
        });
        const kept = await tx.order.create({
          data: {
            userId: other,
            number: `HX-${other}`,
            status: 'PLACED',
            paymentMethod: 'CASH',
            contactName: 'Not In The History',
            contactPhone: '+16175550142',
            addressText: '1 Faneuil Hall Square, Boston, MA 02109',
            addressLat: 42.3601,
            addressLng: -71.0549,
            distanceKm: 1.3,
            subtotalCents: 1000,
            deliveryFeeCents: 299,
            taxCents: 70,
            totalCents: 1369,
            placedAt: new Date(at.getTime() - 3_600_000),
          },
          select: { id: true },
        });
        const second = await writeAnalyticsHistory(tx, people, { at, days: 28 });
        expect(second).toEqual(first);
        expect(await tx.order.count({ where: { id: kept.id } })).toBe(1);

        // Only the history's own orders: other suites leave orders of theirs in the shared database.
        const historyEmails = HISTORY_CUSTOMERS.map((c) => c.email);
        const [week] = await tx.$queryRaw<WeekFacts[]>`
          SELECT count(*) FILTER (WHERE f.state = 'counted')::int AS counted,
            count(*) FILTER (WHERE f.state = 'counted' AND f.payment_method = 'CARD')::int AS card,
            count(*) FILTER (WHERE f.state = 'counted' AND f.payment_method = 'CASH')::int AS cash,
            count(*) FILTER (WHERE f.state = 'cancelled')::int AS cancelled,
            count(*) FILTER (WHERE f.state = 'in-progress')::int AS "inProgress",
            count(*) FILTER (WHERE f.card_refund_cents > 0 AND f.state = 'counted')::int AS refunded,
            count(*) FILTER (WHERE f.credited_cents > 0 AND f.state = 'counted')::int AS credited,
            count(*) FILTER (WHERE f.lost_dispute_cents > 0)::int AS lost,
            count(*) FILTER (WHERE f.door_minutes IS NOT NULL)::int AS delivered,
            count(DISTINCT f.coupon_id) FILTER (WHERE f.coupon_public
              AND f.redemption_status = 'REDEEMED')::int AS codes,
            (SELECT count(DISTINCT oi.menu_item_id)::int FROM order_items oi
              JOIN analytics_order_facts g ON g.order_id = oi.order_id
              WHERE g.in_demo_scope AND g.ordered_at >= app_store_day_start(app_store_date(${at}::timestamp(3)) - 6)
                AND g.user_id IN (SELECT id FROM users WHERE email = ANY (${historyEmails}::text[]))) AS dishes
          FROM analytics_order_facts f
          WHERE f.in_demo_scope
            AND f.user_id IN (SELECT id FROM users WHERE email = ANY (${historyEmails}::text[]))
            AND f.ordered_at >= app_store_day_start(app_store_date(${at}::timestamp(3)) - 6)`;
        expect(week?.counted).toBeGreaterThan(50);
        expect(week?.card).toBeGreaterThan(0);
        expect(week?.cash).toBeGreaterThan(0);
        expect(week?.cancelled).toBeGreaterThan(0);
        expect(week?.inProgress).toBe(0);
        expect(week?.refunded).toBeGreaterThan(0);
        expect(week?.credited).toBeGreaterThan(0);
        expect(week?.lost).toBe(1);
        expect(week?.delivered).toBe(week?.counted);
        expect(week?.codes).toBeGreaterThanOrEqual(2);
        expect(week?.dishes).toBeGreaterThan(5);

        // Nothing after now, and no courier left online.
        const latest = await tx.order.aggregate({
          where: { user: { email: { in: HISTORY_CUSTOMERS.map((c) => c.email) } } },
          _max: { deliveredAt: true, cancelledAt: true, createdAt: true },
        });
        const last = Object.values(latest._max).map((value) => value?.getTime() ?? 0);
        expect(Math.max(...last)).toBeLessThanOrEqual(at.getTime());
        const couriers = await tx.deliveryPartner.findMany({
          where: { user: { email: { in: HISTORY_COURIERS.map((c) => c.email) } } },
          select: { id: true, isOnline: true },
        });
        expect(couriers).toHaveLength(HISTORY_COURIERS.length);
        expect(couriers.every((c) => !c.isOnline)).toBe(true);
        const ids = couriers.map((c) => c.id);
        const [shifts] = await tx.$queryRaw<{ sessions: number; open: number; days: number }[]>`
          SELECT (SELECT count(*)::int FROM partner_online_sessions
                  WHERE partner_id = ANY (${ids}::uuid[])) AS sessions,
            (SELECT count(*)::int FROM partner_online_sessions
             WHERE partner_id = ANY (${ids}::uuid[]) AND ended_at IS NULL) AS open,
            (SELECT count(*)::int FROM partner_ledger_days
             WHERE partner_id = ANY (${ids}::uuid[]) AND deliveries > 0
               AND day >= app_store_date(${at}::timestamp(3)) - 6) AS days`;
        expect(shifts?.sessions).toBeGreaterThan(0);
        expect(shifts?.open).toBe(0);
        expect(shifts?.days).toBeGreaterThan(0);
        throw ROLLBACK;
      },
      { timeout: 300_000 },
    );
    await expect(checked).rejects.toBe(ROLLBACK);
    expect(await migrator.user.count({ where: { email: HISTORY_CUSTOMERS[0]?.email ?? '' } })).toBe(
      0,
    );
  }, 360_000);
});
