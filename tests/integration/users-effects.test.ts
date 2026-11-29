import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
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
import { setPaymentGatewayForTests } from '@/server/payments/stripe';
import { redis } from '@/server/redis';
import { FakeStripe, VISA } from '../support/fake-stripe';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders, switchBrowser } from './support/browser';
import {
  type Customer,
  customer,
  dishIds,
  openAllDay,
  press,
  restoreHours,
} from './support/checkout';
import {
  approvedPartner,
  customerAccount,
  goOnlineAt,
  quietDispatch,
  readyOrder,
} from './support/dispatch';
import { type StaffMember, staffMember } from './support/staff';

/*
 * What a ban does after its transaction (F11 contract §2.5–§2.8, §3.5, §3.6), run through the
 * same functions the jobs call, with steps run in place: the customer's orders (cash, card,
 * unpaid, "Let it finish", a late one), a picked-up order brought back, couriers taken offline
 * with their offer and held order, a ban that waits for a delivery, the end on its own, what an
 * end gives back, and the ban email.
 */

interface SentEvent {
  name: string;
  data: Record<string, unknown>;
  id?: string;
}

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: [] })),
  publish: vi.fn<(channel: string, event: string, data: unknown) => Promise<void>>(
    async () => undefined,
  ),
  sendEmail: vi.fn<(email: { to: string; subject: string; text: string }) => Promise<void>>(
    async () => undefined,
  ),
}));
vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('next/cache', () => ({
  revalidateTag: vi.fn<() => void>(),
  revalidatePath: vi.fn<() => void>(),
  updateTag: vi.fn<() => void>(),
  unstable_cache: <T>(work: T) => work,
  cacheTag: vi.fn<() => void>(),
  cacheLife: vi.fn<() => void>(),
}));
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/realtime/pusher', () => ({
  publish: mocks.publish,
  signSubscription: vi.fn<() => void>(),
}));
vi.mock('@/server/notifications/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/notifications/email')>()),
  sendEmail: mocks.sendEmail,
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const actions = await import('@/server/modules/users/actions');
const effects = await import('@/server/modules/users/effects');
const { sendAccountEmail } = await import('@/server/modules/users/emails');
const orders = await import('@/server/modules/orders/actions');
const sync = await import('@/server/modules/orders/payment-sync');
const orderService = await import('@/server/modules/orders/service');
const boardService = await import('@/server/modules/board/service');
const deliveryService = await import('@/server/modules/delivery/service');
const trackingService = await import('@/server/modules/tracking/service');
const dispatchService = await import('@/server/modules/delivery/service');

let migrator: PrismaClient;
let fake: FakeStripe;
let dish: Record<string, string> = {};
let morgan: StaffMember;
let daniel: StaffMember;

const events = (): SentEvent[] =>
  mocks.send.mock.calls.flatMap(([event]) =>
    Array.isArray(event) ? event : [event],
  ) as SentEvent[];
const named = (name: string) => events().filter((e) => e.name === name);

/** Inngest's steps, run in place: the same order, the same catch on a failed step. */
const inPlace: Parameters<typeof effects.runBanEffects>[0] = {
  plan: (_id, work) => work(),
  run: (_id, work) => work(),
};

async function ban(
  staff: StaffMember,
  userId: string,
  extra: {
    choices?: Record<string, { choice: 'cancel' | 'finish'; note?: string }>;
    startAfterDelivery?: boolean;
    duration?: { kind: 'none' } | { kind: 'for'; hours: 24 | 168 | 720 };
  } = {},
) {
  switchBrowser(staff.browser);
  const opened = await actions.previewBanAction({
    userId,
    ...(extra.startAfterDelivery !== undefined && { startAfterDelivery: extra.startAfterDelivery }),
  });
  expect(opened?.serverError).toBeUndefined();
  const preview = opened.data!;
  switchBrowser(staff.browser);
  const result = await actions.banUserAction({
    userId,
    expectedVersion: preview.version,
    idempotencyKey: preview.idempotencyKey,
    previewToken: preview.previewToken,
    reason: 'Repeated misuse of refunds or promotions',
    staffNote: 'Morgan checked the last three refunds',
    duration: extra.duration ?? { kind: 'none' },
    ...(extra.startAfterDelivery !== undefined && { startAfterDelivery: extra.startAfterDelivery }),
    orderChoices: preview.orders.map((o) => ({
      orderId: o.orderId,
      ...(extra.choices?.[o.orderId] ?? { choice: 'cancel' as const }),
    })),
    seen: [...preview.orders, ...preview.unpaid].map((o) => ({
      orderId: o.orderId,
      status: o.status,
    })),
  });
  expect(result?.serverError).toBeUndefined();
  return result.data!;
}

