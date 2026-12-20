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
import { toStoreWall } from '@/lib/store-time';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders, switchBrowser } from './support/browser';
import { signedInAgo, type StaffMember, staffMember } from './support/staff';

/*
 * F12 coupon admin through its Server Actions (contract §10–§12, §15): the code step, locks and
 * limits, switch and undo, delete, store credit kept read-only, uses with the demo admin's masks,
 * and who may do what.
 */

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: [] })),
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

const actions = await import('@/server/modules/coupons/actions');
const campaignActions = await import('@/server/modules/campaigns/actions');
const directory = await import('@/server/modules/coupons/directory');
const { promotionsTimings } = await import('@/server/modules/promotions/timings');

let migrator: PrismaClient;
let daniel: StaffMember;
let robin: StaffMember;
let morgan: StaffMember;
let taylor: StaffMember;
let demoAdmin: StaffMember;

const code = () => `T${uuid().replaceAll('-', '').slice(-9).toUpperCase()}`;

function terms(extra: Record<string, unknown> = {}) {
  return {
    code: { value: code(), generated: false },
    description: '20% off Thai dishes',
    discount: { kind: 'percent' as const, percent: 20, maxCents: 800 },
    cuisines: ['THAI' as const],
    minSubtotalCents: 0,
    who: 'everyone' as const,
    usageLimit: 200,
    perUserLimit: 1,
    starts: { kind: 'now' as const },
    ends: { kind: 'none' as const },
    ...extra,
  };
}

type StepUp = { method: 'totp' | 'backup'; code: string };

async function create(staff: StaffMember, extra: Record<string, unknown> = {}, stepUp?: StepUp) {
  switchBrowser(staff.browser);
  return actions.createCouponAction({
    idempotencyKey: uuid(),
    terms: terms(extra),
    ...(stepUp !== undefined && { stepUp }),
  });
}

async function update(
  staff: StaffMember,
  couponId: string,
  extra: Record<string, unknown>,
  stepUp?: StepUp,
) {
  const row = await migrator.coupon.findUniqueOrThrow({ where: { id: couponId } });
  switchBrowser(staff.browser);
  return actions.updateCouponAction({
    couponId,
    expectedVersion: row.version,
    idempotencyKey: uuid(),
    terms: terms({
      code: { value: row.code, generated: false },
      starts: { kind: 'keep' },
      ...extra,
    }),
    ...(stepUp !== undefined && { stepUp }),
  });
}

/** A customer of the given kind with one order that used `couponId` (held, for `held`). */
async function useBy(
  couponId: string,
  promoCode: string,
  options: { sample?: boolean; held?: boolean } = {},
) {
  const userId = uuid();
  const number = `T${uuid().replaceAll('-', '').slice(-7).toUpperCase()}`;
  await migrator.user.create({
    data: {
      id: userId,
      name: options.sample ? 'Sample Customer' : 'Real Customer',
      email: `use-${userId}@test.dev`,
      role: 'customer',
      isSample: options.sample ?? false,
      emailVerified: true,
    },
  });
  const placedAt = new Date(Date.now() - 60 * 60_000);
  const order = await migrator.order.create({
    data: {
      number,
      userId,
      status: options.held ? 'PENDING_PAYMENT' : 'DELIVERED',
      paymentMethod: options.held ? 'CARD' : 'CASH',
      paymentStatus: options.held ? 'UNPAID' : 'PAID',
      contactName: 'Customer',
      contactPhone: '+16175550144',
      addressText: '30 Tremont Street, Boston, MA 02108',
      addressCity: 'Boston, MA 02108',
      addressLat: 42.3584,
      addressLng: -71.0598,
      distanceKm: 1.3,
      subtotalCents: 3000,
      discountCents: 500,
      deliveryFeeCents: 264,
      taxCents: 175,
      taxRateBps: 700,
      totalCents: 2939,
      couponId,
      promoCode,
      placedAt: options.held ? null : placedAt,
      createdAt: placedAt,
    },
    select: { id: true },
  });
  await migrator.couponRedemption.create({
    data: {
      couponId,
      userId,
      orderId: order.id,
      status: options.held ? 'RESERVED' : 'REDEEMED',
      discountCents: 500,
      createdAt: placedAt,
    },
  });
  return { orderId: order.id, number };
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  daniel = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  robin = await staffMember(migrator, 'admin', { name: 'Robin Ellis' });
  morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
  taylor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
});

