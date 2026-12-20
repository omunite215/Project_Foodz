import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import type { DishContentView } from '@/server/modules/dishes/schema';
import { inTurn } from '@/server/modules/promotions/in-turn';
import { redis } from '@/server/redis';
import type { RateLimitPolicy } from '@/server/security/rate-limit';
import { seedCatalog } from '../../prisma/seeding';
import { newBrowser, nextHeaders, switchBrowser } from './support/browser';
import { untilUndoEnds } from './support/menu-states';
import { fixtureOrderNumber } from './support/order-number';
import { signedInAgo, type StaffMember, staffMember } from './support/staff';

/*
 * F12.5's menu admin through its Server Actions (contract §4, §5, §11, §12, §21): who may do
 * what, the list and its search, saves and their problems, the price and its code, put on, hide,
 * put back, delete, the menu order, sold out from here, Undo, and what each write announces.
 */

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: [] })),
  expire: vi.fn<typeof import('@/server/modules/orders/payment-sync').expireUnpaidOrder>(),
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
// The real expiry, unless a test makes Stripe fail for one call.
vi.mock('@/server/modules/orders/payment-sync', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/modules/orders/payment-sync')>();
  mocks.expire.mockImplementation(real.expireUnpaidOrder);
  return { ...real, expireUnpaidOrder: mocks.expire };
});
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

const actions = await import('@/server/modules/dishes/actions');
const service = await import('@/server/modules/dishes/service');
const { logger } = await import('@/server/logger');

const TAG = uuid().slice(-6);

let migrator: PrismaClient;
let daniel: StaffMember;
let taylor: StaffMember;
let alex: StaffMember;
let morgan: StaffMember;
let mila: StaffMember;
let demoAdmin: StaffMember;
let noCode: StaffMember;
let kimchi: string;
let phoBo: string;
const made: string[] = [];
const orderIds: string[] = [];
const uploadIds: string[] = [];

const announced = (event: string) =>
  mocks.publish.mock.calls
    .filter(([, name]) => name === event)
    .map(([channel, , data]) => ({ channel, data: data as Record<string, unknown> }));

const sentNamed = (name: string) =>
  mocks.send.mock.calls
    .map(([event]) => event as { name: string; id?: string; data: unknown })
    .filter((event) => event.name === name);

let n = 0;
function content(extra: Record<string, unknown> = {}) {
  n += 1;
  // Three digits each, so no dish's name or address holds another's as a substring.
  const nth = String(n).padStart(3, '0');
  return {
    title: `Menu suite ${TAG} ${nth}`,
    slug: `menu-suite-${TAG}-${nth}`,
    description: 'A dish the action suite saves, prices, hides and puts back.',
    cuisine: 'KOREAN',
    priceCents: 1299,
    prepMinutes: 15,
    flavors: ['Sesame oil'],
    tags: [],
    isSpecial: false,
    photos: [],
    ...extra,
  };
}

/** Published content has no price: it changes through Change price. */
const editOf = (view: DishContentView, extra: Record<string, unknown> = {}) => ({
  title: view.title,
  slug: view.slug,
  description: view.description,
  cuisine: view.cuisine,
  prepMinutes: view.prepMinutes,
  flavors: view.flavors,
  tags: view.tags,
  isSpecial: view.isSpecial,
  photos: [],
  ...extra,
});

async function save(staff: StaffMember, input: Record<string, unknown> = {}) {
  switchBrowser(staff.browser);
  return actions.saveDishAction({
    idempotencyKey: uuid(),
    mode: 'draft',
    content: content(),
    ...input,
  } as never);
}

async function dish(mode: 'draft' | 'put-on' = 'draft', extra: Record<string, unknown> = {}) {
  const result = await save(taylor, { mode, content: content(extra) });
  expect(result?.serverError).toBeUndefined();
  made.push(result.data!.dishId);
  return result.data!;
}

const key = () => ({ idempotencyKey: uuid() });

async function unpaidOrder(dishId: string, title: string, userId?: string) {
  const order = await migrator.order.create({
    data: {
      number: await fixtureOrderNumber(migrator, 20_000_000),
      userId: userId ?? mila.userId,
      status: 'PENDING_PAYMENT',
      paymentMethod: 'CARD',
      contactName: 'Maya Lopez',
      contactPhone: '+16175550142',
      addressText: '12 Peterborough Street, Boston, MA 02215',
      addressLine1: '12 Peterborough Street',
      addressCity: 'Boston, MA 02215',
      addressLat: 42.346712,
      addressLng: -71.097234,
      distanceKm: 4.3,
      subtotalCents: 1299,
      deliveryFeeCents: 414,
      taxCents: 91,
      totalCents: 1804,
      items: {
        create: [{ menuItemId: dishId, title, unitPriceCents: 1299, quantity: 1, flavors: [] }],
      },
    },
    select: { id: true, number: true },
  });
  orderIds.push(order.id);
  return order;
}