const effectRows = (banId: string, phase: 'start' | 'end' = 'start') =>
  migrator.userBanEffect.findMany({
    where: { banId, phase },
    select: { kind: true, targetKey: true, state: true, detail: true, failureCode: true },
  });

const order = (id: string) =>
  migrator.order.findUniqueOrThrow({
    where: { id },
    select: {
      number: true,
      status: true,
      cancelReason: true,
      cancelCode: true,
      autoRefundReason: true,
      refundedCents: true,
      totalCents: true,
    },
  });

async function cashOrder(who: Customer) {
  switchBrowser(who.browser);
  const result = await orders.placeOrderAction(press(who, dish, { allowDuplicate: true }));
  expect(result?.serverError).toBeUndefined();
  return result.data!.orderId;
}

async function cardOrder(who: Customer, paid: boolean) {
  switchBrowser(who.browser);
  const result = await orders.placeOrderAction(
    press(who, dish, { method: 'card', card: { kind: 'new' }, allowDuplicate: true }),
  );
  expect(result?.serverError).toBeUndefined();
  const orderId = result.data!.orderId;
  if (paid) {
    fake.succeed(fake.intentFor(orderId)!.id, VISA);
    await orders.orderStatusAction({ orderId, confirmed: true });
  }
  return orderId;
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  dish = await dishIds(migrator);
  await openAllDay(migrator);
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fake');
  vi.stubEnv('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'pk_test_fake');
  morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
  daniel = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
}, 180_000);

beforeEach(async () => {
  fake = new FakeStripe();
  setPaymentGatewayForTests(fake);
  mocks.send.mockClear();
  mocks.publish.mockClear();
  mocks.sendEmail.mockClear();
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
});

afterEach(() => {
  setPaymentGatewayForTests(undefined);
});

afterAll(async () => {
  await restoreHours(migrator);
  await migrator.$disconnect();
});