beforeEach(() => {
  mocks.send.mockClear();
  mocks.publish.mockClear();
});

afterAll(async () => {
  await migrator.$disconnect();
});

describe('who may (§15)', () => {
  it('keeps content editors to the picker, support to reading, and the demo admin read-only', async () => {
    switchBrowser(taylor.browser);
    expect((await actions.couponsListAction({}))?.serverError?.code).toBe('FORBIDDEN');
    const picker = await actions.pickableCouponsAction();
    expect(picker?.data?.map((p) => p.code)).toContain('KBBQ5');
    expect(picker?.data?.map((p) => p.code)).not.toContain('SUMMER25');

    switchBrowser(morgan.browser);
    const list = await actions.couponsListAction({ tab: 'on' });
    expect(list?.data?.rows.every((row) => row.actions.readOnly)).toBe(true);
    expect((await create(morgan))?.serverError?.code).toBe('FORBIDDEN');

    expect((await create(demoAdmin))?.serverError?.code).toBe('DEMO_READ_ONLY');
  });
});

describe('staff names for the demo admin (A118.4, staff acceptance S5)', () => {
  it('masks who switched a code off and who created it, sample staff too, as everywhere else', async () => {
    // Sample staff show in full to the demo admin in the database's own reads; the screens mask
    // every staff name the same way.
    const sasha = await staffMember(migrator, 'admin', { name: 'Sasha Sample', sample: true });
    const made = (await create(sasha, { cuisines: [] })).data!.coupon;
    switchBrowser(sasha.browser);
    await actions.switchCouponAction({
      couponId: made.id,
      expectedVersion: made.version,
      idempotencyKey: uuid(),
      on: false,
    });
    switchBrowser(demoAdmin.browser);
    const off = await actions.couponsListAction({ tab: 'off', q: made.code });
    const row = off?.data?.rows.find((item) => item.id === made.id);
    expect(row?.statusWords).toContain('S•••');
    expect(row?.statusWords).not.toContain('Sasha Sample');
    const view = await actions.couponAction({ couponId: made.id });
    expect(view?.data?.headerWords).toContain('created by S•••');
    expect(view?.data?.headerWords).not.toContain('Sasha Sample');
    expect(view?.data?.statusWords).not.toContain('Sasha Sample');

    switchBrowser(robin.browser);
    const named = await actions.couponAction({ couponId: made.id });
    expect(named?.data?.headerWords).toContain('created by Sasha Sample');
  });
});

describe('the code step (§12)', () => {
  it('asks for a code before a create once the window is over, and checks it', async () => {
    const fresh = await create(daniel);
    expect(fresh?.serverError).toBeUndefined();
    expect(fresh?.data?.noticeWords).toMatch(/ is created\.$/);

    await signedInAgo(migrator, robin.userId, 30);
    expect((await create(robin))?.serverError?.code).toBe('STEP_UP_REQUIRED');
    expect((await create(robin, {}, { method: 'totp', code: '000000' }))?.serverError?.code).toBe(
      'STEP_UP_INVALID',
    );
    const entered = await create(robin, {}, { method: 'totp', code: await robin.code() });
    expect(entered?.serverError).toBeUndefined();
    const event = await migrator.couponEvent.findFirstOrThrow({
      where: { couponId: entered.data!.coupon.id, kind: 'created' },
      select: { stepUp: true },
    });
    expect(event.stepUp).toBe('entered');
  });

  it('saves a change that gives less without a code, and asks for one that gives more', async () => {
    const made = (await create(daniel)).data!.coupon;
    await signedInAgo(migrator, daniel.userId, 30);
    const less = await update(daniel, made.id, { usageLimit: 100 });
    expect(less?.serverError).toBeUndefined();
    expect(less?.data?.noticeWords).toBe(`${made.code} saved.`);
    expect((await update(daniel, made.id, { usageLimit: 500 }))?.serverError?.code).toBe(
      'STEP_UP_REQUIRED',
    );
    const more = await update(
      daniel,
      made.id,
      { usageLimit: 500 },
      { method: 'totp', code: await daniel.code() },
    );
    expect(more?.serverError).toBeUndefined();
    await signedInAgo(migrator, daniel.userId, 0);
  });
});

