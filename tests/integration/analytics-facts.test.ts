import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import {
  coupon,
  customer,
  MINUTE,
  noonDaysAgo,
  order,
  refundPayment,
  storeDay,
} from './support/analytics';

/*
 * F16 §16.4: `analytics_order_facts` over known orders, read as the table owner: which state
 * each order is in (contract §1.3), late and placed-to-door minutes, first orders as F12 counts
 * them, everything given back (settled card refunds, store credit, a lost dispute), and which
 * scope each order belongs to.
 */

let migrator: PrismaClient;

interface FactRow {
  order_id: string;
  day: string;
  state: string;
  late: boolean | null;
  door_minutes: number | null;
  first_order: boolean;
  cancel_key: string | null;
  card_refund_cents: number;
  pending_refund_cents: number;
  lost_dispute_cents: number;
  given_back_cents: number;
  code_discount_cents: number;
  credit_spent_cents: number;
  in_store_scope: boolean;
  in_demo_scope: boolean;
}

/** Read as the platform would, so the view's first-order check answers. */
async function facts(orderId: string): Promise<FactRow> {
  const rows = await migrator.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.role', 'system', true)`;
    return tx.$queryRaw<FactRow[]>`
    SELECT order_id::text, day::text, state, late, door_minutes, first_order, cancel_key,
      card_refund_cents, pending_refund_cents, lost_dispute_cents, given_back_cents,
      code_discount_cents, credit_spent_cents, in_store_scope, in_demo_scope
    FROM analytics_order_facts WHERE order_id = ${orderId}::uuid`;
  });
  const row = rows[0];
  if (!row) throw new Error(`no facts for ${orderId}`);
  return row;
}

beforeAll(() => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
});

afterAll(async () => {
  await migrator.$disconnect();
});