describe("a customer's open orders (A90, X2)", () => {
  it('cancels, refunds once, stops the unpaid one, lets one finish, and catches a late one', async () => {
    const mila = await customer(migrator, { tag: 'mila-ban' });
    const cash = await cashOrder(mila);
    const card = await cardOrder(mila, true);
    const finishing = await cashOrder(mila);
    // Last: an unpaid order stops her placing another (F4).
    const unpaid = await cardOrder(mila, false);

    const result = await ban(morgan, mila.userId, {
      choices: { [finishing]: { choice: 'finish', note: 'Already out of the oven' } },
    });
    expect(result.state).toBe('ACTIVE');
    // An order that raced the ban, written after it.
    const late = await migrator.order.create({
      data: {
        number: `L-${Date.now()}`,
        userId: mila.userId,
        status: 'PLACED',
        paymentMethod: 'CASH',
        contactName: 'Mila',
        contactPhone: '+16175550144',
        addressText: '1 Faneuil Hall Square, Boston, MA 02109',
        addressLat: 42.36,
        addressLng: -71.05,
        distanceKm: 1.3,
        subtotalCents: 4800,
        deliveryFeeCents: 264,
        taxCents: 333,
        totalCents: 5397,
      },
      select: { id: true },
    });

    await effects.runBanEffects(inPlace, result.banId, 'start');

    expect(await order(cash)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'account-banned',
      cancelCode: null,
    });
    const paid = await order(card);
    expect(paid).toMatchObject({ status: 'CANCELLED', autoRefundReason: 'account-banned' });
    expect(named('order.refund-requested')).toEqual([
      expect.objectContaining({ id: `order-refund-${card}` }),
    ]);
    expect(await sync.processAutoRefund(card)).toBe('refunded');
    expect(fake.refunds).toHaveLength(1);
    expect(fake.refunds[0]).toMatchObject({ amountCents: paid.totalCents });
    expect(await order(unpaid)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'account-banned',
    });
    expect(fake.count('cancelIntent')).toBeGreaterThanOrEqual(1);
    expect((await order(finishing)).status).toBe('PLACED');
    switchBrowser(morgan.browser);
    const detail = await boardService.getStaffOrderDetail(morgan.actor, finishing);
    expect(detail && 'ban' in detail ? detail.ban : undefined).toEqual({
      customerUserId: mila.userId,
      courierSignedOut: null,
      pendingBan: false,
      finishByStaff: { note: 'Already out of the oven', byName: 'Morgan Diaz' },
    });
    expect(await order(late.id)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'account-banned',
    });

    const rows = await effectRows(result.banId);
    expect(rows.filter((r) => r.state === 'pending')).toEqual([]);
    expect(rows.find((r) => r.kind === 'order-finish')?.state).toBe('done');
    expect(rows.find((r) => r.targetKey === late.id)).toMatchObject({
      kind: 'order-cancel',
      state: 'done',
    });
    expect(named('user.email-requested')).toEqual([
      expect.objectContaining({
        id: `user-email-${result.banId}-banned`,
        data: { userId: mila.userId, banId: result.banId, kind: 'banned', eventId: result.banId },
      }),
    ]);

    // The staff timeline names the ban; the order event keeps who banned.
    const cancelled = await migrator.orderEvent.findFirstOrThrow({
      where: { orderId: cash, type: 'cancelled' },
      select: { actorId: true, data: true },
    });
    expect(cancelled.actorId).toBe(morgan.userId);
    expect(cancelled.data).toMatchObject({
      reason: 'account-banned',
      banId: result.banId,
      by: { name: 'Morgan Diaz', role: 'support' },
    });

    // A replayed event finds nothing left to do: no second refund, no second email.
    mocks.send.mockClear();
    expect(await effects.runBanEffects(inPlace, result.banId, 'start')).toBe(0);
    expect(named('order.refund-requested')).toEqual([]);
    expect(named('user.email-requested')).toEqual([]);

    // The ban email: a line per order, no staff name, note or reporter.
    expect(
      await sendAccountEmail({ userId: mila.userId, banId: result.banId, kind: 'banned' }),
    ).toBe('sent');
    const mail = mocks.sendEmail.mock.calls[0]![0];
    expect(mail.subject).toBe('Your Foodz account is suspended');
    const paidNumber = paid.number;
    expect(mail.text).toContain(`We cancelled order ${paidNumber} and refunded $`);
    expect(mail.text).toContain(
      `We cancelled order ${(await order(cash)).number}. You haven't been charged.`,
    );
    expect(mail.text).toContain(
      `Order ${(await order(finishing)).number} is on its way and will be delivered as usual.`,
    );
    expect(mail.text).toContain('Reason: Repeated misuse of refunds or promotions');
    expect(mail.text).not.toMatch(/Morgan|checked the last three/);
  });

  it('marks a failed effect, alerts, and runs the rest (A89.2)', async () => {
    const theo = await customerAccount(migrator, 'Theo Park');
    const result = await ban(morgan, theo.userId);
    await effects.runBanEffects(
      {
        plan: (_id, work) => work(),
        run: (id, work) =>
          id === 'start:ratings:account' ? Promise.reject(new Error('down')) : work(),
      },
      result.banId,
      'start',
    );
    const rows = await effectRows(result.banId);
    expect(rows.find((r) => r.kind === 'ratings')).toMatchObject({
      state: 'failed',
      failureCode: 'Error: down',
    });
    expect(rows.find((r) => r.kind === 'flags')).toMatchObject({
      state: 'done',
      failureCode: null,
    });
    expect(rows.find((r) => r.kind === 'email')).toMatchObject({ state: 'done' });
    expect((await migrator.userBan.findUniqueOrThrow({ where: { id: result.banId } })).state).toBe(
      'ACTIVE',
    );
  });
});