/** A cut-out the member uploaded and the pipeline accepted. */
async function cutOut(owner: StaffMember) {
  const row = await migrator.upload.create({
    data: {
      key: `menu-image/${uuid()}.webp`,
      bucket: 'PUBLIC',
      purpose: 'MENU_IMAGE',
      status: 'READY',
      ownerId: owner.userId,
      contentType: 'image/webp',
      sizeBytes: 4096,
      width: 1200,
      height: 1200,
      shape: 'cutout',
    },
    select: { id: true },
  });
  uploadIds.push(row.id);
  return row.id;
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  daniel = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  taylor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  alex = await staffMember(migrator, 'kitchen', { name: 'Alex Kim' });
  morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
  mila = await staffMember(migrator, 'customer', { name: 'Mila Novak' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
  noCode = await staffMember(migrator, 'admin', { name: 'New Admin', twoFactor: false });
  const ids = await migrator.menuItem.findMany({
    where: { slug: { in: ['kimchi', 'pho-bo'] } },
    select: { id: true, slug: true },
  });
  kimchi = ids.find((row) => row.slug === 'kimchi')!.id;
  phoBo = ids.find((row) => row.slug === 'pho-bo')!.id;
}, 120_000);

beforeEach(() => {
  mocks.send.mockClear();
  mocks.publish.mockClear();
});

afterAll(async () => {
  await migrator.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
  await migrator.order.deleteMany({ where: { id: { in: orderIds } } });
  await migrator.favorite.deleteMany({ where: { menuItemId: { in: made } } });
  await migrator.menuItem.deleteMany({ where: { id: { in: made } } });
  await migrator.upload.deleteMany({ where: { id: { in: uploadIds } } });
  await migrator.$disconnect();
  await redis.quit();
});

// ------------------------------------------------------------------ who may (§11)

describe('who may read and change the menu (§11)', () => {
  it('refuses the kitchen, support and customers, signs guests out and asks for two-factor', async () => {
    for (const who of [alex, morgan, mila]) {
      switchBrowser(who.browser);
      expect((await actions.dishesListAction({}))?.serverError?.code).toBe('FORBIDDEN');
      expect((await actions.dishAction({ dishId: kimchi }))?.serverError?.code).toBe('FORBIDDEN');
      expect((await actions.menuOrderAction({}))?.serverError?.code).toBe('FORBIDDEN');
      expect((await save(who))?.serverError?.code).toBe('FORBIDDEN');
      expect(
        (await actions.setDishSoldOutAction({ dishId: kimchi, available: false, ...key() }))
          ?.serverError?.code,
      ).toBe('FORBIDDEN');
    }
    switchBrowser(newBrowser());
    expect((await actions.dishesListAction({}))?.serverError?.code).toBe('UNAUTHENTICATED');
    switchBrowser(noCode.browser);
    expect((await actions.dishesListAction({}))?.serverError?.code).toBe('TWO_FACTOR_REQUIRED');
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it('lets the demo admin read, with names masked, and change nothing', async () => {
    const mine = await dish();
    mocks.publish.mockClear();
    switchBrowser(demoAdmin.browser);
    const list = await actions.dishesListAction({ tab: 'drafts', q: mine.view.title });
    expect(list?.serverError).toBeUndefined();
    expect(list?.data?.readOnly).toBe(true);
    const row = list?.data?.rows.find((entry) => entry.id === mine.dishId);
    expect(row?.editedBy).not.toBe(taylor.name);
    expect(row?.editedBy.startsWith('T')).toBe(true);
    expect(row?.actions).toMatchObject({ readOnly: true, putOn: false, delete: false, open: true });
    const page = await actions.dishAction({ dishId: mine.dishId });
    expect(page?.data?.editedByName).not.toBe(taylor.name);
    expect(page?.data?.actions.readOnly).toBe(true);
    expect((await actions.dishFormContextAction({}))?.data?.readOnly).toBe(true);

    expect((await save(demoAdmin))?.serverError?.code).toBe('DEMO_READ_ONLY');
    for (const refused of [
      await actions.putDishOnMenuAction({ dishId: mine.dishId, ...key() }),
      await actions.deleteDishAction({ dishId: mine.dishId, expectedVersion: 1 }),
      await actions.setDishSoldOutAction({ dishId: kimchi, available: false, ...key() }),
      await actions.undoDishAction({ eventId: uuid() }),
    ]) {
      expect(refused?.serverError?.code).toBe('DEMO_READ_ONLY');
    }
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("keeps prices, deletes and the kitchen's switch from a content editor", async () => {
    switchBrowser(taylor.browser);
    const price = await actions.changeDishPriceAction({
      dishId: kimchi,
      fromPriceCents: 899,
      priceCents: 999,
      ...key(),
    });
    expect(price?.serverError?.code).toBe('PRICE_NOT_ALLOWED');
    expect(
      (await actions.deleteDishAction({ dishId: kimchi, expectedVersion: 1 }))?.serverError?.code,
    ).toBe('FORBIDDEN');
    expect(
      (await actions.setDishSoldOutAction({ dishId: kimchi, available: false, ...key() }))
        ?.serverError?.code,
    ).toBe('FORBIDDEN');
    const impact = await actions.dishImpactAction({
      dishId: kimchi,
      change: { kind: 'price', priceCents: 999 },
    });
    expect(impact?.serverError?.code).toBe('FORBIDDEN');
    const hideImpact = await actions.dishImpactAction({ dishId: kimchi, change: { kind: 'hide' } });
    expect(hideImpact?.serverError).toBeUndefined();
    const context = await actions.dishFormContextAction({});
    expect(context?.data).toMatchObject({ canSetPrice: true, readOnly: false });
  });
});

// ------------------------------------------------------------------ reads (§5)

describe('the list, the dish and the checks (§5)', () => {
  it('lists the tabs with counts, finds "pho" without its accents, and offers another tab', async () => {
    const draft = await dish();
    switchBrowser(daniel.browser);
    const all = await actions.dishesListAction({});
    expect(all?.data?.query).toMatchObject({ tab: 'on', sort: 'menu' });
    expect(all?.data?.counts.on).toBeGreaterThanOrEqual(20);
    expect(all?.data?.counts.drafts).toBeGreaterThanOrEqual(1);
    expect(all?.data?.problems).not.toBeNull();
    expect(all?.data?.rows.every((row) => row.state === 'on')).toBe(true);

    const pho = await actions.dishesListAction({ q: 'pho' });
    expect(pho?.data?.rows.map((row) => row.id)).toContain(phoBo);

    const elsewhere = await actions.dishesListAction({ tab: 'on', q: draft.view.title });
    expect(elsewhere?.data?.rows).toEqual([]);
    expect(elsewhere?.data?.otherTabMatches).toMatchObject({ tab: 'drafts', count: 1 });
    const drafts = await actions.dishesListAction({ tab: 'drafts', q: draft.view.title });
    expect(drafts?.data?.rows.map((row) => row.id)).toEqual([draft.dishId]);
    expect(drafts?.data?.rows[0]).toMatchObject({
      state: 'draft',
      editedBy: taylor.name,
      actions: { putOn: true, hide: false, delete: true, readOnly: false },
    });
  });

  it('falls back on unknown filters and matches a search of wildcards literally', async () => {
    switchBrowser(daniel.browser);
    const odd = await actions.dishesListAction({
      tab: 'nope',
      sort: 'nope',
      page: 99,
      tags: ['nope'],
    } as never);
    expect(odd?.data?.query).toMatchObject({ tab: 'on', page: 1, tags: [], sort: 'menu' });
    const wild = await actions.dishesListAction({ tab: 'all', q: '%_\\'.repeat(66) });
    expect(wild?.data?.rows).toEqual([]);
    expect(
      (await actions.dishesListAction({ q: 'x'.repeat(201) }))?.validationErrors,
    ).toBeDefined();
    expect(
      (await actions.dishFormContextAction({ extra: 1 } as never))?.validationErrors,
    ).toBeDefined();
  });

  it('opens a dish, and answers NOT_FOUND for one that does not exist', async () => {
    switchBrowser(taylor.browser);
    const page = await actions.dishAction({ dishId: kimchi });
    expect(page?.data).toMatchObject({
      id: kimchi,
      slug: 'kimchi',
      state: 'on',
      priceLocked: true,
    });
    expect((await actions.dishAction({ dishId: uuid() }))?.serverError?.code).toBe('NOT_FOUND');
    expect((await actions.dishAction({ dishId: 'kimchi' }))?.validationErrors).toBeDefined();
  });

  it('checks a name and an address as they are typed', async () => {
    switchBrowser(taylor.browser);
    const taken = await actions.checkDishNameAction({ name: 'Pho Bo' });
    expect(taken?.data).toMatchObject({
      ok: false,
      problem: { code: 'NAME_TAKEN', link: { dishId: phoBo, title: 'Phở Bò' } },
    });
    expect((await actions.checkDishNameAction({ name: 'Phở Bò', dishId: phoBo }))?.data?.ok).toBe(
      true,
    );
    const script = await actions.checkDishNameAction({ name: '<img src=x onerror=alert(1)>' });
    expect(script?.data?.ok).toBe(true);

    const address = await actions.checkDishAddressAction({ slug: 'Kimchi' });
    expect(address?.data).toMatchObject({
      ok: false,
      problem: { code: 'SLUG_TAKEN', suggestion: 'kimchi-2' },
    });
    for (const slug of ['pad thai', '-x', 'x-', '../admin', '%2F', 'k'.repeat(61)]) {
      const bad = await actions.checkDishAddressAction({ slug });
      expect(bad?.data).toMatchObject({ ok: false, problem: { code: 'SLUG_INVALID' } });
    }
    const free = await actions.checkDishAddressAction({ slug: `free-${TAG}` });
    expect(free?.data).toEqual({ ok: true, words: `/menu/free-${TAG} is free.` });
  });
});

// ------------------------------------------------------------------ saves (§4.2, §4.3)

describe('saving a dish (§4.2)', () => {
  it('creates a draft once per key and announces it to menu screens only', async () => {
    const idempotencyKey = uuid();
    const input = { idempotencyKey, mode: 'draft', content: content() };
    const first = await save(taylor, input);
    expect(first?.serverError).toBeUndefined();
    made.push(first.data!.dishId);
    expect(first?.data).toMatchObject({
      created: true,
      replayed: false,
      state: 'draft',
      version: 1,
      notice: 'Saved as a draft.',
      undo: null,
    });
    expect(first?.data?.view.saveModes).toContain('put-on');
    expect(announced('menu.changed')).toEqual([
      {
        channel: 'private-menu',
        data: expect.objectContaining({ dishId: first.data!.dishId, kind: 'created' }),
      },
    ]);
    expect(announced('menu.dish-back')).toEqual([]);

    mocks.publish.mockClear();
    const again = await save(taylor, input);
    expect(again?.data).toMatchObject({ dishId: first.data!.dishId, replayed: true });
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it('makes one dish from many presses of one key', async () => {
    const input = { idempotencyKey: uuid(), mode: 'draft', content: content() };
    switchBrowser(taylor.browser);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => actions.saveDishAction(input as never)),
    );
    const ids = new Set(results.map((result) => result?.data?.dishId));
    expect(ids.size).toBe(1);
    made.push(...[...ids].filter((id): id is string => typeof id === 'string'));
    expect(await migrator.menuItem.count({ where: { title: input.content.title } })).toBe(1);
  });

  it('answers every problem together, with the holder and a free address', async () => {
    const result = await save(taylor, {
      content: content({ title: 'Pho Bo', slug: 'kimchi', flavors: ['Garlic', 'garlic'] }),
    });
    expect(result?.serverError?.code).toBe('INVALID_INPUT');
    const problems = result?.serverError?.details?.problems as {
      field: string;
      code: string;
      link?: unknown;
      suggestion?: string;
    }[];
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'title',
          code: 'NAME_TAKEN',
          link: { dishId: phoBo, title: 'Phở Bò' },
        }),
        expect.objectContaining({ field: 'slug', code: 'SLUG_TAKEN', suggestion: 'kimchi-2' }),
        expect.objectContaining({ code: 'FLAVOR_DUPLICATE' }),
      ]),
    );
    expect(result?.serverError?.fieldErrors?.title).toHaveLength(1);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("refuses the kitchen's switch in the form, a mode that doesn't fit, and a price on a published dish", async () => {
    const withSwitch = await save(taylor, { content: { ...content(), isAvailable: false } });
    expect(withSwitch?.validationErrors).toMatchObject({
      content: { isAvailable: { _errors: ["You can't change that here."] } },
    });
    const outer = await save(taylor, { soldOutAt: new Date().toISOString() });
    expect(outer?.validationErrors).toMatchObject({
      soldOutAt: { _errors: ["You can't change that here."] },
    });
    expect((await save(taylor, { mode: 'save' }))?.validationErrors).toBeDefined();

    const live = await dish('put-on');
    const asEditor = await save(taylor, {
      dishId: live.dishId,
      expectedVersion: live.version,
      mode: 'save',
      content: editOf(live.view, { priceCents: 999 }),
    });
    expect(asEditor?.serverError?.code).toBe('PRICE_NOT_ALLOWED');
    const asAdmin = await save(daniel, {
      dishId: live.dishId,
      expectedVersion: live.version,
      mode: 'save',
      content: editOf(live.view, { priceCents: 999 }),
    });
    expect(asAdmin?.serverError?.code).toBe('FIELD_NOT_ALLOWED');
    expect(
      (
        await save(daniel, {
          dishId: live.dishId,
          expectedVersion: live.version,
          mode: 'draft',
          content: editOf(live.view),
        })
      )?.serverError?.code,
    ).toBe('INVALID_STATE');
  });

  it('refuses a stale save with the newer values and who saved them', async () => {
    const draft = await dish();
    const first = await save(daniel, {
      dishId: draft.dishId,
      expectedVersion: 1,
      content: content({
        title: draft.view.title,
        slug: draft.slug,
        description: 'Saved by the admin first, with more detail.',
      }),
    });
    expect(first?.data).toMatchObject({ version: 2, notice: 'Saved as a draft.' });
    const stale = await save(taylor, {
      dishId: draft.dishId,
      expectedVersion: 1,
      content: content({ title: draft.view.title, slug: draft.slug }),
    });
    expect(stale?.serverError?.code).toBe('STALE_VERSION');
    expect(stale?.serverError?.details?.latest).toMatchObject({
      version: 2,
      byName: daniel.name,
      description: 'Saved by the admin first, with more detail.',
      fields: expect.arrayContaining(['description']),
    });
  });

  it('keeps the old address of a dish on the menu, findable, and free only for itself', async () => {
    const live = await dish('put-on');
    const oldSlug = live.slug;
    const newSlug = `moved-${TAG}`;
    const renamed = await save(taylor, {
      dishId: live.dishId,
      expectedVersion: live.version,
      mode: 'save',
      content: editOf(live.view, { slug: newSlug }),
    });
    expect(renamed?.serverError).toBeUndefined();
    expect(renamed?.data).toMatchObject({
      slug: newSlug,
      state: 'on',
      notice: "Changes saved. They're on the site now.",
    });
    expect(renamed?.data?.view.oldSlugs.map((entry) => entry.slug)).toEqual([oldSlug]);

    switchBrowser(taylor.browser);
    const found = await actions.dishesListAction({ q: oldSlug });
    expect(found?.data?.rows.find((row) => row.id === live.dishId)?.matchedOldSlug).toBe(oldSlug);
    const other = await actions.checkDishAddressAction({ slug: oldSlug });
    expect(other?.data).toMatchObject({ ok: false, problem: { code: 'SLUG_WAS_USED' } });
    const own = await actions.checkDishAddressAction({ slug: oldSlug, dishId: live.dishId });
    expect(own?.data?.ok).toBe(true);
  });

  it('duplicates a dish as a draft named for the first free copy', async () => {
    const source = await dish();
    switchBrowser(taylor.browser);
    const input = { dishId: source.dishId, ...key() };
    const copy = await actions.duplicateDishAction(input);
    expect(copy?.serverError).toBeUndefined();
    made.push(copy.data!.dishId);
    expect(copy?.data).toMatchObject({ state: 'draft', created: true });
    expect(copy?.data?.view.title).toBe(`Copy of ${source.view.title}`);
    const second = await actions.duplicateDishAction({ dishId: source.dishId, ...key() });
    made.push(second.data!.dishId);
    expect(second?.data?.view.title).toBe(`Copy of ${source.view.title} 2`);
    expect((await actions.duplicateDishAction(input))?.data?.dishId).toBe(copy.data!.dishId);
    expect(
      (await actions.duplicateDishAction({ dishId: uuid(), ...key() }))?.serverError?.code,
    ).toBe('NOT_FOUND');
  });
});

// ------------------------------------------------------------------ the price (§4.4)

describe('changing the price (§4.4)', () => {
  it('raises without a code, checks big changes, and asks a code for a cut', async () => {
    // Signed in long enough ago that the sign-in no longer counts as a fresh code.
    await signedInAgo(migrator, daniel.userId, 30);
    const live = await dish('put-on');
    switchBrowser(daniel.browser);
    const draft = await dish();
    switchBrowser(daniel.browser);
    expect(
      (
        await actions.changeDishPriceAction({
          dishId: draft.dishId,
          fromPriceCents: 1299,
          priceCents: 1399,
          ...key(),
        })
      )?.serverError?.code,
    ).toBe('INVALID_STATE');

    mocks.publish.mockClear();
    const riseKey = key();
    const rise = await actions.changeDishPriceAction({
      dishId: live.dishId,
      fromPriceCents: 1299,
      priceCents: 1399,
      ...riseKey,
    });
    expect(rise?.serverError).toBeUndefined();
    expect(rise?.data).toMatchObject({
      priceCents: 1399,
      fromPriceCents: 1299,
      notice: `${live.view.title} is now $13.99.`,
      replayed: false,
      undo: { step: 'price' },
    });
    expect(announced('menu.changed')[0]?.data).toMatchObject({
      dishId: live.dishId,
      kind: 'price',
    });
    const replay = await actions.changeDishPriceAction({
      dishId: live.dishId,
      fromPriceCents: 1299,
      priceCents: 1399,
      ...riseKey,
    });
    expect(replay?.data).toMatchObject({ priceCents: 1399, replayed: true });

    const same = await actions.changeDishPriceAction({
      dishId: live.dishId,
      fromPriceCents: 1399,
      priceCents: 1399,
      ...key(),
    });
    expect(same?.serverError?.code).toBe('INVALID_INPUT');
    const moved = await actions.changeDishPriceAction({
      dishId: live.dishId,
      fromPriceCents: 1299,
      priceCents: 1499,
      ...key(),
    });
    expect(moved?.serverError?.code).toBe('IMPACT_CHANGED');
    expect(moved?.serverError?.details?.closeOnly).toBe(false);
    const typo = await actions.changeDishPriceAction({
      dishId: live.dishId,
      fromPriceCents: 1399,
      priceCents: 139,
      ...key(),
    });
    expect(typo?.serverError?.code).toBe('PRICE_CHECK_NEEDED');
    expect(
      (
        await actions.changeDishPriceAction({
          dishId: live.dishId,
          fromPriceCents: 1399,
          priceCents: 49,
          ...key(),
        })
      )?.validationErrors,
    ).toBeDefined();

    mocks.publish.mockClear();
    const noCodeCut = await actions.changeDishPriceAction({
      dishId: live.dishId,
      fromPriceCents: 1399,
      priceCents: 1199,
      ...key(),
    });
    expect(noCodeCut?.serverError?.code).toBe('STEP_UP_REQUIRED');
    expect(noCodeCut?.serverError?.details).toMatchObject({ action: 'menu' });
    expect(mocks.publish).not.toHaveBeenCalled();
    const cut = await actions.changeDishPriceAction({
      dishId: live.dishId,
      fromPriceCents: 1399,
      priceCents: 1199,
      stepUp: { method: 'totp', code: await daniel.code() },
      ...key(),
    });
    expect(cut?.data).toMatchObject({ priceCents: 1199 });
    // Inside the window, the next cut needs no code.
    const next = await actions.changeDishPriceAction({
      dishId: live.dishId,
      fromPriceCents: 1199,
      priceCents: 1099,
      ...key(),
    });
    expect(next?.data).toMatchObject({ priceCents: 1099 });

    // Undo of an older price after a newer one is refused; the newest goes back.
    const older = await actions.undoDishAction({ eventId: cut.data!.undo!.eventId });
    expect(older?.serverError?.code).toBe('IMPACT_CHANGED');
    const undone = await actions.undoDishAction({ eventId: next.data!.undo!.eventId });
    expect(undone?.data).toMatchObject({ step: 'price', dishId: live.dishId });
    expect(
      (await migrator.menuItem.findUniqueOrThrow({ where: { id: live.dishId } })).priceCents,
    ).toBe(1199);

    const history = await actions.dishHistoryAction({ dishId: live.dishId });
    const prices = history?.data?.entries.filter((entry) => entry.kind === 'price-changed') ?? [];
    expect(prices.map((entry) => entry.stepUpPassed)).toEqual([true, true, false]);
    expect(history?.data?.entries[0]).toMatchObject({ kind: 'undone', undo: true });
  });
});

// ------------------------------------------------------------------ state (§4.5)

describe('put on, hide and put back (§4.5)', () => {
  it('puts a draft on at the end of its tab, and Undo returns it to a draft', async () => {
    const draft = await dish();
    switchBrowser(taylor.browser);
    const input = { dishId: draft.dishId, ...key() };
    const on = await actions.putDishOnMenuAction(input);
    expect(on?.serverError).toBeUndefined();
    expect(on?.data).toMatchObject({
      state: 'on',
      notice: `${draft.view.title} is on the menu.`,
      undo: { step: 'put-on', label: expect.any(String) },
    });
    expect(on?.data?.row?.positionWords).toMatch(/in Korean$/);
    expect(announced('menu.dish-back')).toEqual([
      { channel: 'private-ops', data: expect.objectContaining({ dishId: draft.dishId }) },
    ]);
    expect((await actions.putDishOnMenuAction(input))?.data?.replayed).toBe(true);

    switchBrowser(daniel.browser);
    const notMine = await actions.undoDishAction({ eventId: on.data!.undo!.eventId });
    expect(notMine?.serverError?.code).toBe('FORBIDDEN');
    switchBrowser(taylor.browser);
    const back = await actions.undoDishAction({ eventId: on.data!.undo!.eventId });
    expect(back?.data).toMatchObject({
      step: 'put-on',
      notice: `${draft.view.title} is back to a draft.`,
    });
    expect(back?.data?.row?.state).toBe('draft');
    expect(
      (await actions.undoDishAction({ eventId: on.data!.undo!.eventId }))?.data?.replayed,
    ).toBe(true);
    expect((await actions.undoDishAction({ eventId: uuid() }))?.serverError?.code).toBe(
      'NOT_FOUND',
    );
  });

  it('saves a draft with an uncredited photo, and refuses to put it on until credited', async () => {
    const upload = await cutOut(taylor);
    const photo = { kind: 'new', uploadId: upload, alt: '', decorative: true, credit: null };
    const someoneElses = await save(taylor, {
      content: content({ photos: [{ ...photo, uploadId: await cutOut(daniel) }] }),
    });
    expect(someoneElses?.serverError?.details?.problems).toEqual([
      expect.objectContaining({ field: 'photos.0', code: 'PHOTO_NOT_USABLE' }),
    ]);
    const saved = await save(taylor, { content: content({ photos: [photo] }) });
    expect(saved?.serverError).toBeUndefined();
    made.push(saved.data!.dishId);
    expect(saved?.data?.view.photos).toEqual([
      expect.objectContaining({
        uploadId: upload,
        madeAs: 'cutout',
        decorative: true,
        credit: null,
      }),
    ]);
    const refused = await actions.putDishOnMenuAction({ dishId: saved.data!.dishId, ...key() });
    expect(refused?.serverError?.code).toBe('NOT_READY');
    expect(refused?.serverError?.details?.missing).toEqual([
      expect.objectContaining({ field: 'photos.0.credit' }),
    ]);
    expect(announced('menu.dish-back')).toEqual([]);
  });

  it('hides a dish, refuses a second hide, and puts it back', async () => {
    const live = await dish('put-on');
    mocks.publish.mockClear();
    switchBrowser(taylor.browser);
    const hidden = await actions.hideDishAction({
      dishId: live.dishId,
      reason: 'Out of season',
      kitchenCanMake: null,
      expectedUnpaidOrderIds: [],
      ...key(),
    });
    expect(hidden?.serverError).toBeUndefined();
    expect(hidden?.data).toMatchObject({
      state: 'hidden',
      notice: `${live.view.title} is hidden. It's off the menu.`,
      cancelled: [],
      undo: { step: 'hidden' },
    });
    expect(hidden?.data?.row?.hidden).toMatchObject({
      reason: 'Out of season',
      byName: taylor.name,
    });
    expect(announced('menu.dish-left')).toEqual([
      { channel: 'private-ops', data: expect.objectContaining({ dishId: live.dishId }) },
    ]);
    expect(announced('menu.changed')[0]?.data).toEqual({
      dishId: live.dishId,
      cuisine: 'KOREAN',
      kind: 'hidden',
      version: expect.any(Number),
      at: expect.any(String),
    });

    const again = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: null,
      expectedUnpaidOrderIds: [],
      ...key(),
    });
    expect(again?.serverError?.code).toBe('INVALID_STATE');
    const putOn = await actions.putDishOnMenuAction({ dishId: live.dishId, ...key() });
    expect(putOn?.serverError?.code).toBe('INVALID_STATE');

    const back = await actions.putDishBackAction({ dishId: live.dishId, ...key() });
    expect(back?.data).toMatchObject({
      state: 'on',
      notice: `${live.view.title} is back on the menu.`,
    });
    expect(
      (
        await actions.hideDishAction({
          dishId: live.dishId,
          reason: 'x'.repeat(201),
          kitchenCanMake: null,
          expectedUnpaidOrderIds: [],
          ...key(),
        })
      )?.validationErrors,
    ).toBeDefined();
  });

  it('asks about card orders waiting for payment before hiding, and lets them pay on "Yes"', async () => {
    const live = await dish('put-on');
    const order = await unpaidOrder(live.dishId, live.view.title);
    switchBrowser(taylor.browser);
    const changed = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: null,
      expectedUnpaidOrderIds: [],
      ...key(),
    });
    expect(changed?.serverError?.code).toBe('IMPACT_CHANGED');
    const impact = changed?.serverError?.details?.impact as { unpaidOrders: unknown[] };
    expect(impact.unpaidOrders).toEqual([{ id: order.id, number: order.number }]);

    const foreign = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: false,
      expectedUnpaidOrderIds: [uuid()],
      ...key(),
    });
    expect(foreign?.serverError?.code).toBe('IMPACT_CHANGED');
    const asked = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: null,
      expectedUnpaidOrderIds: [order.id],
      ...key(),
    });
    expect(asked?.serverError?.code).toBe('KITCHEN_ANSWER_NEEDED');
    expect((await migrator.menuItem.findUniqueOrThrow({ where: { id: live.dishId } })).onMenu).toBe(
      true,
    );

    const yes = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: true,
      expectedUnpaidOrderIds: [order.id],
      ...key(),
    });
    expect(yes?.data).toMatchObject({ state: 'hidden', cancelled: [], pending: [] });
    const still = await migrator.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(still.status).toBe('PENDING_PAYMENT');
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('cancels the waiting card orders on "No", as the system, and audits each with who hid it', async () => {
    const live = await dish('put-on');
    const order = await unpaidOrder(live.dishId, live.view.title);
    switchBrowser(taylor.browser);
    const no = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: false,
      expectedUnpaidOrderIds: [order.id],
      ...key(),
    });
    expect(no?.serverError).toBeUndefined();
    expect(no?.data).toMatchObject({
      state: 'hidden',
      cancelled: [{ number: order.number }],
      paidMeanwhile: [],
      pending: [],
    });
    expect(await migrator.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'dish-off-menu',
    });
    const entries = await migrator.auditLog.findMany({
      where: { action: 'order.cancelled', targetId: order.id },
      select: { actorId: true, actorRole: true, targetType: true, data: true },
    });
    expect(entries).toEqual([
      {
        actorId: null,
        actorRole: 'system',
        targetType: 'order',
        data: { reason: 'dish-off-menu', by: taylor.userId, dishIds: [live.dishId] },
      },
    ]);
    expect(sentNamed('menu.unpaid-cancel-requested')).toEqual([]);
  });

  it('hands an order Stripe could not settle to the retry, which cancels it once', async () => {
    const live = await dish('put-on');
    const order = await unpaidOrder(live.dishId, live.view.title);
    mocks.expire.mockRejectedValueOnce(new Error('Stripe is not answering'));
    switchBrowser(taylor.browser);
    const no = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: false,
      expectedUnpaidOrderIds: [order.id],
      ...key(),
    });
    expect(no?.data).toMatchObject({
      state: 'hidden',
      cancelled: [],
      pending: [{ number: order.number }],
    });
    const hiddenEvent = await migrator.menuItemEvent.findFirstOrThrow({
      where: { menuItemId: live.dishId, kind: 'hidden' },
      select: { id: true },
    });
    expect(sentNamed('menu.unpaid-cancel-requested')).toEqual([
      expect.objectContaining({
        id: `menu-unpaid-cancel-${hiddenEvent.id}-1`,
        data: {
          dishId: live.dishId,
          eventId: hiddenEvent.id,
          orderIds: [order.id],
          by: taylor.userId,
        },
      }),
    ]);
    expect((await migrator.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'PENDING_PAYMENT',
    );

    const retry = {
      dishId: live.dishId,
      eventId: hiddenEvent.id,
      orderId: order.id,
      by: taylor.userId,
    };
    expect(await service.cancelUnpaidForHiddenDish(retry)).toBe('expired');
    expect(await service.cancelUnpaidForHiddenDish(retry)).toBe('none');
    expect(await migrator.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'dish-off-menu',
    });
    expect(
      await migrator.auditLog.count({ where: { action: 'order.cancelled', targetId: order.id } }),
    ).toBe(1);
  });

  it('leaves an order to pay when its retry finds the hide undone, or the order not in it', async () => {
    const live = await dish('put-on');
    const order = await unpaidOrder(live.dishId, live.view.title);
    const elsewhere = await unpaidOrder(phoBo, 'Phở Bò');
    mocks.expire.mockRejectedValueOnce(new Error('Stripe is not answering'));
    switchBrowser(taylor.browser);
    const no = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: false,
      expectedUnpaidOrderIds: [order.id],
      ...key(),
    });
    expect(no?.data?.pending).toEqual([{ number: order.number }]);
    const eventId = no.data!.undo!.eventId;
    const retry = { dishId: live.dishId, eventId, orderId: elsewhere.id, by: taylor.userId };
    // An order that waits for payment too, but that the hide didn't cancel.
    expect(await service.cancelUnpaidForHiddenDish(retry)).toBe('none');
    expect((await actions.undoDishAction({ eventId }))?.serverError).toBeUndefined();
    expect(await service.cancelUnpaidForHiddenDish({ ...retry, orderId: order.id })).toBe('none');
    const rows = await migrator.order.findMany({
      where: { id: { in: [order.id, elsewhere.id] } },
      select: { status: true },
    });
    expect(rows.map((row) => row.status)).toEqual(['PENDING_PAYMENT', 'PENDING_PAYMENT']);
  });

  it('hides a dish with more than 50 orders waiting, settling 20 now and queueing the rest', async () => {
    const live = await dish('put-on');
    const orders = await inTurn(
      Array.from({ length: 51 }, () => live),
      (one) => unpaidOrder(one.dishId, one.view.title),
    );
    switchBrowser(daniel.browser);
    const press = key();
    const no = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: false,
      expectedUnpaidOrderIds: orders.map((order) => order.id),
      ...press,
    });
    expect(no?.serverError).toBeUndefined();
    const cancelled = no.data!.cancelled.map((order) => order.number);
    const pending = no.data!.pending.map((order) => order.number);
    expect(cancelled).toHaveLength(20);
    expect([...cancelled, ...pending].toSorted()).toEqual(
      orders.map((order) => order.number).toSorted(),
    );
    const queuedIds = () =>
      sentNamed('menu.unpaid-cancel-requested').flatMap(
        (event) => (event.data as { orderIds: string[] }).orderIds,
      );
    const waiting = orders.filter((order) => pending.includes(order.number)).map((o) => o.id);
    expect(queuedIds().toSorted()).toEqual(waiting.toSorted());

    // A press answered again queues the hide's orders once more; each retry checks its order.
    mocks.send.mockClear();
    const again = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: false,
      expectedUnpaidOrderIds: orders.map((order) => order.id),
      ...press,
    });
    expect(again?.data?.replayed).toBe(true);
    expect(queuedIds().toSorted()).toEqual(orders.map((order) => order.id).toSorted());
    expect(
      sentNamed('menu.unpaid-cancel-requested').every(
        (event) => (event.data as { orderIds: string[] }).orderIds.length <= 50,
      ),
    ).toBe(true);
  });

  it('asks before putting back a dish sold out since before today', async () => {
    const live = await dish('put-on');
    switchBrowser(taylor.browser);
    await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: null,
      expectedUnpaidOrderIds: [],
      ...key(),
    });
    await migrator.menuItem.update({
      where: { id: live.dishId },
      data: {
        isAvailable: false,
        soldOutAt: new Date(Date.now() - 3 * 86_400_000),
        soldOutById: alex.userId,
      },
    });
    const asked = await actions.putDishBackAction({ dishId: live.dishId, ...key() });
    expect(asked?.serverError?.code).toBe('SOLD_OUT_CONFIRM_NEEDED');
    expect(asked?.serverError?.details).toMatchObject({ byName: alex.name, closeOnly: false });
    const back = await actions.putDishBackAction({
      dishId: live.dishId,
      keepSoldOut: true,
      ...key(),
    });
    expect(back?.data?.state).toBe('on');
    expect(back?.data?.notice).toMatch(
      new RegExp(`^${live.view.title} is back, still sold out: Alex Kim marked it`),
    );
    expect(back?.data?.row?.soldOut).toMatchObject({ byName: alex.name, beforeToday: true });
  });
});

