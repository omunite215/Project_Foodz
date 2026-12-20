import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { runAs, runAsSystem } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { setPaymentGatewayForTests } from '@/server/payments/stripe';
import { seedCatalog } from '../../prisma/seeding';
import { FakeStripe } from '../support/fake-stripe';
import { asBrowser, nextHeaders } from './support/browser';
import { cartA, customer, dishIds, openAllDay, press, restoreHours } from './support/checkout';
import { approvedPartner, quietDispatch, type TestPartner } from './support/dispatch';
import { type StaffMember, staffMember } from './support/staff';
import { fixtureOrderNumber } from './support/order-number';
import { seededDishOnMenu } from './support/seeded-dishes';

/*
 * F10's couriers' reports, store credit spent and left over, the no-reply clock, account deletion
 * and photo retention against the real database (contract §3, §5, §8, §12, §14).
 */

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: ['evt'] })),
  publish: vi.fn<(channel: string, event: string, data: unknown) => Promise<void>>(
    async () => undefined,
  ),
  // SMTP is outside the database (CI's integration step has no mail server): emails are recorded.
  sendEmail: vi.fn<(email: { to: string; subject: string; text: string }) => Promise<void>>(
    async () => undefined,
  ),
}));
vi.mock('@/server/notifications/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/notifications/email')>()),
  sendEmail: mocks.sendEmail,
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

const actions = await import('@/server/modules/support/actions');
const staffActions = await import('@/server/modules/support/staff-actions');
const incidents = await import('@/server/modules/support/incidents');
const background = await import('@/server/modules/support/background');
const supportAccount = await import('@/server/modules/support/account');
const repo = await import('@/server/modules/support/repo');
const tracking = await import('@/server/modules/tracking/service');
const cart = await import('@/server/modules/cart/service');
const orders = await import('@/server/modules/orders/service');
const orderViews = await import('@/server/modules/orders/views');
const boardActions = await import('@/server/modules/board/actions');
const board = await import('@/server/modules/board/service');

let migrator: PrismaClient;
let priya: StaffMember;
let morgan: StaffMember;
let daniel: StaffMember;
let luis: TestPartner;
let grace: TestPartner;
let dishes: { id: string; priceCents: number }[];

async function order(
  userId: string,
  courier: TestPartner,
  status: 'DELIVERED' | 'PICKED_UP' = 'DELIVERED',
  paymentMethod: 'CASH' | 'CARD' = 'CASH',
) {
  const deliveredAt = status === 'DELIVERED' ? new Date(Date.now() - 30 * 60_000) : null;
  const created = await migrator.order.create({
    data: {
      number: await fixtureOrderNumber(migrator, 6_000_000),
      userId,
      status,
      paymentMethod,
      paymentStatus: status === 'DELIVERED' ? 'PAID' : 'UNPAID',
      contactName: 'Priya Shah',
      contactPhone: '+16175550101',
      addressText: '1 Faneuil Hall Square, Boston, MA 02109',
      addressLat: 42.3601,
      addressLng: -71.0549,
      distanceKm: 1.3,
      subtotalCents: 2598,
      deliveryFeeCents: 264,
      taxCents: 182,
      taxRateBps: 700,
      totalCents: 3044,
      placedAt: new Date(Date.now() - 80 * 60_000),
      pickedUpAt: new Date(Date.now() - 50 * 60_000),
      deliveredAt,
      items: {
        create: [
          {
            menuItemId: dishes[0]!.id,
            title: 'Gimbap',
            unitPriceCents: 1299,
            quantity: 2,
            flavors: [],
          },
        ],
      },
    },
    select: { id: true, number: true, items: { select: { id: true } } },
  });
  const delivery = await migrator.delivery.create({
    data: {
      orderId: created.id,
      status: 'PICKED_UP',
      partnerId: courier.partnerId,
      partnerFeeCents: 764,
      pickedUpAt: new Date(Date.now() - 50 * 60_000),
    },
    select: { id: true },
  });
  // Delivered as the app does it, so F9's ledger trigger writes the courier's entries.
  if (deliveredAt) {
    await migrator.$executeRaw`
      UPDATE deliveries SET status = 'DELIVERED', delivered_at = ${deliveredAt}::timestamp(3),
        ended_at = ${deliveredAt}::timestamp(3), handover_how = 'code'
      WHERE id = ${delivery.id}::uuid`;
  }
  return { ...created, deliveryId: delivery.id, itemId: created.items[0]!.id };
}