describe('a picked-up order and couriers (A90.1, A91, X3)', () => {
  it('brings a picked-up order back, as F8 does, without telling the courier why', async () => {
    await quietDispatch(migrator);
    const omar = await approvedPartner(migrator, 'Omar Haddad');
    const priya = await customerAccount(migrator, 'Priya Shah');
    const picked = await readyOrder(migrator, priya.userId, { cash: true });
    await migrator.order.update({ where: { id: picked.id }, data: { status: 'PICKED_UP' } });
    const delivery = await migrator.delivery.create({
      data: {
        orderId: picked.id,
        partnerId: omar.partnerId,
        status: 'PICKED_UP',
        partnerFeeCents: 764,
        assignedAt: new Date(),
        pickedUpAt: new Date(),
      },
      select: { id: true },
    });

    const result = await ban(morgan, priya.userId);
    await effects.runBanEffects(inPlace, result.banId, 'start');

    expect(await order(picked.id)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'account-banned',
    });
    expect((await migrator.delivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe(
      'CANCELLED',
    );
    expect(named('delivery.assignment-ended')).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ deliveryId: delivery.id, how: 'cancelled' }),
      }),
    ]);
    const partnerPings = mocks.publish.mock.calls.filter(
      ([channel]) => channel === `private-partner-${omar.partnerId}`,
    );
    expect(JSON.stringify(partnerPings)).not.toMatch(/ban/i);
    expect(
      (await effectRows(result.banId)).find((r) => r.kind === 'order-bring-back'),
    ).toMatchObject({
      state: 'done',
    });
  });

  it('takes a courier offline, withdraws his offer and releases the order he holds', async () => {
    await quietDispatch(migrator);
    const lena = await approvedPartner(migrator, 'Lena Fischer');
    await goOnlineAt(migrator, lena, { km: 0.5 });
    const priya = await customerAccount(migrator, 'Priya Shah');
    const held = await readyOrder(migrator, priya.userId);
    const heldDelivery = await migrator.delivery.create({
      data: {
        orderId: held.id,
        partnerId: lena.partnerId,
        status: 'ASSIGNED',
        partnerFeeCents: 764,
        assignedAt: new Date(),
      },
      select: { id: true },
    });

    const result = await ban(daniel, lena.userId);
    const planned = (await effectRows(result.banId)).map((r) => r.kind);
    expect(planned).toEqual(expect.arrayContaining(['courier-offline', 'delivery-released']));
    await effects.runBanEffects(inPlace, result.banId, 'start');

    const partner = await migrator.deliveryPartner.findUniqueOrThrow({
      where: { id: lena.partnerId },
      select: { isOnline: true, offlineReason: true },
    });
    expect(partner).toEqual({ isOnline: false, offlineReason: 'banned' });
    const released = await migrator.delivery.findUniqueOrThrow({
      where: { id: heldDelivery.id },
      select: { status: true, partnerId: true },
    });
    expect(released).toEqual({ status: 'SEARCHING', partnerId: null });
    expect(named('delivery.assignment-ended')).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ deliveryId: heldDelivery.id, how: 'banned' }),
      }),
    ]);
    expect(named('partner.went-offline')).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ reason: 'banned' }) }),
    ]);
    expect(named('dispatch.restart-requested')).toHaveLength(1);
  });

  it('withdraws an open offer from a banned courier', async () => {
    await quietDispatch(migrator);
    const sam = await approvedPartner(migrator, 'Sam Ortiz');
    await goOnlineAt(migrator, sam, { km: 0.4 });
    const priya = await customerAccount(migrator, 'Priya Shah');
    const ready = await readyOrder(migrator, priya.userId);
    const searching = await migrator.delivery.create({
      data: { orderId: ready.id, status: 'SEARCHING', partnerFeeCents: 764 },
      select: { id: true },
    });
    const offer = await migrator.deliveryOffer.create({
      data: {
        deliveryId: searching.id,
        partnerId: sam.partnerId,
        expiresAt: new Date(Date.now() + 60_000),
        payCents: 764,
      },
      select: { id: true },
    });

    const result = await ban(daniel, sam.userId);
    await effects.runBanEffects(inPlace, result.banId, 'start');

    expect(
      (await migrator.deliveryOffer.findUniqueOrThrow({ where: { id: offer.id } })).status,
    ).toBe('WITHDRAWN');
    expect(named('delivery.offer.ended')).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ offerId: offer.id }) }),
    ]);
    expect(
      (await effectRows(result.banId)).find((r) => r.kind === 'offer-withdrawn'),
    ).toMatchObject({
      targetKey: offer.id,
      state: 'done',
    });
  });
});

/** A courier online and carrying a cash order he picked up. */
async function carrying(name: string) {
  await quietDispatch(migrator);
  const courier = await approvedPartner(migrator, name);
  await goOnlineAt(migrator, courier, { km: 1 });
  const priya = await customerAccount(migrator, 'Priya Shah');
  const ready = await readyOrder(migrator, priya.userId);
  await migrator.order.update({ where: { id: ready.id }, data: { status: 'PICKED_UP' } });
  const delivery = await migrator.delivery.create({
    data: {
      orderId: ready.id,
      partnerId: courier.partnerId,
      status: 'PICKED_UP',
      partnerFeeCents: 764,
      assignedAt: new Date(),
      pickedUpAt: new Date(),
    },
    select: { id: true },
  });
  return { courier, priya, orderId: ready.id, deliveryId: delivery.id };
}