// ------------------------------------------------------------------ delete (§4.6)

describe('deleting a dish (§4.6)', () => {
  it('deletes a draft, keeps an ordered dish, and refuses a stale version', async () => {
    const draft = await dish();
    mocks.publish.mockClear();
    switchBrowser(daniel.browser);
    const stale = await actions.deleteDishAction({ dishId: draft.dishId, expectedVersion: 7 });
    expect(stale?.serverError?.code).toBe('STALE_VERSION');
    const done = await actions.deleteDishAction({ dishId: draft.dishId, expectedVersion: 1 });
    expect(done?.data).toEqual({
      dishId: draft.dishId,
      notice: `${draft.view.title} is deleted.`,
    });
    expect(await migrator.menuItem.count({ where: { id: draft.dishId } })).toBe(0);
    expect(announced('menu.changed').map((entry) => entry.data.kind)).toEqual(['deleted']);
    expect(announced('menu.dish-left')).toEqual([]);

    const ordered = await dish('put-on');
    await unpaidOrder(ordered.dishId, ordered.view.title);
    switchBrowser(daniel.browser);
    const kept = await actions.deleteDishAction({ dishId: ordered.dishId, expectedVersion: 1 });
    expect(kept?.serverError?.code).toBe('DISH_WAS_ORDERED');
    expect(kept?.serverError?.details).toMatchObject({ orderedCount: 1 });
    expect(
      (await actions.deleteDishAction({ dishId: uuid(), expectedVersion: 1 }))?.serverError?.code,
    ).toBe('NOT_FOUND');
  });
});

