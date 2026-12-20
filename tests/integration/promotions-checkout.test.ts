import { PrismaPg } from '@prisma/adapter-pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { offerPay } from '@/server/modules/delivery/rules';
import { expectedEntries } from '@/server/modules/earnings/rules';
import { setPaymentGatewayForTests } from '@/server/payments/stripe';
import { redis } from '@/server/redis';
import { FakeStripe } from '../support/fake-stripe';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders, switchBrowser } from './support/browser';
import {
  cartA,
  customer,
  type Customer,
  dishIds,
  line,
  openAllDay,
  press,
  restoreHours,
} from './support/checkout';

/*
 * F12's hooks in the cart and at checkout (contract §13): a switched-off public code says so and
 * costs no guessing point, first order only (R10) in the quote and again under the order lock,
 * R7 naming the unpaid order, the last use expiring the storefront, and the U15 retry grace.
 */

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: ['evt'] })),
  publish: vi.fn<(channel: string, event: string, data: unknown) => Promise<void>>(
    async () => undefined,
  ),
}));
vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/realtime/pusher', () => ({
  publish: mocks.publish,
  signSubscription: vi.fn<() => void>(),
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const { placeOrderAction } = await import('@/server/modules/orders/actions');
const { quoteCartAction } = await import('@/server/modules/cart/actions');

let migrator: PrismaClient;
let dish: Record<string, string> = {};
const TAG = crypto.randomUUID().slice(0, 6).toUpperCase();
const added: string[] = [];

async function addCoupon(code: string, data: Record<string, unknown> = {}) {
  added.push(code);
  return migrator.coupon.create({
    data: { code, type: 'FIXED', value: 500, ...data },
    select: { id: true },
  });
}

async function quote(who: Customer, code: string, lines = cartA(dish)) {
  switchBrowser(who.browser);
  const result = await quoteCartAction({
    lines,
    code,
    delivery: { kind: 'saved', addressId: who.addressId },
    tip: { kind: 'none' },
    method: 'cash',
  });
  expect(result?.serverError).toBeUndefined();
  return result.data!;
}

async function placeWith(
  who: Customer,
  code: string | null,
  method: 'cash' | 'card' = 'cash',
  lines = cartA(dish),
) {
  const priced = await quote(who, code ?? '', lines);
  switchBrowser(who.browser);
  return placeOrderAction(
    press(who, dish, {
      lines,
      ...(code && { code }),
      method,
      ...(method === 'card' && { card: { kind: 'new' as const } }),
      expectedTotalCents: priced.totalCents,
      allowDuplicate: true,
    }),
  );
}

const missKey = (userId: string) => redis.get(`rl:coupon.miss.user:user:${userId}`);

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  dish = await dishIds(migrator);
  await openAllDay(migrator);
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fake');
  vi.stubEnv('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'pk_test_fake');
}, 120_000);

beforeEach(() => {
  setPaymentGatewayForTests(new FakeStripe());
  mocks.send.mockClear();
  mocks.publish.mockClear();
});

afterEach(() => setPaymentGatewayForTests(undefined));

afterAll(async () => {
  await restoreHours(migrator);
  await migrator.$disconnect();
  await redis.quit();
  vi.unstubAllEnvs();
});

describe('a switched-off code (S5.5, T10)', () => {
  it('reads as switched off for a public code and costs no guessing point', async () => {
    const maya = await customer(migrator, { tag: 'off' });
    await addCoupon(`PAUSED-${TAG}`, { isActive: false });
    const priced = await quote(maya, `PAUSED-${TAG}`);
    expect(priced.promo).toMatchObject({
      status: 'refused',
      reason: { code: 'switchedOff', rule: 'R1' },
      message: `PAUSED-${TAG} isn't available any more, so it can't be used.`,
    });
    expect(await missKey(maya.userId)).toBeNull();
  });

  it('keeps a personal code switched off at R1 not found, costing a point', async () => {
    const maya = await customer(migrator, { tag: 'personal' });
    const owner = await customer(migrator, { tag: 'owner' });
    await addCoupon(`MINE-${TAG}`, { ownerUserId: owner.userId, isActive: false });
    const priced = await quote(maya, `MINE-${TAG}`);
    expect(priced.promo).toMatchObject({ reason: { code: 'notFound', rule: 'R1' } });
    expect(await missKey(maya.userId)).not.toBeNull();
  });
});

