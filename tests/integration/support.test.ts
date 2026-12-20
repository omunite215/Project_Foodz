import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { db } from '@/server/db/client';
import { type Actor, runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { supportQueueInput } from '@/server/modules/support/schema';
import { setPaymentGatewayForTests } from '@/server/payments/stripe';
import { seedCatalog } from '../../prisma/seeding';
import { FakeStripe } from '../support/fake-stripe';
import { asBrowser, nextHeaders } from './support/browser';
import { openAllDay, restoreHours } from './support/checkout';
import { approvedPartner, quietDispatch, type TestPartner } from './support/dispatch';
import { signedInAgo, type StaffMember, staffMember } from './support/staff';
import { fixtureOrderNumber } from './support/order-number';
import { seededDishOnMenu } from './support/seeded-dishes';

/*
 * F10 against the real database (contract §1–§7): who reads what, filing once, the window, the
 * decision's money (credit, a card refund once, a failure, a retry, credit instead), the cap and
 * the code step, races, a dispute's hold, courier reports and warnings, order help closing when
 * the order moves on, and store credit that nothing but the decision functions can write.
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

const actions = await import('@/server/modules/support/actions');
const staffActions = await import('@/server/modules/support/staff-actions');
const refunds = await import('@/server/modules/support/refunds');
const orders = await import('@/server/modules/orders/service');
const repo = await import('@/server/modules/support/repo');
const paymentSync = await import('@/server/modules/orders/payment-sync');
const users = await import('@/server/modules/users/actions');

let migrator: PrismaClient;
let fake: FakeStripe;
let priya: StaffMember;
let maya: StaffMember;
let dana: StaffMember;
let morgan: StaffMember;
let noor: StaffMember;
let daniel: StaffMember;
let alex: StaffMember;
let taylor: StaffMember;
let demoAdmin: StaffMember;
let luis: TestPartner;
let diego: TestPartner;
let dishes: { id: string }[];

const GIMBAP = 1299;
const PAD_THAI = 2199;
let counter = 0;

/** Cart A (2 × Gimbap, 1 × Pad Thai, $5.00 tip) delivered `minutesAgo` ago by `courier`. */
async function deliveredOrder(
  userId: string,
  options: {
    card?: boolean;
    minutesAgo?: number;
    courier?: TestPartner;
    status?: 'DELIVERED' | 'PREPARING' | 'PICKED_UP';
    /** A bigger total than the cart's (the $100.00 limit), set before the courier's ledger is written. */
    totalCents?: number;
  } = {},
) {
  counter += 1;
  const status = options.status ?? 'DELIVERED';
  const deliveredAt =
    status === 'DELIVERED' ? new Date(Date.now() - (options.minutesAgo ?? 30) * 60_000) : null;
  const placedAt = new Date(Date.now() - ((options.minutesAgo ?? 30) + 40) * 60_000);
  let paymentIntentId: string | null = null;
  if (options.card) {
    const intent = await fake.createIntent({
      amountCents: 5897,
      orderId: uuid(),
      orderNumber: 'x',
      instance: 'test',
      saveCard: false,
      idempotencyKey: uuid(),
    });
    const stored = fake.intents.get(intent.id);
    if (stored) {
      stored.status = 'succeeded';
      stored.amountReceivedCents = 5897;
    }
    paymentIntentId = intent.id;
  }
  const order = await migrator.order.create({
    data: {
      number: await fixtureOrderNumber(migrator, 7_000_000),
      userId,
      status,
      paymentMethod: options.card ? 'CARD' : 'CASH',
      paymentStatus: options.card || status === 'DELIVERED' ? 'PAID' : 'UNPAID',
      contactName: 'Priya Shah',
      contactPhone: '+16175550101',
      addressText: '1 Faneuil Hall Square, Boston, MA 02109',
      addressLat: 42.3601,
      addressLng: -71.0549,
      distanceKm: 1.3,
      subtotalCents: 4797,
      deliveryFeeCents: 264,
      taxCents: 336,
      taxRateBps: 700,
      tipCents: 500,
      totalCents: options.totalCents ?? 5897,
      placedAt,
      arrivalFromMinutes: 25,
      arrivalToMinutes: 35,
      pickedUpAt: status === 'PREPARING' ? null : new Date(placedAt.getTime() + 20 * 60_000),
      deliveredAt,
      stripePaymentIntentId: paymentIntentId,
      cardBrand: options.card ? 'visa' : null,
      cardLast4: options.card ? '4242' : null,
      items: {
        create: [
          {
            menuItemId: dishes[0]!.id,
            title: 'Gimbap',
            unitPriceCents: GIMBAP,
            quantity: 2,
            flavors: [],
          },
          {
            menuItemId: dishes[1]!.id,
            title: 'Pad Thai',
            unitPriceCents: PAD_THAI,
            quantity: 1,
            flavors: [],
          },
        ],
      },
    },
    select: {
      id: true,
      number: true,
      items: { select: { id: true, title: true }, orderBy: { title: 'asc' } },
    },
  });
  const courier = options.courier ?? luis;
  const delivery = await migrator.delivery.create({
    data: {
      orderId: order.id,
      status: status === 'DELIVERED' || status === 'PICKED_UP' ? 'PICKED_UP' : 'ASSIGNED',
      partnerId: courier.partnerId,
      partnerFeeCents: 764,
      tipCents: 500,
    },
    select: { id: true },
  });
  // Delivered as the app does it, so F9's ledger trigger writes the courier's entries.
  if (status === 'DELIVERED' && deliveredAt) {
    await migrator.$executeRaw`
      UPDATE deliveries SET status = 'DELIVERED', delivered_at = ${deliveredAt}::timestamp(3),
        ended_at = ${deliveredAt}::timestamp(3), handover_how = 'code'
      WHERE id = ${delivery.id}::uuid`;
  }
  const gimbap = order.items.find((item) => item.title === 'Gimbap')!.id;
  const padThai = order.items.find((item) => item.title === 'Pad Thai')!.id;
  return { id: order.id, number: order.number, gimbap, padThai };
}

const as = (member: StaffMember) => member.actor as Actor;
const call = <T>(member: StaffMember, work: () => Promise<T>) => asBrowser(member.browser, work);

async function fileFood(
  member: StaffMember,
  order: Awaited<ReturnType<typeof deliveredOrder>>,
  key = uuid(),
) {
  return call(member, () =>
    actions.requestHelpAction({
      kind: 'food',
      orderId: order.id,
      idempotencyKey: key,
      dishes: [
        { orderItemId: order.gimbap, count: 1, problem: 'missing' },
        { orderItemId: order.padThai, count: 1, problem: 'cold' },
      ],
    }),
  );
}

async function caseOf(orderId: string) {
  return migrator.supportCase.findFirstOrThrow({
    where: { orderId },
    orderBy: { sentAt: 'desc' },
    select: { id: true, version: true, status: true, moneyState: true, kind: true },
  });
}

async function linesOf(caseId: string) {
  return migrator.refundRequestLine.findMany({
    where: { caseId },
    orderBy: { lineNo: 'asc' },
    select: { id: true, figureCents: true },
  });
}

/** A card refund on the whole order (`cents`) that Stripe refuses at once. */
async function failedCardRefund() {
  const order = await deliveredOrder(priya.userId, { card: true });
  await call(priya, () =>
    actions.requestHelpAction({
      kind: 'never-arrived',
      orderId: order.id,
      idempotencyKey: uuid(),
    }),
  );
  const found = await caseOf(order.id);
  const [whole] = await linesOf(found.id);
  await call(morgan, () =>
    staffActions.decideRefundAction({
      caseId: found.id,
      caseVersion: found.version,
      idempotencyKey: uuid(),
      expectedRefundableCents: 5897,
      lines: [{ lineId: whole!.id, choice: 'all' }],
    }),
  );
  const [row] = await migrator.refundPayment.findMany({ where: { orderId: order.id } });
  fake.refundBehaviour = 'fail-now';
  await refunds.processCaseRefund(row!.id);
  fake.refundBehaviour = 'succeed';
  expect((await caseOf(order.id)).moneyState).toBe('failed');
  return { order, caseId: found.id, cents: row!.amountCents };
}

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
    select: { id: true },
  });
  priya = await staffMember(migrator, 'customer', { name: 'Priya Shah' });
  maya = await staffMember(migrator, 'customer', { name: 'Maya Chen' });
  dana = await staffMember(migrator, 'customer', { name: 'Dana Demo', demo: true });
  morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
  noor = await staffMember(migrator, 'support', { name: 'Noor Rahman' });
  daniel = await staffMember(migrator, 'admin', { name: 'Daniel Admin' });
  alex = await staffMember(migrator, 'kitchen', { name: 'Alex Kim' });
  taylor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
  luis = await approvedPartner(migrator, 'Luis Moreno');
  diego = await approvedPartner(migrator, 'Diego Alvarez');
}, 240_000);