const call = <T>(member: StaffMember, work: () => Promise<T>) => asBrowser(member.browser, work);

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  await openAllDay(migrator);
  dishes = await migrator.menuItem.findMany({
    where: seededDishOnMenu,
    take: 2,
    orderBy: { slug: 'asc' },
    select: { id: true, priceCents: true },
  });
  priya = await staffMember(migrator, 'customer', { name: 'Priya Shah' });
  morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
  daniel = await staffMember(migrator, 'admin', { name: 'Daniel Admin' });
  luis = await approvedPartner(migrator, 'Luis Moreno');
  grace = await approvedPartner(migrator, 'Grace Okafor');
}, 240_000);

beforeEach(async () => {
  const { resetRateLimit } = await import('@/server/security/rate-limit');
  await resetRateLimit('help.request', `user:${priya.userId}`);
  await resetRateLimit('help.message', `user:${priya.userId}`);
  for (const courier of [luis, grace]) {
    for (const policy of [
      'partner.problem',
      'partner.problem-urgent',
      'partner.report',
      'partner.report-urgent',
    ] as const) {
      await resetRateLimit(policy, `user:${courier.userId}`);
    }
  }
  await quietDispatch(migrator);
  setPaymentGatewayForTests(new FakeStripe());
  mocks.send.mockClear();
});

afterAll(async () => {
  setPaymentGatewayForTests(undefined);
  await restoreHours(migrator);
  await migrator.$disconnect();
});