// ------------------------------------------------------------------ the menu order (§4.7)

describe('the menu order (§4.7)', () => {
  it('saves a tab order, refuses a stale or wrong set, and Undo puts it back', async () => {
    switchBrowser(taylor.browser);
    const view = await actions.menuOrderAction({ cuisine: 'THAI' });
    expect(view?.serverError).toBeUndefined();
    const before = view.data!;
    expect(before.rows.length).toBeGreaterThan(2);
    const ids = before.rows.map((row) => row.id);
    expect((await actions.menuOrderAction({ cuisine: 'NOPE' } as never))?.data?.cuisine).toBe(
      'KOREAN',
    );

    const missing = await actions.saveMenuOrderAction({
      cuisine: 'THAI',
      orderedIds: ids.slice(1),
      expectedOrderVersion: before.orderVersion,
      ...key(),
    });
    expect(missing?.serverError?.code).toBe('INVALID_INPUT');
    const foreign = await actions.saveMenuOrderAction({
      cuisine: 'THAI',
      orderedIds: [...ids.slice(1), kimchi],
      expectedOrderVersion: before.orderVersion,
      ...key(),
    });
    expect(foreign?.serverError?.code).toBe('INVALID_INPUT');

    const reversed = ids.toReversed();
    const input = {
      cuisine: 'THAI' as const,
      orderedIds: reversed,
      expectedOrderVersion: before.orderVersion,
      ...key(),
    };
    const saved = await actions.saveMenuOrderAction(input);
    expect(saved?.data).toMatchObject({
      orderVersion: before.orderVersion + 1,
      notice: 'Thai order saved. Customers see it at the next page load.',
      undo: { step: 'moved' },
    });
    expect((await actions.saveMenuOrderAction(input))?.data?.replayed).toBe(true);
    const stale = await actions.saveMenuOrderAction({ ...input, ...key() });
    expect(stale?.serverError?.code).toBe('STALE_ORDER');
    expect(stale?.serverError?.details?.latestOrder).toMatchObject({
      orderVersion: before.orderVersion + 1,
    });
    const after = await actions.menuOrderAction({ cuisine: 'THAI' });
    expect(after?.data?.rows.map((row) => row.id)).toEqual(reversed);
    expect(after?.data?.undo?.eventId).toBe(saved.data!.undo!.eventId);

    const undone = await actions.undoDishAction({ eventId: saved.data!.undo!.eventId });
    expect(undone?.data).toMatchObject({ step: 'moved', cuisine: 'THAI', dishId: null });
    const restored = await actions.menuOrderAction({ cuisine: 'THAI' });
    expect(restored?.data?.rows.map((row) => row.id)).toEqual(ids);
  });
});