beforeEach(async () => {
  const { resetRateLimit } = await import('@/server/security/rate-limit');
  for (const member of [priya, maya, dana]) {
    for (const policy of ['help.request', 'help.message', 'report.courier'] as const) {
      await resetRateLimit(policy, `user:${member.userId}`);
    }
  }
  await quietDispatch(migrator);
  fake = new FakeStripe();
  setPaymentGatewayForTests(fake);
  mocks.send.mockClear();
  mocks.publish.mockClear();
});

afterAll(async () => {
  setPaymentGatewayForTests(undefined);
  await restoreHours(migrator);
  await migrator.$disconnect();
});

describe('row-level security and grants (Q4)', () => {
  it('lets the app role write nothing directly; every write is a database function', async () => {
    const order = await deliveredOrder(priya.userId);
    await fileFood(priya, order);
    const found = await caseOf(order.id);
    await expect(
      runAs(
        as(morgan),
        (ctx) =>
          db(ctx)
            .$executeRaw`UPDATE support_cases SET status = 'APPROVED' WHERE id = ${found.id}::uuid`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      runAs(
        as(priya),
        (ctx) => db(ctx).$executeRaw`DELETE FROM case_messages WHERE case_id = ${found.id}::uuid`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      runAs(
        as(morgan),
        (ctx) =>
          db(ctx)
            .$executeRaw`INSERT INTO refund_payments (order_id, kind, amount_cents, idempotency_key, created_at)
          VALUES (${order.id}::uuid, 'auto-retry', 100, ${uuid()}, now())`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('shows a case to its customer and real support only', async () => {
    const order = await deliveredOrder(priya.userId);
    await fileFood(priya, order);
    const seen = (who: StaffMember) =>
      runAs(as(who), (ctx) => db(ctx).supportCase.count({ where: { orderId: order.id } }));
    expect(await seen(priya)).toBe(1);
    expect(await seen(maya)).toBe(0);
    expect(await seen(morgan)).toBe(1);
    expect(await seen(alex)).toBe(0);
    expect(await seen(taylor)).toBe(0);
    expect(await seen(demoAdmin)).toBe(0);
    const lines = (who: StaffMember) =>
      runAs(as(who), (ctx) =>
        db(ctx).refundRequestLine.count({ where: { supportCase: { orderId: order.id } } }),
      );
    expect(await lines(maya)).toBe(0);
    expect(await lines(priya)).toBe(2);
    const staffSide = (who: StaffMember) =>
      runAs(as(who), (ctx) =>
        db(ctx).caseEvent.count({ where: { supportCase: { orderId: order.id } } }),
      );
    expect(await staffSide(priya)).toBe(0);
    expect(await staffSide(morgan)).toBeGreaterThan(0);
  });

  it('never lets a courier read a report about him', async () => {
    const order = await deliveredOrder(priya.userId, { courier: diego });
    const sent = await call(priya, () =>
      actions.reportCourierAction({
        orderId: order.id,
        idempotencyKey: uuid(),
        category: 'EXTRA_MONEY',
        description: 'He asked for $5 more because of the stairs.',
        uploadIds: [],
      }),
    );
    expect(sent?.data?.state).toBe('sent');
    const asDiego: Actor = { kind: 'user', userId: diego.userId, role: 'partner', isDemo: false };
    expect(
      await runAs(asDiego, (ctx) => db(ctx).partnerReport.count({ where: { orderId: order.id } })),
    ).toBe(0);
    expect(
      await runAs(asDiego, (ctx) => db(ctx).supportCase.count({ where: { orderId: order.id } })),
    ).toBe(0);
    expect(
      await runAs(as(priya), (ctx) => db(ctx).supportCase.count({ where: { orderId: order.id } })),
    ).toBe(0);
    expect(
      await runAs(as(priya), (ctx) =>
        db(ctx).partnerReport.count({ where: { orderId: order.id } }),
      ),
    ).toBe(1);
  });
});

describe('filing a request (S2, S8)', () => {
  it('works the figures on the server and files once per form key (S2.5, S2.8)', async () => {
    const order = await deliveredOrder(priya.userId);
    const quote = await call(priya, () =>
      actions.quoteHelpAction({
        kind: 'food',
        orderId: order.id,
        dishes: [
          { orderItemId: order.gimbap, count: 1, problem: 'missing' },
          { orderItemId: order.padThai, count: 1, problem: 'cold' },
        ],
      }),
    );
    expect(quote?.data?.lines.map((line) => line.cents)).toEqual([1390, 2353]);
    expect(quote?.data?.totalWords).toBe('Up to $37.43 back as Foodz credit');
    const key = uuid();
    const first = await fileFood(priya, order, key);
    expect(first?.data?.state).toBe('sent');
    const again = await fileFood(priya, order, key);
    expect(again?.data?.caseId).toBe(first?.data?.caseId);
    const other = await fileFood(priya, order);
    expect(other?.serverError?.code).toBe('HELP_ALREADY_REQUESTED');
    expect(await migrator.supportCase.count({ where: { orderId: order.id } })).toBe(1);
    const view = await orders.getOrderView(priya.actor, order.id);
    expect(view?.progress.help?.request?.asked.map((line) => line.words)).toEqual([
      'Gimbap · 1 missing',
      'Pad Thai · cold',
    ]);
  });

  it('refuses after 24 hours, another customer, staff, and a dish not on the order', async () => {
    const late = await deliveredOrder(priya.userId, { minutesAgo: 24 * 60 + 5 });
    expect((await fileFood(priya, late))?.serverError?.code).toBe('HELP_WINDOW_CLOSED');
    const order = await deliveredOrder(priya.userId);
    expect((await fileFood(maya, order))?.serverError?.code).toBe('NOT_FOUND');
    expect((await fileFood(morgan, order))?.serverError?.code).toBe('NOT_A_CUSTOMER');
    const edited = await call(priya, () =>
      actions.requestHelpAction({
        kind: 'food',
        orderId: order.id,
        idempotencyKey: uuid(),
        dishes: [{ orderItemId: uuid(), count: 1, problem: 'missing' }],
      }),
    );
    expect(edited?.serverError?.code).toBe('INVALID_INPUT');
    expect(await migrator.supportCase.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('turns notes off for the demo customer', async () => {
    const order = await deliveredOrder(dana.userId);
    const refused = await call(dana, () =>
      actions.requestHelpAction({
        kind: 'late',
        orderId: order.id,
        idempotencyKey: uuid(),
        note: 'cold',
        uploadIds: [],
      }),
    );
    expect(refused?.serverError?.code).toBe('INVALID_INPUT');
  });
});

describe('deciding a refund (A73, M2, M3, M5)', () => {
  it('approves part as store credit on a cash order (1042: $25.67)', async () => {
    const order = await deliveredOrder(priya.userId);
    await fileFood(priya, order);
    const found = await caseOf(order.id);
    const [gimbap, padThai] = await linesOf(found.id);
    const decided = await call(morgan, () =>
      staffActions.decideRefundAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        expectedRefundableCents: 5897,
        lines: [
          { lineId: gimbap!.id, choice: 'all' },
          { lineId: padThai!.id, choice: 'half' },
        ],
        message: { preset: 'cold', text: "We've refunded half of the Pad Thai." },
      }),
    );
    expect(decided?.data).toMatchObject({
      status: 'PART_APPROVED',
      totalCents: 2567,
      route: 'credit',
    });
    const coupon = await migrator.coupon.findFirstOrThrow({ where: { refundCaseId: found.id } });
    expect(coupon).toMatchObject({
      value: 2567,
      isStoreCredit: true,
      ownerUserId: priya.userId,
      usageLimit: 1,
    });
    expect(coupon.code).toMatch(/^CREDIT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(
      (await migrator.order.findUniqueOrThrow({ where: { id: order.id } })).creditedCents,
    ).toBe(2567);
    const view = await orders.getOrderView(priya.actor, order.id);
    expect(view?.progress.help?.request).toMatchObject({
      state: 'partlyApproved',
      lineWords: '$25.67 of $37.43',
    });
    expect(view?.progress.help?.request?.outcome?.lines.map((line) => line.approvedWords)).toEqual([
      '$13.90',
      '$11.77 of $23.53',
    ]);
    const credits = await call(priya, () => actions.listMyCreditsAction({}));
    expect(credits?.data?.available[0]).toMatchObject({
      cents: 2567,
      sourceOrderNumber: order.number,
    });
    expect(JSON.stringify(credits?.data)).not.toContain(coupon.code);
    expect(
      await migrator.auditLog.count({
        where: { action: 'support.refund-approved', targetId: found.id },
      }),
    ).toBe(1);
  });

  it('refunds a card once, whatever is pressed twice (A73.5, M3.2)', async () => {
    const order = await deliveredOrder(maya.userId, { card: true });
    await call(maya, () =>
      actions.requestHelpAction({
        kind: 'food',
        orderId: order.id,
        idempotencyKey: uuid(),
        dishes: [{ orderItemId: order.padThai, count: 1, problem: 'wrong' }],
      }),
    );
    const found = await caseOf(order.id);
    const [padThai] = await linesOf(found.id);
    const key = uuid();
    const input = {
      caseId: found.id,
      caseVersion: found.version,
      idempotencyKey: key,
      expectedRefundableCents: 5897,
      lines: [{ lineId: padThai!.id, choice: 'all' as const }],
    };
    const [one, two] = await Promise.all([
      call(morgan, () => staffActions.decideRefundAction(input)),
      call(morgan, () => staffActions.decideRefundAction(input)),
    ]);
    expect([one?.data?.route, two?.data?.route].filter(Boolean)).toContain('card');
    const rows = await migrator.refundPayment.findMany({ where: { orderId: order.id } });
    expect(rows).toHaveLength(1);
    await refunds.processCaseRefund(rows[0]!.id);
    await refunds.processCaseRefund(rows[0]!.id);
    expect(fake.refunds).toHaveLength(1);
    expect(fake.refunds[0]!.amountCents).toBe(2353);
    const settled = await migrator.refundPayment.findUniqueOrThrow({ where: { id: rows[0]!.id } });
    expect(settled.status).toBe('SUCCEEDED');
    const order2 = await migrator.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(order2).toMatchObject({ refundedCents: 2353, paymentStatus: 'PARTIALLY_REFUNDED' });
    expect((await caseOf(order.id)).moneyState).toBe('refunded');
  });

  it('handles a refund that fails later: retry with a new key, or credit instead (A77, M4.2)', async () => {
    const order = await deliveredOrder(priya.userId, { card: true });
    await call(priya, () =>
      actions.requestHelpAction({
        kind: 'food',
        orderId: order.id,
        idempotencyKey: uuid(),
        dishes: [{ orderItemId: order.gimbap, count: 1, problem: 'missing' }],
      }),
    );
    const found = await caseOf(order.id);
    const [gimbap] = await linesOf(found.id);
    await call(morgan, () =>
      staffActions.decideRefundAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        expectedRefundableCents: 5897,
        lines: [{ lineId: gimbap!.id, choice: 'all' }],
      }),
    );
    const [row] = await migrator.refundPayment.findMany({ where: { orderId: order.id } });
    await refunds.processCaseRefund(row!.id);
    const refundId = fake.refunds[0]!.id;
    fake.failRefund(refundId);
    await refunds.applyRefundObject({
      id: refundId,
      status: 'failed',
      refundPaymentId: row!.id,
      failureCode: 'expired_or_canceled_card',
      paymentIntentId: fake.refunds[0]!.paymentIntentId,
    });
    expect((await caseOf(order.id)).moneyState).toBe('failed');
    expect(
      (await migrator.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents,
    ).toBe(0);
    const view = await orders.getOrderView(priya.actor, order.id);
    expect(view?.progress.help?.request?.state).toBe('refundDelayed');
    expect(view?.progress.help?.request?.lineWords).not.toMatch(/fail/i);

    const failed = await caseOf(order.id);
    const retried = await call(morgan, () =>
      staffActions.retryRefundAction({ caseId: found.id, caseVersion: failed.version }),
    );
    expect(retried?.data?.caseId).toBe(found.id);
    const attempts = await migrator.refundPayment.findMany({
      where: { caseId: found.id },
      orderBy: { attempt: 'asc' },
    });
    expect(attempts.map((attempt) => [attempt.attempt, attempt.status])).toEqual([
      [1, 'FAILED'],
      [2, 'PENDING'],
    ]);
    expect(attempts[1]!.idempotencyKey).toBe(`refund-${order.id}-case-${found.id}-retry-1`);
    fake.refundBehaviour = 'fail-now';
    await refunds.processCaseRefund(attempts[1]!.id);
    expect((await caseOf(order.id)).moneyState).toBe('failed');
    const again = await caseOf(order.id);
    const instead = await call(morgan, () =>
      staffActions.creditInsteadAction({ caseId: found.id, caseVersion: again.version }),
    );
    expect(instead?.data?.caseId).toBe(found.id);
    expect(
      (await migrator.coupon.findFirstOrThrow({ where: { refundCaseId: found.id } })).value,
    ).toBe(1390);
    const after = await orders.getOrderView(priya.actor, order.id);
    expect(after?.progress.help?.request?.state).toBe('creditInstead');
    // Gate S1 (b): the card refund is never sent as well once credit was given instead.
    const credited = await caseOf(order.id);
    const retriedAfter = await call(morgan, () =>
      staffActions.retryRefundAction({ caseId: found.id, caseVersion: credited.version }),
    );
    expect(retriedAfter?.serverError).toMatchObject({
      code: 'HELP_NOT_OFFERED',
      details: { why: 'credit-given' },
    });
    expect(await migrator.refundPayment.count({ where: { caseId: found.id } })).toBe(2);
  });

  it('refuses credit instead once the failed amount went back another way (gate S1)', async () => {
    const { order, caseId, cents } = await failedCardRefund();
    expect(cents).toBe(5897);
    // The whole $58.97 goes back from the order page while the case shows "Refund failed".
    const phone = await call(daniel, () =>
      staffActions.refundFromOrderAction({
        orderId: order.id,
        idempotencyKey: uuid(),
        expectedRefundableCents: 5897,
        lines: [
          { orderItemId: order.gimbap, count: 2, problem: 'missing', choice: 'all' },
          { orderItemId: order.padThai, count: 1, problem: 'missing', choice: 'all' },
        ],
        added: [
          { kind: 'delivery-fee', cents: 264, reason: 'late' },
          { kind: 'tip', cents: 500, reason: 'courier' },
        ],
        staffNote: 'Customer called; refunded the order by phone.',
      }),
    );
    expect(phone?.serverError).toBeUndefined();
    const failed = await migrator.supportCase.findUniqueOrThrow({
      where: { id: caseId },
      select: { version: true },
    });
    const instead = await call(morgan, () =>
      staffActions.creditInsteadAction({ caseId, caseVersion: failed.version }),
    );
    expect(instead?.serverError).toMatchObject({
      code: 'MONEY_CHANGED',
      details: { refundableNowCents: 0 },
    });
    expect(await migrator.coupon.count({ where: { refundCaseId: caseId } })).toBe(0);
  });

  it('refuses credit instead on a disputed payment (gate S1, T15)', async () => {
    const { order, caseId } = await failedCardRefund();
    await migrator.order.update({ where: { id: order.id }, data: { disputeStatus: 'OPEN' } });
    const failed = await migrator.supportCase.findUniqueOrThrow({
      where: { id: caseId },
      select: { version: true },
    });
    const instead = await call(morgan, () =>
      staffActions.creditInsteadAction({ caseId, caseVersion: failed.version }),
    );
    expect(instead?.serverError?.code).toBe('ORDER_DISPUTED');
    expect(await migrator.coupon.count({ where: { refundCaseId: caseId } })).toBe(0);
  });

  it("settles a refund event only for the order's own payment (gate S6)", async () => {
    const { order, caseId } = await failedCardRefund();
    const retried = await call(morgan, async () =>
      staffActions.retryRefundAction({
        caseId,
        caseVersion: (await caseOf(order.id)).version,
      }),
    );
    expect(retried?.serverError).toBeUndefined();
    const payment = await migrator.refundPayment.findFirstOrThrow({
      where: { caseId, status: 'PENDING' },
      select: { id: true, status: true },
    });
    expect(payment.status).toBe('PENDING');
    expect(
      await refunds.applyRefundObject({
        id: 're_handmade_1',
        status: 'failed',
        refundPaymentId: payment.id,
        failureCode: 'expired_or_canceled_card',
        paymentIntentId: 'pi_someone_else_1',
      }),
    ).toBe('unknown-order');
    expect(
      (await migrator.refundPayment.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe('PENDING');
  });

  it('keeps SUPPORT under $100.00, asks for a code when stale, and refuses the kitchen and the demo admin', async () => {
    const order = await deliveredOrder(priya.userId, { totalCents: 15_000 });
    await call(priya, () =>
      actions.requestHelpAction({
        kind: 'never-arrived',
        orderId: order.id,
        idempotencyKey: uuid(),
        paidCourier: true,
      }),
    );
    const found = await caseOf(order.id);
    const [whole] = await linesOf(found.id);
    expect(whole!.figureCents).toBe(15_000);
    const input = {
      caseId: found.id,
      caseVersion: found.version,
      idempotencyKey: uuid(),
      expectedRefundableCents: 15_000,
      lines: [{ lineId: whole!.id, choice: 'all' as const }],
    };
    expect(
      (await call(noor, () => staffActions.decideRefundAction(input)))?.serverError?.code,
    ).toBe('LIMIT_SUPPORT_REFUND');
    expect(
      (await call(alex, () => staffActions.decideRefundAction(input)))?.serverError?.code,
    ).toBe('FORBIDDEN');
    expect(
      (await call(demoAdmin, () => staffActions.decideRefundAction(input)))?.serverError?.code,
    ).toBe('DEMO_READ_ONLY');
    await signedInAgo(migrator, daniel.userId, 30);
    expect(
      (await call(daniel, () => staffActions.decideRefundAction(input)))?.serverError?.code,
    ).toBe('STEP_UP_REQUIRED');
    const code = await daniel.code();
    const approved = await call(daniel, () =>
      staffActions.decideRefundAction({ ...input, stepUp: { method: 'totp', code } }),
    );
    expect(approved?.data).toMatchObject({ status: 'APPROVED', totalCents: 15_000 });
  });

  it('lets one of two decisions and a withdrawal win cleanly (Q3, A73.7)', async () => {
    const order = await deliveredOrder(priya.userId);
    await fileFood(priya, order);
    const found = await caseOf(order.id);
    const [gimbap] = await linesOf(found.id);
    // The test browsers share one cookie jar, so the race runs at the database functions, where
    // the locks that decide it live.
    const decision = (code: string) => ({
      outcome: 'approved',
      status: 'APPROVED',
      total: 1390,
      route: 'credit',
      paidCents: 5897,
      externalCents: 0,
      refundKey: `refund-${order.id}-case-${found.id}`,
      credit: { code, endsAt: new Date(Date.now() + 365 * 86_400_000).toISOString() },
      lines: [
        {
          requestLineId: gimbap!.id,
          kind: 'dish',
          orderItemId: order.gimbap,
          choice: 'all',
          figureCents: 1390,
          approvedCents: 1390,
          addedReason: null,
        },
      ],
    });
    const [a, b, c] = await Promise.all([
      runAs(as(morgan), (ctx) =>
        repo.decideRefund(ctx, found.id, uuid(), found.version, decision('CREDIT-AAAA-BBBB-CCC2')),
      ),
      runAs(as(noor), (ctx) =>
        repo.decideRefund(ctx, found.id, uuid(), found.version, decision('CREDIT-AAAA-BBBB-CCC3')),
      ),
      runAs(as(priya), (ctx) => repo.withdrawCase(ctx, found.id, found.version)),
    ]);
    const outcomes = [a.outcome, b.outcome, c.outcome];
    expect(outcomes.filter((outcome) => outcome === 'decided' || outcome === 'done')).toHaveLength(
      1,
    );
    expect(
      outcomes
        .filter((outcome) => outcome !== 'decided' && outcome !== 'done')
        .every((outcome) => outcome === 'changed' || outcome === 'held'),
    ).toBe(true);
    expect(await migrator.coupon.count({ where: { refundCaseId: found.id } })).toBeLessThanOrEqual(
      1,
    );
  });
});

describe('staff names stay with staff (frontend gate S1)', () => {
  it("never names who took or decided a case in a customer's late message or withdrawal", async () => {
    const staffName = /Morgan|Diaz/;

    // A decided case: her message comes back as changed, in Foodz support's words.
    const decidedOrder = await deliveredOrder(priya.userId);
    await fileFood(priya, decidedOrder);
    const decided = await caseOf(decidedOrder.id);
    const [gimbap] = await linesOf(decided.id);
    await call(morgan, () =>
      staffActions.decideRefundAction({
        caseId: decided.id,
        caseVersion: decided.version,
        idempotencyKey: uuid(),
        expectedRefundableCents: 5897,
        lines: [{ lineId: gimbap!.id, choice: 'all' }],
      }),
    );
    const late = await call(priya, () =>
      actions.addHelpMessageAction({
        caseId: decided.id,
        idempotencyKey: uuid(),
        text: 'Is the credit coming?',
        uploadIds: [],
      }),
    );
    expect(late?.serverError?.code).toBe('CASE_CHANGED');
    expect(JSON.stringify(late)).not.toMatch(staffName);
    // The database's own answer to her carries no name either.
    const raw = await runAs(as(priya), (ctx) =>
      repo.addCaseMessage(ctx, {
        caseId: decided.id,
        key: uuid(),
        body: 'Hello?',
        uploadIds: [],
        dueAt: new Date(Date.now() + 3_600_000),
      }),
    );
    expect(raw.outcome).toBe('changed');
    expect(JSON.stringify(raw)).not.toMatch(staffName);

    // In review, withdrawn with the version she loaded before Morgan took it.
    const openOrder = await deliveredOrder(priya.userId);
    await fileFood(priya, openOrder);
    const open = await caseOf(openOrder.id);
    await call(morgan, () =>
      staffActions.takeCaseAction({ caseId: open.id, caseVersion: open.version, takeOver: false }),
    );
    const stale = await call(priya, () =>
      actions.withdrawHelpAction({ caseId: open.id, expectedVersion: open.version }),
    );
    expect(stale?.serverError?.code).toBe('CASE_CHANGED');
    expect(JSON.stringify(stale)).not.toMatch(staffName);
    expect((await caseOf(openOrder.id)).status).toBe('IN_REVIEW');

    // Staff still read who acted.
    const second = await call(noor, () =>
      staffActions.decideRefundAction({
        caseId: decided.id,
        caseVersion: decided.version,
        idempotencyKey: uuid(),
        expectedRefundableCents: 5897,
        lines: [{ lineId: gimbap!.id, choice: 'all' }],
      }),
    );
    expect(second?.serverError?.code).toBe('CASE_CHANGED');
    expect(JSON.stringify(second)).toMatch(/Morgan Diaz decided this case/);
  });
});

describe('disputes, order help and couriers (M8, A75, A79)', () => {
  it('holds a request while a dispute is open and brings it back when won (M8.2)', async () => {
    const order = await deliveredOrder(priya.userId, { card: true });
    await fileFood(priya, order);
    await migrator.order.update({ where: { id: order.id }, data: { disputeStatus: 'OPEN' } });
    expect((await caseOf(order.id)).status).toBe('ON_HOLD');
    const view = await orders.getOrderView(priya.actor, order.id);
    expect(view?.progress.help?.request?.state).toBe('onHold');
    await migrator.order.update({ where: { id: order.id }, data: { disputeStatus: 'WON' } });
    expect((await caseOf(order.id)).status).toBe('SENT');
  });

  it("counts a won dispute's fresh clock in open time (M8.2, Q2.2)", async () => {
    const order = await deliveredOrder(priya.userId, { card: true });
    await fileFood(priya, order);
    await migrator.order.update({ where: { id: order.id }, data: { disputeStatus: 'OPEN' } });
    // The kitchen is closed now and opens on the hour later, so open time runs past the wall.
    const hour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        hour: 'numeric',
        hourCycle: 'h23',
      }).format(new Date()),
    );
    const opens = hour <= 20 ? hour + 2 : 2;
    const window = {
      open: `${String(opens).padStart(2, '0')}:00`,
      close: `${String(opens + 1).padStart(2, '0')}:00`,
    };
    await migrator.siteSettings.update({
      where: { id: 1 },
      data: {
        openingHours: {
          mon: window,
          tue: window,
          wed: window,
          thu: window,
          fri: window,
          sat: window,
          sun: window,
        },
      },
    });
    try {
      const { stripePaymentIntentId } = await migrator.order.findUniqueOrThrow({
        where: { id: order.id },
        select: { stripePaymentIntentId: true },
      });
      expect(
        await paymentSync.applyDispute({
          paymentIntentId: stripePaymentIntentId!,
          phase: 'closed',
          status: 'won',
        }),
      ).toBe('applied');
      const found = await migrator.supportCase.findFirstOrThrow({
        where: { orderId: order.id },
        select: { status: true, dueAt: true, clockStartedAt: true },
      });
      expect(found.status).toBe('SENT');
      expect(found.dueAt!.getTime() - found.clockStartedAt.getTime()).toBeGreaterThan(30 * 60_000);
      expect(found.dueAt!.getUTCMinutes()).toBe(30);
    } finally {
      await openAllDay(migrator);
    }
  });

  it('closes an ask-to-cancel when the order is picked up (A75.3)', async () => {
    const order = await deliveredOrder(priya.userId, { status: 'PREPARING' });
    const asked = await call(priya, () =>
      actions.askToCancelAction({ orderId: order.id, idempotencyKey: uuid(), reason: 'mistake' }),
    );
    expect(asked?.data?.state).toBe('sent');
    const found = await caseOf(order.id);
    expect(
      await migrator.supportCase.findUniqueOrThrow({
        where: { id: found.id },
        select: { urgent: true },
      }),
    ).toEqual({ urgent: true });
    await migrator.order.update({
      where: { id: order.id },
      data: { status: 'PICKED_UP', pickedUpAt: new Date() },
    });
    const closed = await migrator.supportCase.findUniqueOrThrow({ where: { id: found.id } });
    expect(closed).toMatchObject({ status: 'CLOSED', outcome: 'order-moved' });
  });

  it('upholds a report with a warning the courier sees without the customer (A79.2, P69)', async () => {
    const order = await deliveredOrder(priya.userId, { courier: diego, minutesAgo: 60 * 30 });
    await call(priya, () =>
      actions.reportCourierAction({
        orderId: order.id,
        idempotencyKey: uuid(),
        category: 'EXTRA_MONEY',
        description: 'He asked for $5 more because of the stairs.',
        uploadIds: [],
      }),
    );
    const found = await caseOf(order.id);
    const leaky = await call(morgan, () =>
      staffActions.decideCourierReportAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        decision: 'uphold',
        action: 'warn',
        warning: `About order ${order.number}: collect only what the app shows.`,
      }),
    );
    expect(leaky?.serverError?.code).toBe('INVALID_INPUT');
    const decided = await call(morgan, () =>
      staffActions.decideCourierReportAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        decision: 'uphold',
        action: 'warn',
        warning:
          'A customer reported that you asked for extra money. Collect only the amount shown in the app.',
      }),
    );
    expect(decided?.data?.status).toBe('UPHELD');
    const asDiego: Actor = { kind: 'user', userId: diego.userId, role: 'partner', isDemo: false };
    const warnings = await runAs(asDiego, (ctx) =>
      db(ctx).partnerWarning.findMany({ select: { message: true, category: true } }),
    );
    expect(warnings).toEqual([
      {
        message:
          'A customer reported that you asked for extra money. Collect only the amount shown in the app.',
        category: 'EXTRA_MONEY',
      },
    ]);
    const view = await orders.getOrderView(priya.actor, order.id);
    expect(view?.progress.help?.courierReport?.state).toBe('reviewed');
    expect(
      await migrator.auditLog.count({ where: { action: 'support.partner-warned' } }),
    ).toBeGreaterThan(0);
  });

  it('upholds a report with a ban, together or not at all (F11 A92.1)', async () => {
    const lena = await approvedPartner(migrator, 'Lena Fischer');
    const order = await deliveredOrder(priya.userId, { courier: lena, minutesAgo: 60 });
    await call(priya, () =>
      actions.reportCourierAction({
        orderId: order.id,
        idempotencyKey: uuid(),
        category: 'RUDE',
        description: 'He shouted at me at the door.',
        uploadIds: [],
      }),
    );
    const found = await caseOf(order.id);
    const preview = await call(morgan, () => users.previewBanAction({ userId: lena.userId }));
    expect(preview?.serverError).toBeUndefined();
    const ban = {
      accountVersion: preview.data!.version,
      previewToken: preview.data!.previewToken,
      reason: 'Rude or abusive to customers',
      staffNote: 'Upheld from the report',
      duration: { kind: 'none' },
    };

    const stale = await call(morgan, () =>
      staffActions.decideCourierReportAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        decision: 'uphold',
        action: 'ban',
        ban: { ...ban, previewToken: '0'.repeat(64) },
      }),
    );
    expect(stale?.serverError?.code).toBe('BAN_PREVIEW_CHANGED');
    expect(await migrator.userBan.count({ where: { userId: lena.userId } })).toBe(0);
    expect(
      (await migrator.supportCase.findUniqueOrThrow({ where: { id: found.id } })).status,
    ).not.toBe('UPHELD');

    const decided = await call(morgan, () =>
      staffActions.decideCourierReportAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        decision: 'uphold',
        action: 'ban',
        ban,
      }),
    );
    expect(decided?.serverError).toBeUndefined();
    expect(decided?.data).toMatchObject({
      status: 'UPHELD',
      boardNotice: 'Report upheld. Lena Fischer is banned.',
      ban: { state: 'ACTIVE' },
    });
    const row = await migrator.userBan.findUniqueOrThrow({
      where: { id: decided.data!.ban!.banId },
      select: { userId: true, source: true, sourceCaseId: true },
    });
    expect(row).toEqual({ userId: lena.userId, source: 'case', sourceCaseId: found.id });
    expect(
      await migrator.supportDecision.findFirstOrThrow({
        where: { caseId: found.id },
        select: { reportAction: true },
      }),
    ).toEqual({ reportAction: 'banned' });
    const view = await call(morgan, () => staffActions.caseAction({ caseId: found.id }));
    const page = view?.data && 'history' in view.data ? view.data : null;
    expect(page?.history.at(-1)).toMatchObject({ type: 'banned', words: 'Upheld · banned' });
    expect(page?.courier).toMatchObject({ userId: lena.userId, banned: true });
  });

  it('marks a report banned only with the ban that case started (F11 S5)', async () => {
    const sam = await approvedPartner(migrator, 'Sam Ortiz');
    const order = await deliveredOrder(priya.userId, { courier: sam, minutesAgo: 60 });
    await call(priya, () =>
      actions.reportCourierAction({
        orderId: order.id,
        idempotencyKey: uuid(),
        category: 'LATE',
        description: 'Over an hour late.',
        uploadIds: [],
      }),
    );
    const found = await caseOf(order.id);
    const upheld = await call(morgan, () =>
      staffActions.decideCourierReportAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        decision: 'uphold',
        action: 'none',
      }),
    );
    expect(upheld?.data?.status).toBe('UPHELD');
    const otherBan = await migrator.userBan.findFirst({
      where: { NOT: { sourceCaseId: found.id } },
      select: { id: true },
    });
    for (const banId of [uuid(), ...(otherBan ? [otherBan.id] : [])]) {
      await expect(
        runAs(
          morgan.actor,
          (ctx) =>
            db(ctx).$executeRaw`SELECT app_mark_report_banned(${found.id}::uuid, ${banId}::uuid)`,
        ),
      ).rejects.toThrow(/the ban is not from this case/);
    }
    expect(
      await migrator.supportDecision.findFirstOrThrow({
        where: { caseId: found.id },
        select: { reportAction: true },
      }),
    ).toEqual({ reportAction: 'none' });
  });

  it('keeps store credit unchangeable outside the decision functions (A78.3)', async () => {
    const order = await deliveredOrder(priya.userId);
    await fileFood(priya, order);
    const found = await caseOf(order.id);
    const [gimbap] = await linesOf(found.id);
    await call(morgan, () =>
      staffActions.decideRefundAction({
        caseId: found.id,
        caseVersion: found.version,
        idempotencyKey: uuid(),
        expectedRefundableCents: 5897,
        lines: [{ lineId: gimbap!.id, choice: 'all' }],
      }),
    );
    const coupon = await migrator.coupon.findFirstOrThrow({ where: { refundCaseId: found.id } });
    await expect(
      runAs(
        as(morgan),
        (ctx) =>
          db(ctx).$executeRaw`UPDATE coupons SET value = 99999 WHERE id = ${coupon.id}::uuid`,
      ),
    ).rejects.toThrow(/permission denied/);
    const removed = await call(daniel, () =>
      staffActions.removeCreditAction({ couponId: coupon.id, reason: 'given-by-mistake' }),
    );
    expect(removed?.data?.couponId).toBe(coupon.id);
    expect(
      (await migrator.order.findUniqueOrThrow({ where: { id: order.id } })).creditedCents,
    ).toBe(0);
    expect(
      (
        await call(morgan, () =>
          staffActions.removeCreditAction({ couponId: coupon.id, reason: 'given-by-mistake' }),
        )
      )?.serverError?.code,
    ).toBe('FORBIDDEN');
  });

  it('lists the queue in due order for real staff and masks it for the demo admin (A70, A83)', async () => {
    const order = await deliveredOrder(priya.userId);
    await fileFood(priya, order);
    const queue = await call(morgan, () =>
      staffActions.supportQueueAction(supportQueueInput.parse({ tab: 'open' })),
    );
    const row = queue?.data?.rows.find((candidate) => candidate.orderId === order.id);
    expect(row).toMatchObject({
      kind: 'REFUND',
      askedWords: '$37.43 · cash',
      masked: false,
      reasonsWords: 'Refund · Missing, Cold',
    });
    expect(row?.due.words).toMatch(/^Due in /);
    const masked = await call(demoAdmin, () =>
      staffActions.supportQueueAction(supportQueueInput.parse({ tab: 'open' })),
    );
    const hidden = masked?.data?.rows.find((candidate) => candidate.orderId === order.id);
    expect(hidden).toMatchObject({ masked: true, askedWords: null });
    // Gate S3 (A83.1): kind, status, due and order number only.
    expect(hidden).toMatchObject({
      reasonsWords: 'Refund',
      urgent: false,
      photoCount: 0,
      flags: [],
    });
    expect(hidden?.fromWords).toMatch(/•••/);
    expect(
      (await call(alex, () => staffActions.supportQueueAction(supportQueueInput.parse({}))))
        ?.serverError?.code,
    ).toBe('FORBIDDEN');
  });
});