describe("couriers' reports (P65–P68, A80)", () => {
  it('opens an urgent case from the problem sheet and tells the courier (P65.3, P67.2)', async () => {
    const held = await order(priya.userId, luis, 'PICKED_UP');
    const answer = await tracking.reportProblem(luis.actor, held.deliveryId, { kind: 'accident' });
    expect(answer.incident).toMatchObject({ urgent: true, told: true });
    const found = await migrator.supportCase.findFirstOrThrow({
      where: { orderId: held.id, kind: 'FROM_COURIER' },
    });
    expect(found).toMatchObject({
      urgent: true,
      dueMinutes: 5,
      customerId: null,
      partnerId: luis.partnerId,
    });
    const again = await tracking.reportProblem(luis.actor, held.deliveryId, { kind: 'accident' });
    expect(again.incident?.id).toBe(found.id);
    expect(await migrator.partnerIncident.count({ where: { deliveryId: held.deliveryId } })).toBe(
      1,
    );
    const mine = await incidents.listMyReports(luis.actor, {});
    expect(mine.rows.find((row) => row.id === found.id)).toMatchObject({
      kind: 'accident',
      status: 'sent',
      orderNumber: held.number,
    });
    await expect(incidents.getMyReport(grace.actor, { reportId: found.id })).rejects.toThrow(
      /could not be found/,
    );
  });

  it("never refuses an accident or safety report at F8's problem limit (acceptance F1)", async () => {
    const { enforceRateLimit } = await import('@/server/security/rate-limit');
    const held = await order(priya.userId, luis, 'PICKED_UP');
    // Ten problems this hour on other deliveries: F8's limit is used up.
    for (let index = 0; index < 10; index += 1) {
      await enforceRateLimit('partner.problem', `user:${luis.userId}`);
    }
    await expect(
      tracking.reportProblem(luis.actor, held.deliveryId, { kind: 'vehicle' }),
    ).rejects.toThrow(/reported a lot of problems/);
    const urgent = await tracking.reportProblem(luis.actor, held.deliveryId, { kind: 'accident' });
    expect(urgent.incident).toMatchObject({ urgent: true, told: true });
    expect(urgent).not.toHaveProperty('demo');

    // The daily report limit doesn't stop an urgent report's details either.
    for (let index = 0; index < 10; index += 1) {
      await enforceRateLimit('partner.report', `user:${luis.userId}`);
    }
    const details = await incidents.fileIncident(luis.actor, {
      deliveryId: held.deliveryId,
      kind: 'unsafe',
      note: 'A man followed me to the door.',
      uploadIds: [],
      idempotencyKey: uuid(),
    });
    expect(details).toMatchObject({ urgent: true, told: true });
    await expect(
      incidents.fileIncident(luis.actor, {
        deliveryId: held.deliveryId,
        kind: 'address',
        uploadIds: [],
        idempotencyKey: uuid(),
      }),
    ).rejects.toThrow(/sent a lot of reports today/);
  });

  it('adds details sent again for a kind he already reported (acceptance B1)', async () => {
    const done = await order(priya.userId, luis);
    const first = await incidents.fileIncident(luis.actor, {
      deliveryId: done.deliveryId,
      kind: 'food-not-ready',
      note: 'Waited 20 minutes.',
      uploadIds: [],
      idempotencyKey: uuid(),
    });
    const again = await incidents.fileIncident(luis.actor, {
      deliveryId: done.deliveryId,
      kind: 'food-not-ready',
      note: 'They said the fryer was down.',
      uploadIds: [],
      idempotencyKey: uuid(),
    });
    expect(again).toMatchObject({ id: first.id, replayed: false });
    const incident = await migrator.partnerIncident.findUniqueOrThrow({
      where: { caseId: first.id },
      select: { note: true },
    });
    expect(incident.note).toBe('Waited 20 minutes.\n\nThey said the fryer was down.');
  });

  it("keeps a second courier's report on his own case when the order moves (gate S5)", async () => {
    const held = await order(priya.userId, luis, 'PICKED_UP');
    const first = await tracking.reportProblem(luis.actor, held.deliveryId, { kind: 'accident' });
    await migrator.$executeRaw`
      UPDATE deliveries SET partner_id = ${grace.partnerId}::uuid WHERE id = ${held.deliveryId}::uuid`;
    const second = await tracking.reportProblem(grace.actor, held.deliveryId, { kind: 'accident' });
    expect(second.incident?.id).toBeTruthy();
    expect(second.incident?.id).not.toBe(first.incident?.id);
    const rows = await migrator.partnerIncident.findMany({
      where: { deliveryId: held.deliveryId },
      select: { partnerId: true },
    });
    expect(rows.map((row) => row.partnerId).toSorted()).toEqual(
      [luis.partnerId, grace.partnerId].toSorted(),
    );
  });

  it('files from the history once, refuses a kind that does not fit, and closes with pay in one notice (P66, A80.3)', async () => {
    const done = await order(priya.userId, luis);
    const key = uuid();
    const sent = await incidents.fileIncident(luis.actor, {
      deliveryId: done.deliveryId,
      kind: 'food-not-ready',
      note: 'Waited 25 minutes, the food was not ready.',
      uploadIds: [],
      idempotencyKey: key,
    });
    expect(sent).toMatchObject({ urgent: false, told: false, status: 'sent', replayed: false });
    const replay = await incidents.fileIncident(luis.actor, {
      deliveryId: done.deliveryId,
      kind: 'food-not-ready',
      uploadIds: [],
      idempotencyKey: key,
    });
    expect(replay).toMatchObject({ id: sent.id, replayed: true });
    await expect(
      incidents.fileIncident(luis.actor, {
        deliveryId: done.deliveryId,
        kind: 'refused',
        uploadIds: [],
        idempotencyKey: uuid(),
      }),
    ).rejects.toThrow(/doesn't fit/);
    await expect(
      incidents.fileIncident(grace.actor, {
        deliveryId: done.deliveryId,
        kind: 'other',
        uploadIds: [],
        idempotencyKey: uuid(),
      }),
    ).rejects.toThrow(/^That delivery could not be found\.$/);

    const found = await migrator.supportCase.findUniqueOrThrow({ where: { id: sent.id } });
    const support = await call(morgan, () =>
      staffActions.closeIncidentAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        preset: 'pay-added',
        pay: { amount: '3.00', reason: 'other', expectedLedgerVersion: 0, idempotencyKey: uuid() },
      }),
    );
    expect(support?.serverError?.code).toBe('FORBIDDEN');
    const ledger = await migrator.partnerLedger.findUnique({
      where: { partnerId: luis.partnerId },
    });
    mocks.send.mockClear();
    const closed = await call(daniel, () =>
      staffActions.closeIncidentAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        preset: 'pay-added',
        pay: {
          amount: '3.00',
          reason: 'other',
          expectedLedgerVersion: ledger?.version ?? 0,
          idempotencyKey: uuid(),
        },
      }),
    );
    expect(closed?.data?.status).toBe('CLOSED');
    const incident = await migrator.partnerIncident.findUniqueOrThrow({
      where: { caseId: found.id },
    });
    expect(incident.payEntryId).not.toBeNull();
    const notices = await migrator.notification.findMany({
      where: { userId: luis.userId },
      select: { type: true },
    });
    expect(notices.map((notice) => notice.type)).toContain('support.report-closed');
    expect(notices.map((notice) => notice.type)).not.toContain('earnings.adjusted');
    const reply = (await incidents.listMyReports(luis.actor, {})).rows.find(
      (row) => row.id === found.id,
    );
    expect(reply).toMatchObject({
      status: 'closed',
      // A80.3: the words the dialog previewed, amount included.
      reply: { text: "Thanks, Luis. We've added $3.00 for the wait." },
    });
  });
});