// ------------------------------------------------------------------ sold out from here (§4.8)

describe('sold out from the menu admin (§4.8)', () => {
  it('marks a dish sold out and back on, with an Undo, and refuses one off the menu', async () => {
    const live = await dish('put-on');
    switchBrowser(daniel.browser);
    const out = await actions.setDishSoldOutAction({
      dishId: live.dishId,
      available: false,
      ...key(),
    });
    expect(out?.serverError).toBeUndefined();
    expect(out?.data).toMatchObject({
      available: false,
      changed: true,
      notice: `${live.view.title} is marked sold out.`,
      undo: { step: 'sold-out' },
    });
    const event = await migrator.menuItemEvent.findUniqueOrThrow({
      where: { id: out.data!.undo!.eventId },
    });
    expect([event.kind, event.source]).toEqual(['sold-out', 'menu-admin']);
    const undone = await actions.undoDishAction({ eventId: out.data!.undo!.eventId });
    expect(undone?.data).toMatchObject({ step: 'sold-out' });
    // The board hears the switch, then its Undo.
    expect(announced('menu.availability-changed')).toEqual([
      {
        channel: 'private-ops',
        data: expect.objectContaining({ dishId: live.dishId, available: false }),
      },
      {
        channel: 'private-ops',
        data: expect.objectContaining({ dishId: live.dishId, available: true }),
      },
    ]);
    expect(
      (await migrator.menuItem.findUniqueOrThrow({ where: { id: live.dishId } })).isAvailable,
    ).toBe(true);

    const draft = await dish();
    switchBrowser(daniel.browser);
    const off = await actions.setDishSoldOutAction({
      dishId: draft.dishId,
      available: false,
      ...key(),
    });
    expect(off?.serverError?.code).toBe('DISH_NOT_ON_MENU');
    expect(
      (await actions.setDishSoldOutAction({ dishId: uuid(), available: false, ...key() }))
        ?.serverError?.code,
    ).toBe('NOT_FOUND');
  });
});