describe('refunds from the order page (A76, M2.3, A77.2)', () => {
  it('never refunds more than was paid, whatever is sent at once (M2.3)', async () => {
    const order = await deliveredOrder(priya.userId);
    const send = () =>
      call(daniel, () =>
        staffActions.refundFromOrderAction({
          orderId: order.id,
          idempotencyKey: uuid(),
          expectedRefundableCents: 5897,
          lines: [{ orderItemId: order.gimbap, count: 1, problem: 'missing', choice: 'all' }],
          staffNote: 'Customer called about the missing Gimbap.',
        }),
      );
    const results = await Promise.all(Array.from({ length: 20 }, () => send()));
    const done = results.filter((result) => result?.data);
    expect(done.length).toBe(4);
    expect([
      ...new Set(
        results.flatMap((result) => (result?.serverError ? [result.serverError.code] : [])),
      ),
    ]).toEqual(['MONEY_CHANGED']);
    const total = await migrator.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(total.creditedCents + total.refundedCents).toBeLessThanOrEqual(total.totalCents);
    expect(total.creditedCents).toBe(4 * 1390);
  });

  it('stops retry, credit instead, removing credit and retrying an automatic refund at the 61st money action (gate S4, A82.4)', async () => {
    const busy = await staffMember(migrator, 'admin', { name: 'Busy Admin' });
    const { order, caseId } = await failedCardRefund();
    const credit = await migrator.coupon.create({
      data: {
        id: uuid(),
        code: `CREDIT-BUSY-${String(counter).padStart(4, '7').replaceAll(/[01]/g, '7')}-WXYZ`,
        description: 'Store credit',
        type: 'FIXED',
        value: 500,
        usageLimit: 1,
        perUserLimit: 1,
        ownerUserId: maya.userId,
        isStoreCredit: true,
        endsAt: new Date(Date.now() + 300 * 86_400_000),
      },
      select: { id: true },
    });
    await migrator.auditLog.createMany({
      data: Array.from({ length: 60 }, () => ({
        actorId: busy.userId,
        actorRole: 'admin',
        action: 'support.refund-approved',
        targetType: 'support_case',
        targetId: caseId,
      })),
    });
    const version = async () =>
      (await migrator.supportCase.findUniqueOrThrow({ where: { id: caseId } })).version;
    const stopped = { code: 'LIMIT_REACHED', details: { which: 'money-hourly' } };
    expect(
      (
        await call(busy, async () =>
          staffActions.retryRefundAction({ caseId, caseVersion: await version() }),
        )
      )?.serverError,
    ).toMatchObject(stopped);
    expect(
      (
        await call(busy, async () =>
          staffActions.creditInsteadAction({ caseId, caseVersion: await version() }),
        )
      )?.serverError,
    ).toMatchObject(stopped);
    expect(
      (
        await call(busy, () =>
          staffActions.removeCreditAction({ couponId: credit.id, reason: 'given-by-mistake' }),
        )
      )?.serverError,
    ).toMatchObject(stopped);
    const { version: orderVersion } = await migrator.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { version: true },
    });
    expect(
      (
        await call(busy, () =>
          staffActions.retryAutoRefundAction({ orderId: order.id, orderVersion }),
        )
      )?.serverError,
    ).toMatchObject(stopped);
    expect(await migrator.refundPayment.count({ where: { caseId } })).toBe(1);
    expect(await migrator.coupon.count({ where: { refundCaseId: caseId } })).toBe(0);
  });

  it('refuses a phone refund while the customer has a request open (A76.3)', async () => {
    const order = await deliveredOrder(priya.userId);
    await fileFood(priya, order);
    const refused = await call(morgan, () =>
      staffActions.refundFromOrderAction({
        orderId: order.id,
        idempotencyKey: uuid(),
        expectedRefundableCents: 5897,
        lines: [{ orderItemId: order.gimbap, count: 1, problem: 'missing', choice: 'all' }],
        staffNote: 'Customer called.',
      }),
    );
    expect(refused?.serverError?.code).toBe('HELP_ALREADY_REQUESTED');
  });

  it('retries an automatic refund that gave up with a new key (A77.2)', async () => {
    const order = await deliveredOrder(maya.userId, { card: true, status: 'PREPARING' });
    await migrator.order.update({
      where: { id: order.id },
      data: {
        status: 'CANCELLED',
        autoRefundReason: 'staff-cancel',
        cancelledAt: new Date(),
        cancelReason: 'staff',
        cancelCode: 'other',
      },
    });
    const current = await migrator.order.findUniqueOrThrow({ where: { id: order.id } });
    const retried = await call(morgan, () =>
      staffActions.retryAutoRefundAction({ orderId: order.id, orderVersion: current.version }),
    );
    const row = await migrator.refundPayment.findUniqueOrThrow({
      where: { id: retried?.data?.refundPaymentId ?? '' },
    });
    expect(row).toMatchObject({
      kind: 'auto-retry',
      attempt: 1,
      amountCents: 5897,
      idempotencyKey: `refund-${order.id}-staff-cancel-retry-1`,
    });
    await refunds.processCaseRefund(row.id);
    expect(fake.refunds.map((refund) => refund.amountCents)).toEqual([5897]);
    expect(
      (await migrator.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus,
    ).toBe('REFUNDED');
  });
});