describe('locks and limits (§9.4)', () => {
  it('locks the code and type once used, and keeps the total above the uses', async () => {
    const made = (await create(daniel, { usageLimit: 10 })).data!.coupon;
    await migrator.coupon.update({ where: { id: made.id }, data: { usedCount: 3 } });
    const renamed = await update(daniel, made.id, {
      code: { value: `${made.code}X`, generated: false },
      usageLimit: 10,
    });
    expect(renamed?.serverError).toMatchObject({
      code: 'CODE_LOCKED_AFTER_USE',
      message:
        "Used 3 times. The code and discount type can't change, because orders keep them. Create a new coupon instead.",
    });
    const below = await update(daniel, made.id, { usageLimit: 2 });
    expect(below?.serverError).toMatchObject({
      code: 'LIMIT_BELOW_USES',
      message: "3 have already used it. The total can't be lower than 3.",
    });
  });

  it('refuses a code that is taken, and CREDIT- codes', async () => {
    const taken = await create(daniel, { code: { value: 'summer25', generated: false } });
    expect(taken?.serverError?.code).toBe('CODE_TAKEN');
    expect(taken?.serverError?.message).toMatch(/^SUMMER25 is already a code \(ended /);
    const credit = await create(daniel, { code: { value: 'CREDIT-ABCD', generated: false } });
    expect(credit?.serverError?.code).toBe('INVALID_INPUT');
    expect(credit?.serverError?.message).toBe('CREDIT- is kept for store credit.');
  });
});

describe('switch, undo and delete (§11.3, §11.4)', () => {
  it('switches off with an undo, and takes the campaign showing it off the site', async () => {
    const made = (await create(daniel, { cuisines: [] })).data!.coupon;
    switchBrowser(daniel.browser);
    const preview = await actions.previewSwitchOffAction({ couponId: made.id });
    expect(preview?.data?.lines[0]).toBe(
      `Customers who try ${made.code} will read "${made.code} isn't available any more, so it can't be used."`,
    );
    switchBrowser(daniel.browser);
    const off = await actions.switchCouponAction({
      couponId: made.id,
      expectedVersion: made.version,
      idempotencyKey: uuid(),
      on: false,
    });
    expect(off?.data?.noticeWords).toBe(`${made.code} is off.`);
    expect(off?.data?.coupon.status).toBe('off');
    switchBrowser(robin.browser);
    expect(
      (await actions.undoCouponSwitchAction({ eventId: off.data!.undo!.eventId }))?.serverError
        ?.code,
    ).toBe('FORBIDDEN');
    switchBrowser(daniel.browser);
    const again = await actions.undoCouponSwitchAction({ eventId: off.data!.undo!.eventId });
    expect(again?.data?.noticeWords).toBe(`${made.code} is on again.`);
    expect(mocks.publish).toHaveBeenCalledWith(
      'private-coupons',
      'coupons.changed',
      expect.objectContaining({ id: made.id, kind: 'switched' }),
    );
  });

  it('tells open campaign screens when a code they show is switched (A103.4, staff acceptance S4)', async () => {
    // Content editors don't hear the coupon channel: the campaigns showing the code say it.
    const made = (await create(daniel, { cuisines: [] })).data!.coupon;
    const gimbap = await migrator.menuItem.findUniqueOrThrow({
      where: { slug: 'gimbap' },
      select: { id: true },
    });
    const start = toStoreWall(new Date(Date.now() + 60 * 60_000), 'America/New_York');
    const end = toStoreWall(new Date(Date.now() + 4 * 60 * 60_000), 'America/New_York');
    switchBrowser(daniel.browser);
    const showing = await campaignActions.saveCampaignAction({
      idempotencyKey: uuid(),
      placement: 'HOME_CAROUSEL',
      content: {
        title: 'Shows the code',
        subtitle: null,
        couponId: made.id,
        dishIds: [gimbap.id],
        picture: null,
        button: null,
      },
      schedule: {
        start: { kind: 'at', date: start.date, time: start.time },
        end: { date: end.date, time: end.time },
      },
      mode: 'schedule',
      order: null,
    });
    expect(showing?.serverError).toBeUndefined();
    const campaign = showing.data!.campaign;

    mocks.publish.mockClear();
    switchBrowser(daniel.browser);
    const off = await actions.switchCouponAction({
      couponId: made.id,
      expectedVersion: made.version,
      idempotencyKey: uuid(),
      on: false,
    });
    expect(off?.serverError).toBeUndefined();
    // Its own kind: the campaign wasn't saved, so no open builder reads it as someone's save.
    expect(mocks.publish).toHaveBeenCalledWith(
      'private-campaigns',
      'campaigns.changed',
      expect.objectContaining({ id: campaign.id, kind: 'coupon', version: campaign.version }),
    );

    mocks.publish.mockClear();
    switchBrowser(daniel.browser);
    const again = await actions.undoCouponSwitchAction({ eventId: off.data!.undo!.eventId });
    expect(again?.serverError).toBeUndefined();
    expect(mocks.publish).toHaveBeenCalledWith(
      'private-campaigns',
      'campaigns.changed',
      expect.objectContaining({ id: campaign.id, kind: 'coupon' }),
    );
  });

  it('answers a switch-off’s undo with the database’s clock read with its deadline', async () => {
    const made = (await create(daniel, { cuisines: [] })).data!.coupon;
    switchBrowser(daniel.browser);
    const off = await actions.switchCouponAction({
      couponId: made.id,
      expectedVersion: made.version,
      idempotencyKey: uuid(),
      on: false,
    });
    const [read] = await migrator.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const now = read!.now;
    const undo = off.data!.undo!;
    // The time left is the whole window, from one clock: until − at (design 3.1).
    expect(Date.parse(undo.until) - Date.parse(undo.at)).toBe(
      promotionsTimings().undoSeconds * 1_000,
    );
    expect(Date.parse(undo.at)).toBeLessThanOrEqual(now.getTime());
    expect(now.getTime() - Date.parse(undo.at)).toBeLessThan(3_000);
    switchBrowser(daniel.browser);
    await actions.undoCouponSwitchAction({ eventId: undo.eventId });
  });

  it('refuses switching on after the end', async () => {
    const made = (await create(daniel)).data!.coupon;
    switchBrowser(daniel.browser);
    await actions.switchCouponAction({
      couponId: made.id,
      expectedVersion: made.version,
      idempotencyKey: uuid(),
      on: false,
    });
    await migrator.coupon.update({
      where: { id: made.id },
      data: { endsAt: new Date(Date.now() - 60_000) },
    });
    switchBrowser(daniel.browser);
    const on = await actions.switchCouponAction({
      couponId: made.id,
      expectedVersion: made.version + 1,
      idempotencyKey: uuid(),
      on: true,
    });
    expect(on?.serverError?.code).toBe('COUPON_ENDED');
    expect(on?.serverError?.message).toMatch(/ ended .*\. Change its end to use it again\.$/);
  });

  it('deletes a never-used coupon and keeps one a campaign named', async () => {
    const lone = (await create(daniel)).data!.coupon;
    switchBrowser(daniel.browser);
    const deleted = await actions.deleteCouponAction({
      couponId: lone.id,
      expectedVersion: lone.version,
    });
    expect(deleted?.data?.noticeWords).toBe(`${lone.code} is deleted. The code can be used again.`);

    const named = (await create(daniel)).data!.coupon;
    switchBrowser(daniel.browser);
    const gimbap = await migrator.menuItem.findUniqueOrThrow({
      where: { slug: 'gimbap' },
      select: { id: true },
    });
    const draft = await campaignActions.saveCampaignAction({
      idempotencyKey: uuid(),
      placement: 'HOME_CAROUSEL',
      content: {
        title: 'Named it',
        subtitle: null,
        couponId: named.id,
        dishIds: [gimbap.id],
        picture: null,
        button: null,
      },
      schedule: null,
      mode: 'draft',
      order: null,
    });
    expect(draft?.serverError).toBeUndefined();
    switchBrowser(daniel.browser);
    const kept = await actions.deleteCouponAction({
      couponId: named.id,
      expectedVersion: named.version,
    });
    expect(kept?.serverError?.code).toBe('COUPON_IN_USE');
  });
});

describe('store credit stays read-only (§9.4, §10.5)', () => {
  it('refuses any write, answers 404 for its page, and never sends its code', async () => {
    const owner = await staffMember(migrator, 'customer', { name: 'Priya Shah' });
    const credit = await migrator.coupon.create({
      data: {
        code: `CREDIT-${uuid().slice(-8).toUpperCase()}`,
        type: 'FIXED',
        value: 800,
        ownerUserId: owner.userId,
        isStoreCredit: true,
      },
      select: { id: true, code: true },
    });
    switchBrowser(daniel.browser);
    const write = await actions.switchCouponAction({
      couponId: credit.id,
      expectedVersion: 1,
      idempotencyKey: uuid(),
      on: false,
    });
    expect(write?.serverError?.code).toBe('STORE_CREDIT_READ_ONLY');
    switchBrowser(daniel.browser);
    expect((await actions.couponAction({ couponId: credit.id }))?.serverError?.code).toBe(
      'NOT_FOUND',
    );
    switchBrowser(morgan.browser);
    const list = await actions.storeCreditListAction({});
    expect(list?.data?.rows.some((row) => row.couponId === credit.id)).toBe(true);
    expect(JSON.stringify(list?.data)).not.toContain(credit.code);
    expect(list?.data?.rows.find((row) => row.couponId === credit.id)?.last4Words).toBe(
      `•••• ${credit.code.slice(-4)}`,
    );
  });
});

describe('uses and figures (§10.3)', () => {
  it('counts uses set directly, and masks real customers for the demo admin', async () => {
    switchBrowser(daniel.browser);
    const first100 = (await create(daniel, { usageLimit: 100 })).data!.coupon;
    await migrator.coupon.update({ where: { id: first100.id }, data: { usedCount: 100 } });
    switchBrowser(morgan.browser);
    const figures = await actions.couponFiguresAction({ couponId: first100.id });
    expect(figures?.data).toMatchObject({ counted: 100, countedDirectly: 100, usedCount: 0 });
    expect(figures?.data?.countedWords).toBe(
      '100 uses counted · 0 with an order. The other 100 were set directly, not by orders.',
    );
    switchBrowser(demoAdmin.browser);
    const uses = await actions.couponUsesAction({ couponId: first100.id });
    expect(uses?.data?.emptyWords).toBe('No uses yet.');
    switchBrowser(taylor.browser);
    expect((await actions.couponUsesAction({ couponId: first100.id }))?.serverError?.code).toBe(
      'FORBIDDEN',
    );
  });

  it('shows the demo admin only sample and demo customers’ uses, never a real order', async () => {
    const coupon = (await create(daniel, { usageLimit: 100 })).data!.coupon;
    const real = await useBy(coupon.id, coupon.code);
    const realHeld = await useBy(coupon.id, coupon.code, { held: true });
    const sample = await useBy(coupon.id, coupon.code, { sample: true });

    switchBrowser(daniel.browser);
    const all = await actions.couponUsesAction({ couponId: coupon.id });
    expect(all?.data?.rows.map((r) => r.orderNumber).toSorted()).toEqual(
      [real.number, realHeld.number, sample.number].toSorted(),
    );

    switchBrowser(demoAdmin.browser);
    const uses = await actions.couponUsesAction({ couponId: coupon.id });
    expect(uses?.data?.rows).toHaveLength(1);
    expect(uses?.data?.rows[0]).toMatchObject({
      orderId: sample.orderId,
      orderNumber: sample.number,
      customer: { name: 'Sample Customer', masked: false },
    });
    const shown = JSON.stringify(uses?.data);
    for (const hidden of [real, realHeld]) {
      expect(shown).not.toContain(hidden.orderId);
      expect(shown).not.toContain(hidden.number);
    }
    const figures = await actions.couponFiguresAction({ couponId: coupon.id });
    expect(figures?.data).toMatchObject({ usedCount: 1, onHold: 0, countedWords: null });

    // The switch-off preview names the orders holding the code: never a real one for the demo.
    const preview = await actions.previewSwitchOffAction({ couponId: coupon.id });
    expect(JSON.stringify(preview?.data ?? preview?.serverError)).not.toContain(realHeld.number);
    switchBrowser(daniel.browser);
    const adminPreview = await actions.previewSwitchOffAction({ couponId: coupon.id });
    expect(JSON.stringify(adminPreview?.data)).toContain(realHeld.number);

    // The demo admin is told why the list is short; nobody else is.
    expect(uses?.data?.demoWords).toBe("Only sample and demo customers' uses show in the demo.");
    expect(figures?.data?.demoWords).toBe("Only sample and demo customers' uses show in the demo.");
    expect(all?.data?.demoWords).toBeNull();
  });
});

describe('the coupon page reads (design review)', () => {
  it('says what customers see for a saved coupon whose start is kept (A112.2)', async () => {
    const made = (
      await create(daniel, {
        discount: { kind: 'amount', cents: 500 },
        cuisines: ['KOREAN'],
        minSubtotalCents: 2500,
      })
    ).data!.coupon;
    const keep = (extra: Record<string, unknown>) =>
      terms({
        code: { value: made.code, generated: false },
        discount: { kind: 'amount', cents: 500 },
        cuisines: ['KOREAN'],
        starts: { kind: 'keep' },
        ...extra,
      });
    for (const staff of [daniel, morgan]) {
      switchBrowser(staff.browser);
      const words = await actions.previewCustomerWordsAction({
        couponId: made.id,
        terms: keep({ minSubtotalCents: 2600 }),
      });
      expect(words?.serverError).toBeUndefined();
      expect(words?.data?.offerWords?.code).toBe(made.code);
      expect(words?.data?.cartLineWords).toBe(`Promo · ${made.code} −$5.00`);
      expect(words?.data?.refusals).toContain(
        `${made.code} needs $26.00 of Korean dishes. You have $13.00, so add $13.00 more.`,
      );
    }
    // A kept start needs the coupon it keeps: someone else's personal code is no answer.
    switchBrowser(morgan.browser);
    const missing = await actions.previewCustomerWordsAction({ couponId: uuid(), terms: keep({}) });
    expect(missing?.serverError?.code).toBe('NOT_FOUND');
  });

  it('counts store credit on every tab', async () => {
    const owner = await staffMember(migrator, 'customer', { name: 'Ana Lopes' });
    await migrator.coupon.create({
      data: {
        code: `CREDIT-${uuid().slice(-8).toUpperCase()}`,
        type: 'FIXED',
        value: 500,
        ownerUserId: owner.userId,
        isStoreCredit: true,
      },
    });
    switchBrowser(morgan.browser);
    const credit = await actions.couponsListAction({ tab: 'credit' });
    const on = await actions.couponsListAction({ tab: 'on' });
    const searched = await actions.couponsListAction({ tab: 'credit', q: 'nobody-at-all' });
    expect(credit?.data?.counts.credit).toBeGreaterThan(0);
    expect(on?.data?.counts.credit).toBe(credit?.data?.counts.credit);
    expect(searched?.data?.counts.credit).toBe(credit?.data?.counts.credit);
  });
});

// ------------------------------------------------------------------ the database's clock

/** Holds this server's clock `ms` off the database's (a container's clock drifts). */
async function skewAppClock(ms: number) {
  const [read] = await migrator.$queryRaw<{ now: Date }[]>`SELECT app_now() AS now`;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(read!.now.getTime() + ms);
}

describe('the database’s clock decides at a period edge', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts a code made to start now by the database’s clock when this server’s clock is 2 s ahead', async () => {
    await skewAppClock(2_000);
    const made = await create(daniel);
    expect(made?.serverError).toBeUndefined();
    expect(made.data!.coupon.status).toBe('on');
    const [stored] = await migrator.$queryRaw<{ started: boolean }[]>`
      SELECT starts_at <= app_now() AS started FROM coupons WHERE id = ${made.data!.coupon.id}::uuid`;
    expect(stored?.started).toBe(true);
  });

  it('reads a start the database has reached as on when this server’s clock is 2 s behind', async () => {
    const made = (await create(daniel)).data!.coupon;
    await skewAppClock(-2_000);
    await migrator.$executeRaw`UPDATE coupons SET starts_at = app_now() WHERE id = ${made.id}::uuid`;
    const [row] = await directory.getCouponRows(daniel.actor, [made.id]);
    expect(row?.status).toBe('on');
    switchBrowser(taylor.browser);
    const picker = await actions.pickableCouponsAction();
    expect(picker?.data?.find((c) => c.id === made.id)?.status).toBe('on');
  });

  it('reads an end the database hasn’t reached as on when this server’s clock is 2 s ahead', async () => {
    const made = (await create(daniel)).data!.coupon;
    await skewAppClock(2_000);
    await migrator.$executeRaw`UPDATE coupons SET ends_at = app_now() + interval '1 second' WHERE id = ${made.id}::uuid`;
    const view = await directory.getCouponView(daniel.actor, made.id);
    expect(view.status).toBe('on');
    switchBrowser(taylor.browser);
    const picker = await actions.pickableCouponsAction();
    expect(picker?.data?.find((c) => c.id === made.id)?.status).toBe('on');
  });
});