// ------------------------------------------------------------------ history, restore, impact (§5)

describe('history, photo restore and impact (§5.4, §5.5, §5.7)', () => {
  it('pages the history newest first, and reads a forged cursor as the first page', async () => {
    const live = await dish('put-on');
    switchBrowser(taylor.browser);
    const history = await actions.dishHistoryAction({ dishId: live.dishId });
    expect(history?.data?.entries.map((entry) => entry.kind)).toEqual(['put-on', 'created']);
    expect(history?.data?.entries[1]).toMatchObject({ byName: taylor.name, version: 1 });
    expect(history?.data?.nextCursor).toBeNull();
    const forged = await actions.dishHistoryAction({
      dishId: live.dishId,
      cursor: "'; DROP TABLE menu_items; --",
    });
    expect(forged?.data?.entries).toHaveLength(2);
    expect((await actions.dishHistoryAction({ dishId: uuid() }))?.serverError?.code).toBe(
      'NOT_FOUND',
    );
    const restore = await actions.dishPhotoRestoreAction({ dishId: live.dishId, photoId: uuid() });
    expect(restore?.serverError?.code).toBe('NOT_FOUND');
  });

  it('says what a hide and a delete would do', async () => {
    const live = await dish('put-on');
    await migrator.favorite.create({ data: { userId: mila.userId, menuItemId: live.dishId } });
    switchBrowser(daniel.browser);
    const hide = await actions.dishImpactAction({ dishId: live.dishId, change: { kind: 'hide' } });
    expect(hide?.data?.lines.map((line) => line.kind)).toEqual(
      expect.arrayContaining(['site', 'favorites']),
    );
    expect(JSON.stringify(hide?.data)).not.toContain(mila.name);
    const remove = await actions.dishImpactAction({
      dishId: live.dishId,
      change: { kind: 'delete' },
    });
    expect(remove?.data?.refusal).toBeNull();
    expect(remove?.data?.lines.map((line) => line.kind)).toEqual(
      expect.arrayContaining(['favorites', 'leaves-menu']),
    );
    expect(
      (await actions.dishImpactAction({ dishId: uuid(), change: { kind: 'hide' } }))?.serverError
        ?.code,
    ).toBe('NOT_FOUND');
    expect(
      (
        await actions.dishImpactAction({
          dishId: live.dishId,
          change: { kind: 'price', priceCents: 20_001 },
        })
      )?.validationErrors,
    ).toBeDefined();
  });
});