async function creditFor(cents: number) {
  const delivered = await order(priya.userId, luis);
  await call(priya, () =>
    actions.requestHelpAction({
      kind: 'food',
      orderId: delivered.id,
      idempotencyKey: uuid(),
      dishes: [{ orderItemId: delivered.itemId, count: 1, problem: 'missing' }],
    }),
  );
  const found = await migrator.supportCase.findFirstOrThrow({ where: { orderId: delivered.id } });
  const [line] = await migrator.refundRequestLine.findMany({ where: { caseId: found.id } });
  await call(morgan, () =>
    staffActions.decideRefundAction({
      caseId: found.id,
      caseVersion: found.version,
      idempotencyKey: uuid(),
      expectedRefundableCents: 3044,
      lines: [{ lineId: line!.id, choice: 'other', otherCents: cents }],
    }),
  );
  return migrator.coupon.findFirstOrThrow({ where: { refundCaseId: found.id } });
}

describe('store credit spent and left over (M6, S5)', () => {
  it('applies a credit by id in the cart without ever showing its code (S5.2, M5.2)', async () => {
    const credit = await creditFor(800);
    // Issued on the database's clock, which may run ahead of this one: still usable at once.
    await migrator.$executeRaw`
      UPDATE coupons SET starts_at = starts_at + interval '30 seconds' WHERE id = ${credit.id}::uuid`;
    const quote = await cart.quoteCart(
      priya.actor,
      {
        lines: [{ key: 'a', menuItemId: dishes[0]!.id, quantity: 1 }],
        creditId: credit.id,
        delivery: { kind: 'none' },
      },
      { ip: '203.0.113.9' },
    );
    expect(quote.promo).toMatchObject({ status: 'applied', code: '', description: 'Store credit' });
    expect(quote.promo?.foodDiscountCents).toBe(Math.min(800, dishes[0]!.priceCents));
    expect(JSON.stringify(quote)).not.toContain(credit.code);
    const stranger = await staffMember(migrator, 'customer', { name: 'Maya Chen' });
    await expect(
      cart.quoteCart(
        stranger.actor,
        { lines: [{ key: 'a', menuItemId: dishes[0]!.id, quantity: 1 }], creditId: credit.id },
        { ip: '203.0.113.9' },
      ),
    ).rejects.toThrow(/isn't available/);
  });

  it('lists her credits biggest first and words a used, held or expired one (S5.2, S5.6, R3, R6, R7)', async () => {
    const big = await creditFor(900);
    const small = await creditFor(300);
    const used = await creditFor(400);
    const held = await creditFor(500);
    const expired = await creditFor(200);
    const spent = await order(priya.userId, luis);
    await migrator.couponRedemption.create({
      data: {
        couponId: used.id,
        userId: priya.userId,
        orderId: spent.id,
        status: 'REDEEMED',
        discountCents: 400,
      },
    });
    await migrator.coupon.update({ where: { id: used.id }, data: { usedCount: 1 } });
    const unpaid = await migrator.order.create({
      data: {
        number: await fixtureOrderNumber(migrator, 7_000_000),
        userId: priya.userId,
        status: 'PENDING_PAYMENT',
        paymentMethod: 'CARD',
        paymentStatus: 'UNPAID',
        contactName: 'Priya Shah',
        contactPhone: '+16175550101',
        addressText: '1 Faneuil Hall Square, Boston, MA 02109',
        addressLat: 42.3601,
        addressLng: -71.0549,
        distanceKm: 1.3,
        subtotalCents: 1299,
        deliveryFeeCents: 264,
        taxCents: 91,
        taxRateBps: 700,
        totalCents: 1654,
        expiresAt: new Date(Date.now() + 15 * 60_000),
      },
      select: { id: true, number: true, expiresAt: true },
    });
    await migrator.couponRedemption.create({
      data: {
        couponId: held.id,
        userId: priya.userId,
        orderId: unpaid.id,
        status: 'RESERVED',
        discountCents: 500,
      },
    });
    await migrator.$executeRaw`
      UPDATE coupons SET ends_at = app_store_day_start(app_store_date(app_now())) WHERE id = ${expired.id}::uuid`;
    const quoteWith = (creditId?: string) =>
      cart.quoteCart(
        priya.actor,
        {
          lines: [{ key: 'a', menuItemId: dishes[0]!.id, quantity: 1 }],
          ...(creditId && { creditId }),
          delivery: { kind: 'none' },
        },
        { ip: '203.0.113.9' },
      );

    const plain = await quoteWith();
    const mine = plain.credits.filter((row) =>
      [big.id, small.id, used.id, held.id, expired.id].includes(row.id),
    );
    expect(mine.map((row) => row.id)).toEqual([big.id, held.id, small.id]);
    expect(mine[0]).toMatchObject({
      cents: 900,
      wouldSaveCents: Math.min(900, dishes[0]!.priceCents),
      hold: null,
    });
    expect(mine[1]?.hold).toEqual({
      orderNumber: unpaid.number,
      freesAt: unpaid.expiresAt!.toISOString(),
    });
    expect(JSON.stringify(plain.credits)).not.toContain('CREDIT-');

    const applied = await quoteWith(big.id);
    const source = await migrator.order.findFirstOrThrow({
      where: { creditsIssued: { some: { id: big.id } } },
      select: { number: true },
    });
    expect(applied.promo?.credit).toEqual({
      creditId: big.id,
      cents: 900,
      sourceOrderNumber: source.number,
      leftoverCents: 900 > dishes[0]!.priceCents ? 900 - dishes[0]!.priceCents : null,
    });

    expect((await quoteWith(used.id)).promo).toMatchObject({
      status: 'refused',
      code: '',
      credit: null,
      message: `You've already used this store credit on order ${spent.number}.`,
    });
    expect((await quoteWith(held.id)).promo?.message).toBe(
      `Your $5.00 store credit is on hold for your unpaid order ${unpaid.number}. It frees up if that order isn't paid within 15 minutes.`,
    );
    const ended = await migrator.coupon.findUniqueOrThrow({
      where: { id: expired.id },
      select: { endsAt: true },
    });
    const lastDay = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      month: 'short',
      day: 'numeric',
    }).format(new Date(ended.endsAt!.getTime() - 1));
    expect((await quoteWith(expired.id)).promo?.message).toBe(
      `Your $2.00 store credit expired on ${lastDay}, so it can't be used.`,
    );
    await expect(
      cart.quoteCart(
        priya.actor,
        {
          lines: [{ key: 'a', menuItemId: dishes[0]!.id, quantity: 1 }],
          creditId: big.id,
          code: 'KBBQ5',
        },
        { ip: '203.0.113.9' },
      ),
    ).rejects.toThrow(/not both/);
  });

  it('spends a credit on a cash order: receipt, timelines and a release (M6, Q7.2, S5.5)', async () => {
    const who = await customer(migrator, { tag: 'credit' });
    const actor = { kind: 'user', userId: who.userId, role: 'customer', isDemo: false } as const;
    const source = await order(who.userId, luis);
    const credit = await migrator.coupon.create({
      data: {
        id: uuid(),
        code: `CREDIT-TEST-${String(Date.now()).slice(-4).replaceAll(/[01]/g, '7')}-XYZW`,
        description: 'Store credit',
        type: 'FIXED',
        value: 800,
        usageLimit: 1,
        perUserLimit: 1,
        ownerUserId: who.userId,
        isStoreCredit: true,
        endsAt: new Date(Date.now() + 300 * 86_400_000),
        sourceOrderId: source.id,
      },
      select: { id: true, code: true },
    });
    const dish = await dishIds(migrator);
    const lines = cartA(dish);
    const quote = await cart.quoteCart(
      actor,
      { lines, creditId: credit.id, tip: { kind: 'none' }, method: 'cash' },
      { ip: who.browser.ip },
    );
    expect(quote.promo?.credit).toMatchObject({ creditId: credit.id, cents: 800 });
    const placed = await orders.placeOrder(
      actor,
      press(who, dish, { lines, creditId: credit.id, expectedTotalCents: quote.totalCents }),
      { ip: who.browser.ip },
    );
    if (placed.kind !== 'placed') throw new Error('the cash order was not placed');
    const row = await migrator.order.findUniqueOrThrow({
      where: { id: placed.orderId },
      select: { promoCode: true, couponId: true },
    });
    expect(row).toEqual({ promoCode: null, couponId: credit.id });
    const used = await migrator.orderEvent.findFirstOrThrow({
      where: { orderId: placed.orderId, type: 'credit-used' },
      select: { data: true },
    });
    expect(used.data).toMatchObject({ cents: 800, sourceOrderNumber: source.number });

    const loaded = await orderViews.loadOrderViewAsSystem(placed.orderId);
    expect(loaded?.view.breakdown.promo).toEqual({
      code: '',
      foodDiscountCents: 800,
      freeDelivery: false,
      credit: { sourceOrderNumber: source.number },
    });
    expect(loaded?.view.timeline.find((entry) => entry.kind === 'creditUsed')?.amountCents).toBe(
      800,
    );
    expect(JSON.stringify(loaded?.view)).not.toContain(credit.code);
    expect(loaded?.view.creditReleased).toBeNull();
    await migrator.couponRedemption.update({
      where: { orderId: placed.orderId },
      data: { status: 'RELEASED' },
    });
    expect((await orderViews.loadOrderViewAsSystem(placed.orderId))?.view.creditReleased).toEqual({
      cents: 800,
    });
  });

  it("tells a cancelled order's store credit by its amount, never its code (S5.5, S3.3)", async () => {
    const who = await customer(migrator, { tag: 'credit-back' });
    const actor = { kind: 'user', userId: who.userId, role: 'customer', isDemo: false } as const;
    const source = await order(who.userId, luis);
    const credit = await migrator.coupon.create({
      data: {
        id: uuid(),
        code: `CREDIT-BACK-${String(Date.now()).slice(-4).replaceAll(/[01]/g, '7')}-QRST`,
        description: 'Store credit',
        type: 'FIXED',
        value: 1760,
        usageLimit: 1,
        perUserLimit: 1,
        ownerUserId: who.userId,
        isStoreCredit: true,
        endsAt: new Date(Date.now() + 300 * 86_400_000),
        sourceOrderId: source.id,
      },
      select: { id: true, code: true },
    });
    const dish = await dishIds(migrator);
    const lines = cartA(dish);
    const quote = await cart.quoteCart(
      actor,
      { lines, creditId: credit.id, tip: { kind: 'none' }, method: 'cash' },
      { ip: who.browser.ip },
    );
    const placed = await orders.placeOrder(
      actor,
      press(who, dish, { lines, creditId: credit.id, expectedTotalCents: quote.totalCents }),
      { ip: who.browser.ip },
    );
    if (placed.kind !== 'placed') throw new Error('the cash order was not placed');
    const { version } = await migrator.order.findUniqueOrThrow({
      where: { id: placed.orderId },
      select: { version: true },
    });

    const cancelled = await call(morgan, () =>
      boardActions.staffCancelOrderAction({
        orderId: placed.orderId,
        expectedVersion: version,
        reason: 'customer-asked',
      }),
    );
    expect(cancelled?.data?.status).toBe('CANCELLED');
    expect(JSON.stringify(cancelled)).not.toContain(credit.code);
    const event = await migrator.orderEvent.findFirstOrThrow({
      where: { orderId: placed.orderId, type: 'cancelled' },
      select: { data: true },
    });
    expect(event.data).toMatchObject({ codeReleased: null, creditReleasedCents: 1760 });

    // Her order page and the email's notice: the amount, never the code.
    const loaded = await orderViews.loadOrderViewAsSystem(placed.orderId);
    expect(loaded?.view.progress.cancellation).toMatchObject({
      codeReleased: null,
      creditReleasedCents: 1760,
    });
    expect(JSON.stringify(loaded?.view)).not.toContain(credit.code);
    const notices = await migrator.notification.findMany({
      where: { userId: who.userId },
      select: { title: true, body: true },
    });
    expect(JSON.stringify(notices)).not.toContain(credit.code);
  });

  it('puts the request and its decision on the staff timeline, with the case and who decided (Q7.2)', async () => {
    const credit = await creditFor(500);
    const found = await migrator.supportCase.findFirstOrThrow({
      where: { id: credit.refundCaseId! },
      select: { orderId: true, number: true },
    });
    const detail = await call(morgan, () => board.getStaffOrderDetail(morgan.actor, found.orderId));
    const entries = (detail?.timeline ?? []).filter((entry) => entry.type === 'support');
    // credit-issued and refund-approved share the decision's instant, so their order is open.
    expect(
      entries.map((entry) => (entry.type === 'support' ? entry.event : '')).toSorted(),
    ).toEqual(['credit-issued', 'help-requested', 'refund-approved']);
    const eventOf = (name: string) =>
      entries.find((entry) => entry.type === 'support' && entry.event === name);
    expect(eventOf('help-requested')).toMatchObject({
      by: { kind: 'customer' },
      caseNumber: Number(found.number),
    });
    expect(eventOf('refund-approved')).toMatchObject({
      cents: 500,
      to: 'credit',
      by: { kind: 'staff', name: 'Morgan Diaz', role: 'support' },
    });
    const view = await orderViews.loadOrderViewAsSystem(found.orderId);
    expect(
      view?.view.timeline
        .filter((entry) => ['helpRequested', 'creditIssued', 'refundApproved'].includes(entry.kind))
        .map((entry) => entry.kind)
        // Events at one instant (a frozen test clock) keep no order between them.
        .toSorted(),
    ).toEqual(['creditIssued', 'helpRequested']);
  });

  it('issues the leftover once when the order it paid for is delivered (M6.3)', async () => {
    const credit = await creditFor(800);
    const spent = await order(priya.userId, luis);
    await migrator.couponRedemption.create({
      data: {
        couponId: credit.id,
        userId: priya.userId,
        orderId: spent.id,
        status: 'REDEEMED',
        discountCents: 699,
      },
    });
    await migrator.coupon.update({ where: { id: credit.id }, data: { usedCount: 1 } });
    expect(await background.issueLeftover(spent.id)).toBe('issued');
    expect(await background.issueLeftover(spent.id)).toBe('none');
    const leftover = await migrator.coupon.findFirstOrThrow({
      where: { leftoverOfOrderId: spent.id },
    });
    expect(leftover).toMatchObject({
      value: 101,
      parentCouponId: credit.id,
      ownerUserId: priya.userId,
      endsAt: credit.endsAt,
    });
    const mine = await call(priya, () => actions.listMyCreditsAction({}));
    expect(mine?.data?.available.find((row) => row.id === leftover.id)?.parent).toEqual({
      cents: 800,
    });
  });
});

