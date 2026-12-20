import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { inTurn } from '@/server/modules/promotions/in-turn';
import { redis } from '@/server/redis';
import { seedCatalog } from '../../prisma/seeding';
import { newBrowser, nextHeaders, switchBrowser } from './support/browser';
import { fixtureOrderNumber } from './support/order-number';
import { type StaffMember, staffMember } from './support/staff';

/*
 * The menu admin's reads as route handlers: each answers what its Server Action answers, with
 * the same permission, two-factor, demo and rate-limit rules. Input is checked by the module's
 * strict schema, a search's words only travel in a POST body, other sites and other methods are
 * refused, and nothing is kept. Writes stay Server Actions.
 */

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: async () => ({ ids: [] }) },
}));
vi.mock('@/server/realtime/pusher', () => ({
  publish: async () => undefined,
  signSubscription: () => undefined,
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const routes = {
  dishes: await import('@/app/api/v1/admin/menu/dishes/route'),
  search: await import('@/app/api/v1/admin/menu/dishes/search/route'),
  formContext: await import('@/app/api/v1/admin/menu/form-context/route'),
  dish: await import('@/app/api/v1/admin/menu/dishes/[dishId]/route'),
  history: await import('@/app/api/v1/admin/menu/dishes/[dishId]/history/route'),
  photo: await import('@/app/api/v1/admin/menu/dishes/[dishId]/photos/[photoId]/route'),
  impact: await import('@/app/api/v1/admin/menu/dishes/[dishId]/impact/route'),
  order: await import('@/app/api/v1/admin/menu/order/route'),
  checkName: await import('@/app/api/v1/admin/menu/checks/name/route'),
  checkAddress: await import('@/app/api/v1/admin/menu/checks/address/route'),
};
const actions = await import('@/server/modules/dishes/actions');

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';
const API = `${SITE}/api/v1/admin/menu`;
const TAG = uuid().slice(-6);

let migrator: PrismaClient;
let taylor: StaffMember;
let daniel: StaffMember;
let morgan: StaffMember;
let alex: StaffMember;
let demoAdmin: StaffMember;
let noCode: StaffMember;
let customer: StaffMember;
let sample: StaffMember;
const made: string[] = [];
const orderIds: string[] = [];

type Handler = (
  request: Request,
  context?: { params?: Promise<Record<string, string>> },
) => Promise<Response>;

/** A GET from the staff page itself (the browser names it same-origin). */
function get(path: string, input?: unknown, headers: Record<string, string> = {}) {
  const query = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  return new Request(`${API}${path}${query}`, {
    method: 'GET',
    headers: { 'sec-fetch-site': 'same-origin', ...headers },
  });
}

/** A POST read from the staff page itself. */
function post(path: string, body: unknown, origin = SITE) {
  return new Request(`${API}${path}`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify(body),
  });
}

const params = (values: Record<string, string>) => ({ params: Promise.resolve(values) });

async function answer(handler: Handler, request: Request, context?: ReturnType<typeof params>) {
  const response = await handler(request, context);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** An answer without the clock it was read at, so two reads a moment apart compare. */
const withoutClock = (view: object | undefined) => ({ ...view, serverNow: null });

let n = 0;
/** A dish Taylor saves through the write action, as a draft or on the menu. */
async function dish(mode: 'draft' | 'put-on' = 'draft') {
  n += 1;
  const nth = String(n).padStart(3, '0');
  switchBrowser(taylor.browser);
  const saved = await actions.saveDishAction({
    idempotencyKey: uuid(),
    mode,
    content: {
      title: `Route suite ${TAG} ${nth}`,
      slug: `route-suite-${TAG}-${nth}`,
      description: 'A dish the route suite reads through every staff read.',
      cuisine: 'KOREAN',
      priceCents: 1299,
      prepMinutes: 15,
      flavors: ['Sesame oil'],
      tags: [],
      isSpecial: false,
      photos: [],
    },
  } as never);
  expect(saved?.serverError).toBeUndefined();
  made.push(saved.data!.dishId);
  return { dishId: saved.data!.dishId, title: `Route suite ${TAG} ${nth}` };
}

async function unpaidOrder(dishId: string, title: string, userId: string) {
  const order = await migrator.order.create({
    data: {
      number: await fixtureOrderNumber(migrator, 21_000_000),
      userId,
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

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  taylor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  daniel = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
  alex = await staffMember(migrator, 'kitchen', { name: 'Alex Kim' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
  noCode = await staffMember(migrator, 'admin', { name: 'Riley Admin', twoFactor: false });
  customer = await staffMember(migrator, 'customer', { name: 'Mila Chen' });
  sample = await staffMember(migrator, 'customer', { name: 'Sam Sample', sample: true });
}, 120_000);

afterAll(async () => {
  await migrator.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
  await migrator.order.deleteMany({ where: { id: { in: orderIds } } });
  await migrator.menuItem.deleteMany({ where: { id: { in: made } } });
  await migrator.$disconnect();
  await redis.quit();
});

describe('what each read answers', () => {
  it('gives a content editor every read her screens make, as the actions answer them', async () => {
    const mine = await dish();
    switchBrowser(taylor.browser);
    const list = await answer(routes.dishes.GET, get('/dishes', { tab: 'drafts' }));
    expect(list.status).toBe(200);
    const action = await actions.dishesListAction({ tab: 'drafts' });
    expect(list.body.counts).toEqual(action?.data?.counts);
    expect(list.body.query).toEqual(action?.data?.query);

    const found = await answer(
      routes.search.POST,
      post('/dishes/search', { tab: 'drafts', q: mine.title }),
    );
    expect(found.status).toBe(200);
    expect((found.body.rows as { id: string }[]).map((row) => row.id)).toEqual([mine.dishId]);

    const at = params({ dishId: mine.dishId });
    const page = await answer(routes.dish.GET, get(`/dishes/${mine.dishId}`), at);
    expect(page.status).toBe(200);
    expect(withoutClock(page.body)).toEqual(
      withoutClock((await actions.dishAction({ dishId: mine.dishId }))?.data),
    );
    const history = await answer(routes.history.GET, get(`/dishes/${mine.dishId}/history`), at);
    expect(history.status).toBe(200);
    expect((history.body.entries as { kind: string }[]).map((entry) => entry.kind)).toEqual([
      'created',
    ]);
    const context = await answer(routes.formContext.GET, get('/form-context'));
    expect(context.status).toBe(200);
    const order = await answer(routes.order.GET, get('/order', { cuisine: 'KOREAN' }));
    expect(order.status).toBe(200);
    expect(withoutClock(order.body)).toEqual(
      withoutClock((await actions.menuOrderAction({ cuisine: 'KOREAN' }))?.data),
    );
    const impact = await answer(
      routes.impact.POST,
      post(`/dishes/${mine.dishId}/impact`, { change: { kind: 'put-on' } }),
      at,
    );
    expect(impact.status).toBe(200);
    expect(impact.body.dishId).toBe(mine.dishId);

    const taken = await answer(routes.checkName.POST, post('/checks/name', { name: mine.title }));
    expect(taken.body).toMatchObject({ ok: false, problem: { code: 'NAME_TAKEN' } });
    const own = await answer(
      routes.checkName.POST,
      post('/checks/name', { name: mine.title, dishId: mine.dishId }),
    );
    expect(own.body).toEqual({ ok: true, words: null });
    const address = await answer(
      routes.checkAddress.POST,
      post('/checks/address', { slug: `route-suite-${TAG}-free` }),
    );
    expect(address.status).toBe(200);
    expect(address.body.ok).toBe(true);

    // A photo that was never removed has nothing to put back.
    const photoId = uuid();
    const photo = await answer(
      routes.photo.GET,
      get(`/dishes/${mine.dishId}/photos/${photoId}`),
      params({ dishId: mine.dishId, photoId }),
    );
    expect(photo.status).toBe(404);
  });

  it("keeps each change's impact to whoever may make it", async () => {
    const live = await dish('put-on');
    const at = params({ dishId: live.dishId });
    switchBrowser(taylor.browser);
    for (const change of [{ kind: 'price', priceCents: 1399 }, { kind: 'delete' }]) {
      const refused = await answer(
        routes.impact.POST,
        post(`/dishes/${live.dishId}/impact`, { change }),
        at,
      );
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('FORBIDDEN');
    }
    switchBrowser(daniel.browser);
    const price = await answer(
      routes.impact.POST,
      post(`/dishes/${live.dishId}/impact`, { change: { kind: 'price', priceCents: 1399 } }),
      at,
    );
    expect(price.status).toBe(200);
    expect(price.body).toMatchObject({ dishId: live.dishId, largeChange: false });
  });

  it("names only sample customers' unpaid orders to the demo admin, with staff names masked", async () => {
    const live = await dish('put-on');
    const at = params({ dishId: live.dishId });
    const real = await unpaidOrder(live.dishId, live.title, customer.userId);
    const shown = await unpaidOrder(live.dishId, live.title, sample.userId);

    switchBrowser(demoAdmin.browser);
    const changes = [{ kind: 'hide' }, { kind: 'price', priceCents: 1399 }];
    const impacts = await inTurn(changes, (change) =>
      answer(routes.impact.POST, post(`/dishes/${live.dishId}/impact`, { change }), at),
    );
    for (const impact of impacts) {
      expect(impact.status).toBe(200);
      expect(impact.body.unpaidOrders).toEqual([{ id: shown.id, number: shown.number }]);
      expect(JSON.stringify(impact.body)).not.toContain(real.number);
    }

    switchBrowser(daniel.browser);
    const full = await answer(
      routes.impact.POST,
      post(`/dishes/${live.dishId}/impact`, { change: { kind: 'hide' } }),
      at,
    );
    expect(
      (full.body.unpaidOrders as { id: string }[]).map((order) => order.id).toSorted(),
    ).toEqual([real.id, shown.id].toSorted());
    const hidden = await actions.hideDishAction({
      dishId: live.dishId,
      kitchenCanMake: false,
      expectedUnpaidOrderIds: [real.id, shown.id],
      idempotencyKey: uuid(),
    });
    expect(hidden?.data?.cancelled).toHaveLength(2);
    const adminHistory = await answer(
      routes.history.GET,
      get(`/dishes/${live.dishId}/history`),
      at,
    );
    expect(JSON.stringify(adminHistory.body)).toContain(real.number);

    switchBrowser(demoAdmin.browser);
    const history = await answer(routes.history.GET, get(`/dishes/${live.dishId}/history`), at);
    expect(history.status).toBe(200);
    const entries = history.body.entries as { kind: string; details: string[]; byName: string }[];
    const hide = entries.find((entry) => entry.kind === 'hidden');
    expect(hide?.details).toEqual([`Cancelled unpaid order ${shown.number}`]);
    expect(hide?.byName).toBe('F•••');
    expect(JSON.stringify(history.body)).not.toContain(real.number);
    expect(JSON.stringify(history.body)).not.toContain('Taylor Brooks');
    expect(JSON.stringify(history.body)).not.toContain('Foodz Admin');
    const page = await answer(routes.dish.GET, get(`/dishes/${live.dishId}`), at);
    expect((page.body.actions as { readOnly: boolean }).readOnly).toBe(true);
    expect(JSON.stringify(page.body)).not.toContain('Taylor Brooks');
  });
});

describe('who is refused', () => {
  it('answers a guest 401', async () => {
    switchBrowser(newBrowser());
    const refused = await answer(routes.dishes.GET, get('/dishes'));
    expect(refused.status).toBe(401);
    expect(refused.body.code).toBe('UNAUTHENTICATED');
  });

  it('refuses the kitchen, support and a customer every read', async () => {
    const dishId = uuid();
    for (const member of [alex, morgan, customer]) {
      switchBrowser(member.browser);
      const answers = [
        await answer(routes.dishes.GET, get('/dishes')),
        await answer(routes.search.POST, post('/dishes/search', { q: 'kimchi' })),
        await answer(routes.order.GET, get('/order')),
        await answer(
          routes.impact.POST,
          post(`/dishes/${dishId}/impact`, { change: { kind: 'hide' } }),
          params({ dishId }),
        ),
        await answer(routes.checkName.POST, post('/checks/name', { name: 'Kimchi' })),
      ];
      expect(answers.map((refused) => [refused.status, refused.body.code])).toEqual(
        Array.from({ length: answers.length }, () => [403, 'FORBIDDEN']),
      );
    }
  });

  it('asks staff without two-factor to set it up', async () => {
    switchBrowser(noCode.browser);
    const refused = await answer(routes.dishes.GET, get('/dishes'));
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('TWO_FACTOR_REQUIRED');
  });
});

describe('what a request may look like', () => {
  it('refuses another method, bad JSON, extra parameters, a long input and the wrong shape', async () => {
    switchBrowser(taylor.browser);
    const wrongMethod = await routes.dishes.GET(
      new Request(`${API}/dishes`, { method: 'POST', headers: { origin: SITE } }),
    );
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow')).toBe('GET');
    const getSearch = await routes.search.POST(
      new Request(`${API}/dishes/search`, { headers: { 'sec-fetch-site': 'same-origin' } }),
    );
    expect(getSearch.status).toBe(405);
    expect(getSearch.headers.get('allow')).toBe('POST');

    const badJson = await answer(
      routes.dishes.GET,
      new Request(`${API}/dishes?input=%7Bnope`, { headers: { 'sec-fetch-site': 'same-origin' } }),
    );
    expect(badJson.status).toBe(400);
    const extra = await answer(
      routes.dishes.GET,
      new Request(`${API}/dishes?tab=on`, { headers: { 'sec-fetch-site': 'same-origin' } }),
    );
    expect(extra.status).toBe(400);
    const long = await answer(routes.dishes.GET, get('/dishes', { tab: 'x'.repeat(5_000) }));
    expect(long.status).toBe(413);
    const notAnObject = await answer(routes.dishes.GET, get('/dishes', ['on']));
    expect(notAnObject.status).toBe(422);
    const unknownKey = await answer(routes.dishes.GET, get('/dishes', { tab: 'on', all: 1 }));
    expect(unknownKey.status).toBe(422);
    expect(unknownKey.body.code).toBe('INVALID_INPUT');
    // What was typed in the search never rides in an address.
    const searchInAddress = await answer(routes.dishes.GET, get('/dishes', { q: 'kimchi' }));
    expect(searchInAddress.status).toBe(422);
    expect(searchInAddress.body.fieldErrors).toHaveProperty('body');
    const longSearch = await answer(
      routes.search.POST,
      post('/dishes/search', { q: 'x'.repeat(201) }),
    );
    expect(longSearch.status).toBe(422);
    expect(longSearch.body.fieldErrors).toHaveProperty('q');
    // A read that takes nothing refuses something.
    expect((await answer(routes.formContext.GET, get('/form-context', { tab: 'on' }))).status).toBe(
      422,
    );
  });

  it('checks ids, changes and names, and lets the path win over the input', async () => {
    const mine = await dish();
    switchBrowser(taylor.browser);
    const notAnId = await answer(routes.dish.GET, get('/dishes/nope'), params({ dishId: 'nope' }));
    expect(notAnId.status).toBe(422);
    expect(notAnId.body.fieldErrors).toHaveProperty('dishId');
    const notAPhoto = await answer(
      routes.photo.GET,
      get(`/dishes/${mine.dishId}/photos/nope`),
      params({ dishId: mine.dishId, photoId: 'nope' }),
    );
    expect(notAPhoto.body.fieldErrors).toHaveProperty('photoId');
    const elsewhere = await answer(
      routes.dish.GET,
      get(`/dishes/${mine.dishId}`, { dishId: uuid() }),
      params({ dishId: mine.dishId }),
    );
    expect(elsewhere.status).toBe(200);
    expect(elsewhere.body.id).toBe(mine.dishId);
    const missing = uuid();
    expect(
      (await answer(routes.dish.GET, get(`/dishes/${missing}`), params({ dishId: missing })))
        .status,
    ).toBe(404);

    const at = params({ dishId: mine.dishId });
    for (const change of [
      { kind: 'rename' },
      { kind: 'price', priceCents: 12.5 },
      { kind: 'hide', reason: 'x' },
      { kind: 'flavors', removed: ['x'.repeat(201)], renamed: [] },
    ]) {
      const refused = await answer(
        routes.impact.POST,
        post(`/dishes/${mine.dishId}/impact`, { change }),
        at,
      );
      expect(refused.status).toBe(422);
    }
    const history = await answer(
      routes.history.GET,
      get(`/dishes/${mine.dishId}/history`, { cursor: 'x'.repeat(201) }),
      at,
    );
    expect(history.status).toBe(422);
    // A cursor the page didn't make reads the first page.
    const forged = await answer(
      routes.history.GET,
      get(`/dishes/${mine.dishId}/history`, { cursor: 'nope' }),
      at,
    );
    expect(forged.status).toBe(200);
    expect((forged.body.entries as { kind: string }[]).map((entry) => entry.kind)).toEqual([
      'created',
    ]);
    const longName = await answer(
      routes.checkName.POST,
      post('/checks/name', { name: 'x'.repeat(401) }),
    );
    expect(longName.status).toBe(422);
    const badOwner = await answer(
      routes.checkAddress.POST,
      post('/checks/address', { slug: 'kimchi', dishId: 'nope' }),
    );
    expect(badOwner.body.fieldErrors).toHaveProperty('dishId');
  });

  it('refuses requests from other sites', async () => {
    switchBrowser(taylor.browser);
    const crossSite = await answer(
      routes.dishes.GET,
      get('/dishes', undefined, { 'sec-fetch-site': 'cross-site' }),
    );
    expect(crossSite.status).toBe(403);
    const sameSite = await answer(
      routes.dishes.GET,
      get('/dishes', undefined, { 'sec-fetch-site': 'same-site' }),
    );
    expect(sameSite.status).toBe(403);
    const foreign = await answer(
      routes.order.GET,
      new Request(`${API}/order`, { headers: { origin: 'https://evil.example' } }),
    );
    expect(foreign.status).toBe(403);
    // Opened from the address bar, it's hers.
    const typed = await answer(
      routes.dishes.GET,
      get('/dishes', undefined, { 'sec-fetch-site': 'none' }),
    );
    expect(typed.status).toBe(200);
    // A POST read must name the site.
    const noOrigin = await answer(
      routes.search.POST,
      new Request(`${API}/dishes/search`, { method: 'POST', body: '{}' }),
    );
    expect(noOrigin.status).toBe(403);
    expect(
      (
        await answer(
          routes.checkName.POST,
          post('/checks/name', { name: 'Kimchi' }, 'https://evil.example'),
        )
      ).status,
    ).toBe(403);
  });

  it('refuses a POST read over 16 KB', async () => {
    switchBrowser(taylor.browser);
    const big = await answer(
      routes.search.POST,
      post('/dishes/search', { q: 'kimchi', padding: 'x'.repeat(17_000) }),
    );
    expect(big.status).toBe(413);
  });
});

describe('rate limits', () => {
  it('counts each read against its action’s own limit, with Retry-After', async () => {
    switchBrowser(taylor.browser);
    const read = `rl:menu.read:user:${taylor.userId}`;
    await redis.set(read, 120, 'PX', 30_000);
    try {
      const response = await routes.dishes.GET(get('/dishes'));
      expect(response.status).toBe(429);
      const body = (await response.json()) as { code: string };
      expect(body.code).toBe('RATE_LIMITED');
      expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
      // Redis's clock can run a second or two ahead of ours on a laptop's Docker VM.
      expect(Number(response.headers.get('retry-after'))).toBeLessThanOrEqual(32);
      expect((await routes.search.POST(post('/dishes/search', { q: 'kimchi' }))).status).toBe(429);
      // The Server Action reads from the same count.
      expect((await actions.dishesListAction({}))?.serverError?.code).toBe('RATE_LIMITED');
      // The field checks have their own.
      expect((await routes.checkName.POST(post('/checks/name', { name: 'Kimchi' }))).status).toBe(
        200,
      );
    } finally {
      await redis.del(read);
    }

    const dishId = uuid();
    const impact = `rl:menu.impact:user:${taylor.userId}`;
    const checks = `rl:menu.field-check:user:${taylor.userId}`;
    await redis.set(impact, 120, 'PX', 30_000);
    await redis.set(checks, 240, 'PX', 30_000);
    try {
      const impacted = await routes.impact.POST(
        post(`/dishes/${dishId}/impact`, { change: { kind: 'hide' } }),
        params({ dishId }),
      );
      expect(impacted.status).toBe(429);
      expect((await routes.checkName.POST(post('/checks/name', { name: 'Kimchi' }))).status).toBe(
        429,
      );
      expect(
        (await routes.checkAddress.POST(post('/checks/address', { slug: 'kimchi' }))).status,
      ).toBe(429);
      expect((await routes.dishes.GET(get('/dishes'))).status).toBe(200);
    } finally {
      await redis.del(impact);
      await redis.del(checks);
    }
  });
});