describe('first order only (R10, §13.4, §13.5)', () => {
  it('applies to a first order, refuses a customer who has ordered, and says why to a guest', async () => {
    const code = `FIRST-${TAG}`;
    await addCoupon(code, { value: 800, perUserLimit: 1, firstOrderOnly: true });
    const maya = await customer(migrator, { tag: 'first' });
    expect((await quote(maya, code)).promo).toMatchObject({
      status: 'applied',
      foodDiscountCents: 800,
    });

    const ezra = await customer(migrator, { tag: 'ordered' });
    const earlier = await placeWith(ezra, null);
    expect(earlier?.serverError).toBeUndefined();
    expect((await quote(ezra, code)).promo).toMatchObject({
      reason: { code: 'notFirstOrder', rule: 'R10' },
      message: `${code} is for a first order, and you've ordered with us before. Try another code.`,
    });
  });

  it('lets only one of two presses at once use it', async () => {
    const code = `RACE-${TAG}`;
    await addCoupon(code, { value: 800, perUserLimit: 1, firstOrderOnly: true });
    const priya = await customer(migrator, { tag: 'race' });
    const lines = [line(dish, 'gimbap', 3)];
    const both = await Promise.all([placeWith(priya, code), placeWith(priya, code, 'cash', lines)]);
    const placed = both.filter((r) => r?.serverError === undefined);
    expect(placed).toHaveLength(1);
    const refused = both.find((r) => r?.serverError);
    expect(refused?.serverError?.code).toBe('PROMO_REFUSED');
    expect(await migrator.couponRedemption.count({ where: { coupon: { code } } })).toBe(1);
  });
});

describe('the last use and the order holding it (§13.5, §13.6)', () => {
  it('names the unpaid order holding the code instead of saying it was used', async () => {
    const code = `HOLD-${TAG}`;
    await addCoupon(code, { perUserLimit: 1 });
    const jordan = await customer(migrator, { tag: 'hold' });
    const card = await placeWith(jordan, code, 'card');
    expect(card?.data).toMatchObject({ kind: 'pay' });
    const priced = await quote(jordan, code);
    expect(priced.promo?.reason).toMatchObject({
      code: 'onHold',
      rule: 'R7',
      orderNumber: card.data!.number,
    });
  });

  it('expires the storefront and notes the coupon when a checkout takes the last use', async () => {
    const code = `LAST-${TAG}`;
    const { id } = await addCoupon(code, { usageLimit: 1 });
    const hana = await customer(migrator, { tag: 'last' });
    const placed = await placeWith(hana, code);
    expect(placed?.serverError).toBeUndefined();
    expect(mocks.publish).toHaveBeenCalledWith(
      'private-coupons',
      'coupons.changed',
      expect.objectContaining({ id, kind: 'used-up' }),
    );
    expect(await migrator.couponEvent.count({ where: { couponId: id, kind: 'used-up' } })).toBe(1);
  });
});

describe('free delivery and the courier (Z10.4)', () => {
  it('waives the fee for the customer and still pays the courier the whole fee', async () => {
    const code = `FREEDEL-${TAG}`;
    await addCoupon(code, { type: 'FREE_DELIVERY', value: 0 });
    const sam = await customer(migrator, { tag: 'freedel' });
    const placed = await placeWith(sam, code);
    expect(placed?.serverError).toBeUndefined();
    const order = await migrator.order.findUniqueOrThrow({
      where: { id: placed.data!.orderId },
      select: {
        deliveryFeeCents: true,
        deliveryDiscountCents: true,
        tipCents: true,
        totalCents: true,
      },
    });
    expect(order.deliveryFeeCents).toBeGreaterThan(0);
    expect(order.deliveryDiscountCents).toBe(order.deliveryFeeCents);
    // The offer pays the courier from the order's fee, and the delivered entry is that fee.
    const pay = offerPay(order);
    expect(pay.payCents).toBe(order.deliveryFeeCents + order.tipCents);
    const entries = expectedEntries({
      status: 'DELIVERED',
      endedPartnerId: 'courier',
      pickedUpAt: new Date(),
      partnerFeeCents: pay.payCents,
      tipCents: pay.tipCents,
      pool: 'REAL',
      paymentMethod: 'CASH',
      totalCents: order.totalCents,
    });
    expect(entries).toContainEqual({
      kind: 'DELIVERY_FEE',
      amountCents: order.deliveryFeeCents,
      reason: null,
    });
  });
});