// ------------------------------------------------------------------ the demo admin (§11, H14)

describe("the demo admin and customers' unpaid orders (§5.7, §11)", () => {
  it("names only sample customers' orders to the demo admin, in impacts and the history", async () => {
    const live = await dish('put-on');
    const sam = await staffMember(migrator, 'customer', { name: 'Sam Sample', sample: true });
    const real = await unpaidOrder(live.dishId, live.view.title);
    const shown = await unpaidOrder(live.dishId, live.view.title, sam.userId);
    switchBrowser(demoAdmin.browser);
    const changes = [{ kind: 'hide' }, { kind: 'price', priceCents: 1399 }] as const;
    const impacts = await inTurn(changes, (change) =>
      actions.dishImpactAction({ dishId: live.dishId, change }),
    );
    for (const impact of impacts) {
      expect(impact?.serverError).toBeUndefined();
      expect(impact?.data?.unpaidOrders).toEqual([{ id: shown.id, number: shown.number }]);
      expect(JSON.stringify(impact?.data)).not.toContain(real.number);
    }

    switchBrowser(daniel.browser);
    const full = await actions.dishImpactAction({ dishId: live.dishId, change: { kind: 'hide' } });
    expect(full?.data?.unpaidOrders.map((order) => order.id).toSorted()).toEqual(
      [real.id, shown.id].toSorted(),
    );
    const no = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: false,
      expectedUnpaidOrderIds: [real.id, shown.id],
      ...key(),
    });
    expect(no?.data?.cancelled).toHaveLength(2);
    const history = await actions.dishHistoryAction({ dishId: live.dishId });
    const hidden = history?.data?.entries.find((entry) => entry.kind === 'hidden');
    expect(hidden?.details.join(' ')).toContain(real.number);

    switchBrowser(demoAdmin.browser);
    const demoHistory = await actions.dishHistoryAction({ dishId: live.dishId });
    const demoHidden = demoHistory?.data?.entries.find((entry) => entry.kind === 'hidden');
    expect(demoHidden?.details).toEqual([`Cancelled unpaid order ${shown.number}`]);
    expect(JSON.stringify(demoHistory?.data)).not.toContain(real.number);
    // The demo admin can't undo, so no Undo notice names an order to it.
    expect(
      (await actions.undoDishAction({ eventId: no.data!.undo!.eventId }))?.serverError?.code,
    ).toBe('DEMO_READ_ONLY');
  });
});