describe('the no-reply clock, deletion and retention (A74.4, U21, G4)', () => {
  it('reminds once at 24 hours and closes at 48 without a reply', async () => {
    const delivered = await order(priya.userId, luis);
    await call(priya, () =>
      actions.requestHelpAction({
        kind: 'food',
        orderId: delivered.id,
        idempotencyKey: uuid(),
        dishes: [{ orderItemId: delivered.itemId, count: 1, problem: 'damaged' }],
      }),
    );
    const found = await migrator.supportCase.findFirstOrThrow({ where: { orderId: delivered.id } });
    await call(morgan, () =>
      staffActions.askCustomerAction({
        caseId: found.id,
        caseVersion: found.version,
        question: 'Could you send a photo of the label?',
      }),
    );
    const question = await migrator.caseMessage.findFirstOrThrow({
      where: { caseId: found.id, isQuestion: true },
    });
    const askedAt = question.createdAt.toISOString();
    const emailsBefore = mocks.sendEmail.mock.calls.length;
    expect(await background.remindNoReply(found.id, askedAt)).toBe('remind');
    expect(await background.remindNoReply(found.id, askedAt)).toBe('none');
    expect(mocks.sendEmail.mock.calls.length - emailsBefore).toBe(1);
    expect(await background.closeNoReply(found.id, askedAt)).toBe('closed');
    expect((await migrator.supportCase.findUniqueOrThrow({ where: { id: found.id } })).status).toBe(
      'CLOSED_NO_REPLY',
    );
  });

  it('withdraws open requests and removes unspent credit when the customer deletes her account (U21)', async () => {
    const leaving = await staffMember(migrator, 'customer', { name: 'Leaving Customer' });
    const delivered = await order(leaving.userId, luis);
    await call(leaving, () =>
      actions.requestHelpAction({
        kind: 'late',
        orderId: delivered.id,
        idempotencyKey: uuid(),
        note: 'It came very late.',
        uploadIds: [],
      }),
    );
    const warned = await call(leaving, () => actions.deletionWarningsAction({}));
    expect(warned?.data).toEqual({
      creditCents: 0,
      openRequests: 1,
      words: 'You have an open request. Deleting your account removes it.',
    });
    const rows = await runAs(leaving.actor, (ctx) => supportAccount.eraseSupportIn(ctx));
    expect(rows).toEqual([]);
    const found = await migrator.supportCase.findFirstOrThrow({ where: { orderId: delivered.id } });
    expect(found).toMatchObject({
      status: 'WITHDRAWN',
      outcome: 'account-deleted',
      customerId: null,
    });
    expect(
      (await migrator.refundRequest.findUniqueOrThrow({ where: { caseId: found.id } })).note,
    ).toBeNull();
  });

  it('marks photos deleted 180 days after a case closes and keeps the count (G4.1)', async () => {
    const delivered = await order(priya.userId, luis);
    await call(priya, () =>
      actions.requestHelpAction({
        kind: 'late',
        orderId: delivered.id,
        idempotencyKey: uuid(),
        uploadIds: [],
      }),
    );
    const found = await migrator.supportCase.findFirstOrThrow({ where: { orderId: delivered.id } });
    const upload = await migrator.upload.create({
      data: {
        key: `refund-photo/${uuid()}.webp`,
        bucket: 'PRIVATE',
        purpose: 'REFUND_PHOTO',
        status: 'READY',
        ownerId: priya.userId,
        contentType: 'image/webp',
        sizeBytes: 10,
      },
    });
    await migrator.casePhoto.create({
      data: { caseId: found.id, uploadId: upload.id, ownerKind: 'customer', addedAt: new Date() },
    });
    await migrator.$executeRaw`UPDATE support_cases SET status = 'WITHDRAWN', closed_at = now() - interval '181 days' WHERE id = ${found.id}::uuid`;
    const removed = await runAsSystem('test', (ctx) => repo.photoRetention(ctx, 180));
    expect(removed.map((row) => row.upload_id)).toContain(upload.id);
    expect((await migrator.upload.findUniqueOrThrow({ where: { id: upload.id } })).status).toBe(
      'DELETED',
    );
    expect(
      (await migrator.supportCase.findUniqueOrThrow({ where: { id: found.id } })).photosDeletedAt,
    ).not.toBeNull();
  });
});