/**
 * The customer's card attempt with `code` was declined: the order started ten minutes ago, failed
 * since and gave its code back. The code then ended a minute ago.
 */
async function declinedThenEnded(who: Customer, code: string, couponId: string) {
  const card = await placeWith(who, code, 'card');
  const orderId = card.data!.orderId;
  await migrator.order.update({
    where: { id: orderId },
    data: { status: 'FAILED', createdAt: new Date(Date.now() - 10 * 60_000) },
  });
  await migrator.orderEvent.create({
    data: {
      orderId,
      type: 'payment-failed',
      fromStatus: 'PENDING_PAYMENT',
      toStatus: 'FAILED',
      data: {},
    },
  });
  await migrator.couponRedemption.updateMany({ where: { orderId }, data: { status: 'RELEASED' } });
  await migrator.coupon.update({
    where: { id: couponId },
    data: { usedCount: { decrement: 1 }, endsAt: new Date(Date.now() - 60_000) },
  });
}

describe('the retry grace after a declined card (U15, T9)', () => {
  it('keeps an ended code for one retry by the customer whose card attempt failed before the end, unless switched off', async () => {
    const code = `GRACE-${TAG}`;
    const { id } = await addCoupon(code, { endsAt: new Date(Date.now() + 60 * 60_000) });
    const mila = await customer(migrator, { tag: 'grace' });
    await declinedThenEnded(mila, code, id);

    expect((await quote(mila, code)).promo).toMatchObject({ status: 'applied' });
    const other = await customer(migrator, { tag: 'nograce' });
    expect((await quote(other, code)).promo).toMatchObject({ reason: { code: 'ended' } });

    const retried = await placeWith(mila, code);
    expect(retried?.serverError).toBeUndefined();

    // The retry spent the grace: the code reads as ended again, and another order can't use it.
    expect((await quote(mila, code)).promo).toMatchObject({ reason: { code: 'ended' } });
    const again = await placeWith(mila, code, 'cash', [line(dish, 'gimbap', 2)]);
    expect(again?.serverError?.code).toBe('PROMO_REFUSED');
    expect(again?.serverError?.details?.reason).toMatchObject({ code: 'ended', rule: 'R3' });
    expect(await migrator.order.count({ where: { couponId: id, status: { not: 'FAILED' } } })).toBe(
      1,
    );

    await migrator.coupon.update({ where: { id }, data: { isActive: false } });
    const off = await quote(mila, code);
    expect(off.promo).toMatchObject({ reason: { code: 'switchedOff' } });
    expect(off.promo?.takenOffMessage).toBe(
      `${code} isn't available any more, so we took it off. Your total is now $${(off.totalCents / 100).toFixed(2)}.`,
    );
  });

  it('lets only one of two presses at once use the grace', async () => {
    const code = `GRACE2-${TAG}`;
    const { id } = await addCoupon(code, { endsAt: new Date(Date.now() + 60 * 60_000) });
    const omar = await customer(migrator, { tag: 'grace-race' });
    await declinedThenEnded(omar, code, id);
    const both = await Promise.all([
      placeWith(omar, code),
      placeWith(omar, code, 'cash', [line(dish, 'gimbap', 3)]),
    ]);
    expect(both.filter((r) => r?.serverError === undefined)).toHaveLength(1);
    const refused = both.find((r) => r?.serverError);
    expect(refused?.serverError?.code).toBe('PROMO_REFUSED');
    expect(refused?.serverError?.details?.reason).toMatchObject({ code: 'ended' });
    expect(await migrator.order.count({ where: { couponId: id, status: { not: 'FAILED' } } })).toBe(
      1,
    );
  });
});