// ------------------------------------------------------------------ Undo (§4.9)

describe('the Undo window (§4.9)', () => {
  it('ends on time', async () => {
    const previous = { ...process.env };
    process.env.FOODZ_TEST_TIMING = '1';
    process.env.MENU_UNDO_SECONDS = '1';
    try {
      const live = await dish('put-on');
      switchBrowser(taylor.browser);
      const hidden = await actions.hideDishAction({
        dishId: live.dishId,
        kitchenCanMake: null,
        expectedUnpaidOrderIds: [],
        ...key(),
      });
      await untilUndoEnds(migrator, hidden.data!.undo!.eventId);
      const late = await actions.undoDishAction({ eventId: hidden.data!.undo!.eventId });
      expect(late?.serverError?.code).toBe('UNDO_WINDOW_OVER');
    } finally {
      process.env.FOODZ_TEST_TIMING = previous.FOODZ_TEST_TIMING;
      process.env.MENU_UNDO_SECONDS = previous.MENU_UNDO_SECONDS;
      if (previous.FOODZ_TEST_TIMING === undefined) delete process.env.FOODZ_TEST_TIMING;
      if (previous.MENU_UNDO_SECONDS === undefined) delete process.env.MENU_UNDO_SECONDS;
    }
  });

  it("asks each step's own permission when it is undone", async () => {
    const live = await dish('put-on');
    switchBrowser(daniel.browser);
    const raised = await actions.changeDishPriceAction({
      dishId: live.dishId,
      fromPriceCents: 1299,
      priceCents: 1399,
      ...key(),
    });
    expect(raised?.serverError).toBeUndefined();
    // The same person, a content editor by the time they press Undo.
    const demoted = {
      kind: 'user',
      userId: daniel.userId,
      role: 'content_editor',
      isDemo: false,
    } as const;
    await expect(
      service.undoDish(demoted, { eventId: raised.data!.undo!.eventId }),
    ).rejects.toMatchObject({ status: 403, code: 'PRICE_NOT_ALLOWED' });
    const soldOut = await actions.setDishSoldOutAction({
      dishId: live.dishId,
      available: false,
      ...key(),
    });
    await expect(
      service.undoDish(demoted, { eventId: soldOut.data!.undo!.eventId }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    const row = await migrator.menuItem.findUniqueOrThrow({ where: { id: live.dishId } });
    expect([row.priceCents, row.isAvailable]).toEqual([1399, false]);
  });
});

// ------------------------------------------------------------------ rate limits (§12)

/** What an action answers once its policy's points are spent. */
async function spentAnswer(
  policy: RateLimitPolicy,
  points: number,
  seconds: number,
  run: () => Promise<{ serverError?: { code: string; retryAfterSeconds?: number } } | undefined>,
) {
  await redis.set(`rl:${policy}:user:${daniel.userId}`, points, 'PX', seconds * 1000);
  switchBrowser(daniel.browser);
  try {
    return (await run())?.serverError;
  } finally {
    await redis.del(`rl:${policy}:user:${daniel.userId}`);
  }
}

describe('menu limits (§12)', () => {
  it('counts each action under its own policy', async () => {
    const answers = [
      await spentAnswer('menu.read', 120, 60, () => actions.dishesListAction({})),
      await spentAnswer('menu.field-check', 240, 60, () =>
        actions.checkDishNameAction({ name: 'x' }),
      ),
      await spentAnswer('menu.impact', 120, 60, () =>
        actions.dishImpactAction({ dishId: kimchi, change: { kind: 'hide' } }),
      ),
      await spentAnswer('menu.save', 120, 3600, () => save(daniel)),
      await spentAnswer('menu.price', 60, 3600, () =>
        actions.changeDishPriceAction({
          dishId: kimchi,
          fromPriceCents: 899,
          priceCents: 999,
          ...key(),
        }),
      ),
      await spentAnswer('menu.state', 60, 3600, () =>
        actions.putDishOnMenuAction({ dishId: kimchi, ...key() }),
      ),
      await spentAnswer('menu.delete', 20, 3600, () =>
        actions.deleteDishAction({ dishId: kimchi, expectedVersion: 1 }),
      ),
    ];
    for (const answer of answers) {
      expect(answer).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: expect.any(Number) });
      expect(answer?.retryAfterSeconds).toBeGreaterThan(0);
    }
  });
});

// ------------------------------------------------------------------ low prices (§12)

describe('a low price going on the menu (§12)', () => {
  it("logs an alert when a dish goes on at half its category's median price or less", async () => {
    const warn = vi.spyOn(logger, 'warn');
    const lowPriceAlerts = () =>
      warn.mock.calls.flatMap(([fields]) =>
        fields &&
        typeof fields === 'object' &&
        'alert' in fields &&
        fields.alert === 'menu-low-price-put-on'
          ? [fields as Record<string, unknown>]
          : [],
      );
    try {
      const cheap = await dish('put-on', { priceCents: 50 });
      expect(lowPriceAlerts()).toEqual([
        expect.objectContaining({
          dishId: cheap.dishId,
          userId: taylor.userId,
          priceCents: 50,
          medianCents: expect.any(Number),
        }),
      ]);
      warn.mockClear();
      const draft = await dish('draft', { priceCents: 60 });
      switchBrowser(taylor.browser);
      const on = await actions.putDishOnMenuAction({ dishId: draft.dishId, ...key() });
      expect(on?.serverError).toBeUndefined();
      expect(lowPriceAlerts()).toEqual([expect.objectContaining({ dishId: draft.dishId })]);
      warn.mockClear();
      await dish('put-on');
      expect(lowPriceAlerts()).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});