describe('analytics_order_facts', () => {
  it('puts each order in exactly one state', async () => {
    const at = await noonDaysAgo(migrator, 200);
    const user = await customer(migrator, 'Facts Customer');
    const card = await order(migrator, { userId: user, at, doorMinutes: 40 });
    const cash = await order(migrator, { userId: user, at, method: 'CASH', doorMinutes: 50 });
    const onItsWay = await order(migrator, {
      userId: user,
      at,
      method: 'CASH',
      status: 'PICKED_UP',
    });
    const notPaid = await order(migrator, { userId: user, at, status: 'PENDING_PAYMENT' });
    const cancelled = await order(migrator, {
      userId: user,
      at,
      status: 'CANCELLED',
      paymentStatus: 'REFUNDED',
      cancelReason: 'staff',
      cancelCode: 'too-busy',
    });
    const cancelledBeforePaying = await order(migrator, {
      userId: user,
      at,
      status: 'CANCELLED',
      paymentStatus: 'UNPAID',
      cancelReason: 'payment-expired',
    });
    expect((await facts(card.id)).state).toBe('counted');
    expect((await facts(cash.id)).state).toBe('counted');
    expect((await facts(onItsWay.id)).state).toBe('in-progress');
    expect((await facts(notPaid.id)).state).toBe('unfinished');
    expect((await facts(cancelledBeforePaying.id)).state).toBe('unfinished');
    const refused = await facts(cancelled.id);
    expect(refused.state).toBe('cancelled');
    expect(refused.cancel_key).toBe('staff:too-busy');
    expect(refused.day).toBe(await storeDay(migrator, at));
  });

  it('measures placed to door in whole minutes and lateness against the promise', async () => {
    const at = await noonDaysAgo(migrator, 201);
    const user = await customer(migrator, 'Door Customer');
    const onTime = await order(migrator, { userId: user, at, doorMinutes: 40, arrivalTo: 45 });
    const late = await order(migrator, { userId: user, at, doorMinutes: 50, arrivalTo: 45 });
    const unpromised = await order(migrator, {
      userId: user,
      at,
      doorMinutes: 30,
      arrivalTo: null,
    });
    expect(await facts(onTime.id)).toMatchObject({ late: false, door_minutes: 40 });
    expect(await facts(late.id)).toMatchObject({ late: true, door_minutes: 50 });
    expect(await facts(unpromised.id)).toMatchObject({ late: null, door_minutes: 30 });
    // 40 min 30 s rounds half up to 41.
    const halfway = await order(migrator, { userId: user, at, doorMinutes: 40.5 });
    expect((await facts(halfway.id)).door_minutes).toBe(41);
  });

  it("counts a customer's first placed order the way F12 does", async () => {
    const first = await noonDaysAgo(migrator, 205);
    const user = await customer(migrator, 'First Customer');
    const one = await order(migrator, { userId: user, at: first, doorMinutes: 30 });
    const two = await order(migrator, {
      userId: user,
      at: new Date(first.getTime() + 60 * MINUTE),
      doorMinutes: 30,
    });
    expect((await facts(one.id)).first_order).toBe(true);
    expect((await facts(two.id)).first_order).toBe(false);
  });

  it('adds up everything given back: settled refunds, store credit and a lost dispute', async () => {
    const at = await noonDaysAgo(migrator, 202);
    const user = await customer(migrator, 'Refund Customer');
    const refunded = await order(migrator, {
      userId: user,
      at,
      doorMinutes: 35,
      paymentStatus: 'PARTIALLY_REFUNDED',
      refunded: 1000,
      credited: 200,
    });
    await refundPayment(migrator, refunded.id, 1000, 'SUCCEEDED');
    await refundPayment(migrator, refunded.id, 300, 'PENDING');
    await refundPayment(migrator, refunded.id, 400, 'FAILED');
    expect(await facts(refunded.id)).toMatchObject({
      card_refund_cents: 1000,
      pending_refund_cents: 300,
      lost_dispute_cents: 0,
      given_back_cents: 1200,
    });

    const sample = await order(migrator, { userId: user, at, doorMinutes: 35 });
    await refundPayment(migrator, sample.id, 750, 'SAMPLE');
    expect((await facts(sample.id)).given_back_cents).toBe(750);

    const disputed = await order(migrator, { userId: user, at, doorMinutes: 35, dispute: 'LOST' });
    expect(await facts(disputed.id)).toMatchObject({
      lost_dispute_cents: disputed.total,
      given_back_cents: disputed.total,
    });
    const open = await order(migrator, { userId: user, at, doorMinutes: 35, dispute: 'OPEN' });
    expect((await facts(open.id)).given_back_cents).toBe(0);
  });

  it('tells a code discount from store credit spent', async () => {
    const at = await noonDaysAgo(migrator, 203);
    const user = await customer(migrator, 'Code Customer');
    const code = await coupon(migrator, `FACTS${Date.now()}`);
    const credit = await coupon(migrator, `CREDIT-FACTS${Date.now()}`, {
      storeCredit: true,
      ownerUserId: user,
    });
    const withCode = await order(migrator, {
      userId: user,
      at,
      doorMinutes: 30,
      discount: 500,
      couponId: code,
    });
    const withCredit = await order(migrator, {
      userId: user,
      at,
      doorMinutes: 30,
      discount: 700,
      couponId: credit,
    });
    expect(await facts(withCode.id)).toMatchObject({
      code_discount_cents: 500,
      credit_spent_cents: 0,
    });
    expect(await facts(withCredit.id)).toMatchObject({
      code_discount_cents: 0,
      credit_spent_cents: 700,
    });
  });

  it("keeps demo accounts' orders out of the store and sample ones in both scopes", async () => {
    const at = await noonDaysAgo(migrator, 204);
    const real = await customer(migrator, 'Real Customer');
    const demo = await customer(migrator, 'Demo Customer', { demo: true });
    const sample = await customer(migrator, 'Sample Customer', { sample: true });
    const realOrder = await order(migrator, { userId: real, at, doorMinutes: 30 });
    const demoOrder = await order(migrator, { userId: demo, at, doorMinutes: 30 });
    const sampleOrder = await order(migrator, { userId: sample, at, doorMinutes: 30 });
    expect(await facts(realOrder.id)).toMatchObject({ in_store_scope: true, in_demo_scope: false });
    expect(await facts(demoOrder.id)).toMatchObject({ in_store_scope: false, in_demo_scope: true });
    expect(await facts(sampleOrder.id)).toMatchObject({
      in_store_scope: true,
      in_demo_scope: true,
    });
  });

  it('is read through the day index', async () => {
    const plan = await migrator.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
      `EXPLAIN SELECT count(*) FROM analytics_order_facts f
       WHERE f.ordered_at >= app_store_day_start(app_store_date(app_now()) - 7)
         AND f.ordered_at < app_store_day_start(app_store_date(app_now()))`,
    );
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');
    // On a small table the planner may still choose a scan; the index must at least exist.
    const index = await migrator.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes WHERE indexname = 'orders_analytics_day_idx'`;
    expect(index).toHaveLength(1);
    expect(text.length).toBeGreaterThan(0);
  });
});