/** Inngest's sleeps, slept for real: each timer ends at its own time, not at the sweep's tick. */
const realTimers: Parameters<typeof effects.pendingCapRun>[0] = {
  sleepUntil: (_id, at) =>
    new Promise((resolve) => setTimeout(resolve, Math.max(0, at.getTime() - Date.now()))),
  sleep: (_id, ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  run: (_id, work) => work(),
};

describe('a staff-picked offer withdrawn by a ban (F1: A91.1, P74.1)', () => {
  it('goes back through dispatch, and the next courier is offered', async () => {
    await quietDispatch(migrator);
    const diego = await approvedPartner(migrator, 'Diego Alvarez');
    await goOnlineAt(migrator, diego, { km: 0.4 });
    const luis = await approvedPartner(migrator, 'Luis Moreno');
    await goOnlineAt(migrator, luis, { km: 1, waitingMinutes: 10 });
    const priya = await customerAccount(migrator, 'Priya Shah');
    const ready = await readyOrder(migrator, priya.userId);
    // "Assign courier": the delivery staff opened, with no search of its own.
    const delivery = await migrator.delivery.create({
      data: { orderId: ready.id, status: 'SEARCHING', partnerFeeCents: 764 },
      select: { id: true },
    });
    const offer = await migrator.deliveryOffer.create({
      data: {
        deliveryId: delivery.id,
        partnerId: diego.partnerId,
        kind: 'staff',
        offeredBy: morgan.userId,
        expiresAt: new Date(Date.now() + 90_000),
        payCents: 764,
      },
      select: { id: true },
    });

    const result = await ban(morgan, diego.userId);
    await effects.runBanEffects(inPlace, result.banId, 'start');
    expect(
      (await migrator.deliveryOffer.findUniqueOrThrow({ where: { id: offer.id } })).status,
    ).toBe('WITHDRAWN');

    const restart = named('dispatch.restart-requested').find((e) => e.data.orderId === ready.id);
    expect(restart).toBeDefined();
    // The dispatch run the event starts: its search opens and its first turn offers Luis.
    const opened = await deliveryService.openSearch({
      orderId: ready.id,
      readyEventId: String(restart!.data.eventId),
      restart: true,
    });
    expect(opened?.deliveryId).toBe(delivery.id);
    const turn = await deliveryService.searchTurn(delivery.id);
    expect(turn.kind).toBe('offered');
    const next = await migrator.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
      select: { partnerId: true, kind: true },
    });
    expect(next).toEqual({ partnerId: luis.partnerId, kind: 'auto' });
  });
});

describe("each ban's own timers (F2: K3.2, K4.1)", () => {
  it('starts a waiting ban seconds after its cap, then ends it seconds after its end', async () => {
    // The database's times are zone-less UTC; a server in another zone must still read them so.
    const zone = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      const ivan = await carrying('Ivan Petrov');
      const result = await ban(daniel, ivan.courier.userId, {
        duration: { kind: 'for', hours: 24 },
      });
      expect(result.state).toBe('PENDING');
      const pending = named('user.ban-pending')[0]!;
      const row = await migrator.userBan.findUniqueOrThrow({
        where: { id: result.banId },
        select: { pendingCapAt: true },
      });
      expect(Date.parse(String(pending.data.capAt))).toBe(row.pendingCapAt!.getTime());

      // The cap, two seconds from now: the sleeper starts it within seconds.
      await migrator.$executeRaw`
        UPDATE user_bans SET pending_cap_at = app_now() + interval '2 seconds' WHERE id = ${result.banId}::uuid`;
      const cap = (
        await migrator.userBan.findUniqueOrThrow({
          where: { id: result.banId },
          select: { pendingCapAt: true },
        })
      ).pendingCapAt!;
      expect(
        await effects.pendingCapRun(realTimers, { banId: result.banId, capAt: cap.toISOString() }),
      ).toBe('started');
      const started = await migrator.userBan.findUniqueOrThrow({
        where: { id: result.banId },
        select: { state: true, startsAt: true, version: true },
      });
      expect(started.state).toBe('ACTIVE');
      expect(started.startsAt!.getTime() - cap.getTime()).toBeLessThan(5_000);

      // Its end is scheduled with the version the start left, so the sleeper isn't a no-op.
      const scheduled = named('user.ban-scheduled').find((e) => e.data.banId === result.banId)!;
      expect(scheduled.data.version).toBe(started.version);
      await migrator.$executeRaw`ALTER TABLE user_bans DISABLE TRIGGER user_bans_guard`;
      try {
        await migrator.$executeRaw`
          UPDATE user_bans SET ends_at = app_now() + interval '2 seconds' WHERE id = ${result.banId}::uuid`;
      } finally {
        await migrator.$executeRaw`ALTER TABLE user_bans ENABLE TRIGGER user_bans_guard`;
      }
      const ends = (
        await migrator.userBan.findUniqueOrThrow({
          where: { id: result.banId },
          select: { endsAt: true },
        })
      ).endsAt!;
      expect(
        await effects.expiryRun(realTimers, {
          banId: result.banId,
          version: Number(scheduled.data.version),
          endsAt: ends.toISOString(),
        }),
      ).toBe('expired');
      const ended = await migrator.userBan.findUniqueOrThrow({
        where: { id: result.banId },
        select: { state: true, howEnded: true, endedAt: true },
      });
      expect(ended).toMatchObject({ state: 'ENDED', howEnded: 'EXPIRED' });
      expect(ended.endedAt!.getTime() - ends.getTime()).toBeLessThan(5_000);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  }, 60_000);
});

describe('a ban that waits for a delivery (K3)', () => {
  it('starts when the delivery ends, once, with the system as the actor', async () => {
    const grace = await carrying('Grace Okafor');
    const result = await ban(daniel, grace.courier.userId);
    expect(result.state).toBe('PENDING');
    expect(named('user.ban-pending')).toHaveLength(1);

    expect(await effects.startAfterDelivery(grace.deliveryId, 'delivered')).toBe('not-yet');
    await migrator.delivery.update({
      where: { id: grace.deliveryId },
      data: { status: 'DELIVERED', deliveredAt: new Date() },
    });
    await migrator.order.update({ where: { id: grace.orderId }, data: { status: 'DELIVERED' } });
    expect(await effects.startAfterDelivery(grace.deliveryId, 'delivered')).toBe('started');
    expect(await effects.startAfterDelivery(grace.deliveryId, 'delivered')).toBe('none');

    const row = await migrator.userBan.findUniqueOrThrow({
      where: { id: result.banId },
      select: { state: true, startedHow: true },
    });
    expect(row).toEqual({ state: 'ACTIVE', startedHow: 'delivered' });
    expect(named('user.banned')).toEqual([
      expect.objectContaining({ id: `user-banned-${result.banId}` }),
    ]);
    const audits = await migrator.auditLog.findMany({
      where: { action: 'user.ban-started', targetId: grace.courier.userId },
      select: { actorId: true, actorRole: true },
    });
    expect(audits).toEqual([{ actorId: null, actorRole: 'system' }]);
    await effects.runBanEffects(inPlace, result.banId, 'start');
    expect(
      (
        await migrator.deliveryPartner.findUniqueOrThrow({
          where: { id: grace.courier.partnerId },
          select: { isOnline: true },
        })
      ).isOnline,
    ).toBe(false);
  });

  it('keeps a delivery a "Now" ban gave to staff with staff after the lift (lead decision)', async () => {
    const omar = await carrying('Omar Haddad');
    const result = await ban(daniel, omar.courier.userId, { startAfterDelivery: false });
    expect(result.state).toBe('ACTIVE');
    await effects.runBanEffects(inPlace, result.banId, 'start');
    switchBrowser(daniel.browser);
    const lifted = await actions.liftBanAction({
      banId: result.banId,
      expectedVersion: (
        await migrator.user.findUniqueOrThrow({
          where: { id: omar.courier.userId },
          select: { accountVersion: true },
        })
      ).accountVersion,
    });
    expect(lifted?.serverError).toBeUndefined();

    // The board stays the source of truth: the order is still out, with staff.
    const delivery = await migrator.delivery.findUniqueOrThrow({
      where: { id: omar.deliveryId },
      select: { status: true, courierSignedOutAt: true },
    });
    expect(delivery.status).toBe('PICKED_UP');
    expect(delivery.courierSignedOutAt).not.toBeNull();
    switchBrowser(daniel.browser);
    const detail = await boardService.getStaffOrderDetail(daniel.actor, omar.orderId);
    expect(detail && 'ban' in detail ? detail.ban?.courierSignedOut : undefined).toMatchObject({
      name: 'Omar Haddad',
    });

    // His app: back to the online/offline home with no delivery, and no code to enter.
    const actor = omar.courier.actor;
    expect(await deliveryService.getCurrentDelivery(actor)).toBeNull();
    expect(await trackingService.getCurrentDeliveryF8(actor)).toBeNull();
    expect(await deliveryService.activeDeliveryOf(omar.courier.partnerId)).toBeNull();
    await expect(
      trackingService.handOver(actor, omar.deliveryId, { code: '1234', cashCollected: true }),
    ).rejects.toMatchObject({ code: 'NOT_ASSIGNED' });
  });

  it('starts at the cap with the delivery still out, signing him out of it (A91.4, A91.5)', async () => {
    const theo = await carrying('Theo Grant');
    const result = await ban(daniel, theo.courier.userId);
    expect(await effects.startWaitingBan(result.banId, 'cap')).toBe('not-yet');
    await migrator.$executeRaw`
      UPDATE user_bans SET pending_cap_at = app_now() - interval '1 minute' WHERE id = ${result.banId}::uuid`;
    expect(await effects.startWaitingBan(result.banId, 'cap')).toBe('started');
    const delivery = await migrator.delivery.findUniqueOrThrow({
      where: { id: theo.deliveryId },
      select: { status: true, courierSignedOutAt: true },
    });
    expect(delivery.status).toBe('PICKED_UP');
    expect(delivery.courierSignedOutAt).not.toBeNull();
    expect((await effectRows(result.banId)).map((r) => r.kind)).toContain('carried-now');
    const view = await orderService.getOrderView(theo.priya.actor, theo.orderId);
    expect(view?.progress.delivery).toEqual({ problem: 'courier-signed-out' });
    // Security S3: the signed-out courier's card (name, photo link, vehicle, rating) isn't sent.
    expect(view?.progress.dispatch?.state).toBe('pickedUp');
    expect(view?.progress.dispatch?.courier).toBeNull();
    expect(JSON.stringify(view)).not.toContain('Theo');
    expect(
      await dispatchService.courierPhotoLink(theo.priya.actor, { orderId: theo.orderId }),
    ).toBeNull();
    switchBrowser(daniel.browser);
    const detail = await boardService.getStaffOrderDetail(daniel.actor, theo.orderId);
    expect(detail && 'ban' in detail ? detail.ban?.courierSignedOut : undefined).toEqual({
      name: 'Theo Grant',
      phone: '+16175550199',
    });
    await effects.runBanEffects(inPlace, result.banId, 'start');
    expect(
      mocks.publish.mock.calls.some(
        ([channel, event]) =>
          channel === `private-order-${theo.orderId}` && event === 'delivery.changed',
      ),
    ).toBe(true);
  });
});

describe('ending on its own, and what an end gives back (K4, §3.6)', () => {
  it('expires by the sleeper once, ignores a moved version, then gives the ratings back', async () => {
    const ivy = await customerAccount(migrator, 'Ivy Chen');
    const dishId = Object.values(dish)[0]!;
    const rated = await readyOrder(migrator, ivy.userId);
    await migrator.order.update({
      where: { id: rated.id },
      data: { status: 'DELIVERED', deliveredAt: new Date() },
    });
    await migrator.review.create({
      data: {
        userId: ivy.userId,
        menuItemId: dishId,
        orderId: rated.id,
        rating: 1,
        status: 'PUBLISHED',
      },
    });
    const result = await ban(daniel, ivy.userId, {
      duration: { kind: 'for', hours: 24 },
    });
    await effects.runBanEffects(inPlace, result.banId, 'start');
    expect(
      (await migrator.review.findFirstOrThrow({ where: { userId: ivy.userId } })).authorBanned,
    ).toBe(true);

    await migrator.$executeRaw`
      UPDATE user_bans SET starts_at = app_now() - interval '2 days', ends_at = app_now() - interval '1 minute'
      WHERE id = ${result.banId}::uuid`;
    const { version } = await migrator.userBan.findUniqueOrThrow({
      where: { id: result.banId },
      select: { version: true },
    });
    expect(await effects.expireBanNow(result.banId, version + 1)).toBe('not-due');
    expect(await effects.expireBanNow(result.banId, version)).toBe('expired');
    expect(await effects.expireBanNow(result.banId, version)).toBe('not-due');
    expect(
      await migrator.auditLog.count({
        where: { action: 'user.ban-expired', targetId: ivy.userId },
      }),
    ).toBe(1);
    expect(named('user.unbanned')).toEqual([
      expect.objectContaining({
        id: `user-unbanned-${result.banId}`,
        data: expect.objectContaining({ how: 'expired', wasActive: true }),
      }),
    ]);

    expect(await effects.planEndEffects(result.banId, 'expired', true)).toBe(3);
    await effects.runBanEffects(inPlace, result.banId, 'end');
    expect(
      (await migrator.review.findFirstOrThrow({ where: { userId: ivy.userId } })).authorBanned,
    ).toBe(false);
    expect(named('user.email-requested')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ data: expect.objectContaining({ kind: 'active-again' }) }),
      ]),
    );
    expect(
      await sendAccountEmail({ userId: ivy.userId, banId: result.banId, kind: 'active-again' }),
    ).toBe('sent');
    expect(mocks.sendEmail.mock.calls.at(-1)![0].subject).toBe(
      'Your Foodz account is active again',
    );
  });

  it('sends no apology for an undone ban whose email never went, and nothing for a cancelled one', async () => {
    const kai = await customerAccount(migrator, 'Kai Ross');
    const result = await ban(morgan, kai.userId);
    expect(await effects.planEndEffects(result.banId, 'undone', true)).toBe(2);
    expect(await effects.planEndEffects(uuid(), 'cancelled', false)).toBe(0);
  });

  it('emails the new end date once when an admin changes it (QA F2, S5.5)', async () => {
    const nina = await customerAccount(migrator, 'Nina Brooks');
    const result = await ban(morgan, nina.userId);
    mocks.send.mockClear();
    switchBrowser(daniel.browser);
    const changed = await actions.changeBanAction({
      banId: result.banId,
      expectedVersion: (
        await migrator.user.findUniqueOrThrow({
          where: { id: nina.userId },
          select: { accountVersion: true },
        })
      ).accountVersion,
      duration: { kind: 'for', hours: 168 },
    });
    expect(changed?.serverError).toBeUndefined();
    const requested = named('user.email-requested').filter((e) => e.data.kind === 'changed');
    expect(requested).toHaveLength(1);
    expect(requested[0]!.id).toMatch(new RegExp(`^user-email-${result.banId}-v\\d+-changed$`));

    // The job reads everything from the database and sends one email with the story's words.
    mocks.sendEmail.mockClear();
    expect(
      await sendAccountEmail({ userId: nina.userId, banId: result.banId, kind: 'changed' }),
    ).toBe('sent');
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const mail = mocks.sendEmail.mock.calls[0]![0];
    expect(mail.subject).toBe('Your Foodz account suspension has changed');
    expect(mail.text).toMatch(
      /Your Foodz account suspension now ends on \w{3}, \w{3} \d{1,2}, \d{4}, \d{1,2}:\d{2} [ap]m\./,
    );
    expect(mail.text).not.toMatch(/Morgan|Foodz Admin|note/i);
  });

  it('tells a courier his partner suspension still applies when the ban ends (N3)', async () => {
    const victor = await approvedPartner(migrator, 'Victor Hale');
    await migrator.deliveryPartner.update({
      where: { id: victor.partnerId },
      data: { status: 'SUSPENDED', suspendedAt: new Date() },
    });
    expect(
      await sendAccountEmail({ userId: victor.userId, banId: null, kind: 'active-again' }),
    ).toBe('sent');
    const mail = mocks.sendEmail.mock.calls.at(-1)![0];
    expect(mail.text).toContain('Your partner account is still suspended');
    expect(mail.text).not.toContain('You can deliver again');
  });

  it('skips email for a demo account and while the ban is not active', async () => {
    const demo = await customerAccount(migrator, 'Demo Customer', true);
    expect(await sendAccountEmail({ userId: demo.userId, banId: null, kind: 'active-again' })).toBe(
      'skipped',
    );
    expect(
      await sendAccountEmail({ userId: uuid(), banId: null, kind: 'signed-out-everywhere' }),
    ).toBe('skipped');
  });
});
