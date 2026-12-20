import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { redis } from '@/server/redis';
import { seedCatalog } from '../../prisma/seeding';
import { newBrowser, nextHeaders, switchBrowser } from './support/browser';
import { type StaffMember, staffMember } from './support/staff';

/*
 * The staff screens' reads as route handlers (F12 staff acceptance M1): each answers what its
 * Server Action answers, with the same permission, two-factor, demo and rate-limit rules; input
 * is checked by the module's schema; other sites and other methods are refused; nothing is kept.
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
  campaigns: await import('@/app/api/v1/admin/campaigns/route'),
  now: await import('@/app/api/v1/admin/campaigns/now/route'),
  timeline: await import('@/app/api/v1/admin/campaigns/timeline/route'),
  campaignRows: await import('@/app/api/v1/admin/campaigns/rows/route'),
  notes: await import('@/app/api/v1/admin/campaigns/notes/route'),
  campaign: await import('@/app/api/v1/admin/campaigns/[campaignId]/route'),
  campaignHistory: await import('@/app/api/v1/admin/campaigns/[campaignId]/history/route'),
  version: await import('@/app/api/v1/admin/campaigns/[campaignId]/version/route'),
  coupons: await import('@/app/api/v1/admin/coupons/route'),
  couponRows: await import('@/app/api/v1/admin/coupons/rows/route'),
  pickable: await import('@/app/api/v1/admin/coupons/pickable/route'),
  words: await import('@/app/api/v1/admin/coupons/words/route'),
  review: await import('@/app/api/v1/admin/coupons/review/route'),
  suggestion: await import('@/app/api/v1/admin/coupons/suggestion/route'),
  coupon: await import('@/app/api/v1/admin/coupons/[couponId]/route'),
  couponHistory: await import('@/app/api/v1/admin/coupons/[couponId]/history/route'),
  figures: await import('@/app/api/v1/admin/coupons/[couponId]/figures/route'),
  uses: await import('@/app/api/v1/admin/coupons/[couponId]/uses/route'),
  switchOff: await import('@/app/api/v1/admin/coupons/[couponId]/switch-off/route'),
};
const campaignActions = await import('@/server/modules/campaigns/actions');

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';
const API = `${SITE}/api/v1/admin`;

let migrator: PrismaClient;
let taylor: StaffMember;
let daniel: StaffMember;
let morgan: StaffMember;
let alex: StaffMember;
let demoAdmin: StaffMember;
let noCode: StaffMember;
let customer: StaffMember;
let campaignId: string;
let couponId: string;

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
  const anyCampaign = await migrator.campaign.findFirst({ select: { id: true } });
  if (anyCampaign) {
    campaignId = anyCampaign.id;
  } else {
    switchBrowser(daniel.browser);
    const saved = await campaignActions.saveCampaignAction({
      idempotencyKey: uuid(),
      placement: 'ANNOUNCEMENT_BAR',
      content: {
        title: 'Route check',
        subtitle: null,
        couponId: null,
        dishIds: [],
        picture: null,
        button: null,
      },
      schedule: null,
      mode: 'draft',
      order: null,
    });
    campaignId = saved.data!.campaign.id;
  }
  couponId = (
    await migrator.coupon.findUniqueOrThrow({ where: { code: 'KBBQ5' }, select: { id: true } })
  ).id;
});

afterAll(async () => {
  await migrator.$disconnect();
});

describe('what each read answers', () => {
  it('gives a content editor the campaign reads her screens make', async () => {
    switchBrowser(taylor.browser);
    const list = await answer(routes.campaigns.GET, get('/campaigns', { tab: 'live' }));
    expect(list.status).toBe(200);
    // The same page the Server Action answers.
    const action = await campaignActions.campaignsListAction({ tab: 'live' });
    expect(list.body.counts).toEqual(action?.data?.counts);
    expect(list.body.query).toEqual(action?.data?.query);

    const now = await answer(routes.now.GET, get('/campaigns/now'));
    expect(now.status).toBe(200);
    expect((now.body.cards as { nameWords: string }[]).map((card) => card.nameWords)).toEqual([
      'Announcement bar',
      'Home carousel',
      'Top of the menu',
    ]);
    expect((await answer(routes.timeline.GET, get('/campaigns/timeline', {}))).status).toBe(200);

    const one = await answer(
      routes.campaign.GET,
      get(`/campaigns/${campaignId}`),
      params({ campaignId }),
    );
    expect(one.status).toBe(200);
    expect(one.body.id).toBe(campaignId);
    const history = await answer(
      routes.campaignHistory.GET,
      get(`/campaigns/${campaignId}/history`),
      params({ campaignId }),
    );
    expect(history.status).toBe(200);
    expect(Array.isArray(history.body.entries)).toBe(true);
    const version = await answer(
      routes.version.GET,
      get(`/campaigns/${campaignId}/version`, { version: 1 }),
      params({ campaignId }),
    );
    expect(version.status).toBe(200);

    const rows = await answer(
      routes.campaignRows.GET,
      get('/campaigns/rows', { ids: [campaignId] }),
    );
    expect(rows.status).toBe(200);
    expect((rows.body as unknown as { id: string }[]).map((row) => row.id)).toEqual([campaignId]);

    const notes = await answer(routes.notes.POST, post('/campaigns/notes', { campaignId }));
    expect(notes.status).toBe(200);
    expect(notes.body.serverNow).toEqual(expect.any(String));

    // The picker is hers; the rest of the coupons are not.
    expect((await answer(routes.pickable.GET, get('/coupons/pickable'))).status).toBe(200);
    const coupons = await answer(routes.coupons.GET, get('/coupons'));
    expect(coupons.status).toBe(403);
    expect(coupons.body.code).toBe('FORBIDDEN');
  });

  it('gives an admin the coupon reads, uses and previews included', async () => {
    switchBrowser(daniel.browser);
    const list = await answer(routes.coupons.GET, get('/coupons', { tab: 'on', q: 'KBBQ' }));
    expect(list.status).toBe(200);
    expect((list.body.rows as { code: string }[]).map((row) => row.code)).toContain('KBBQ5');
    const at = { couponId };
    expect((await answer(routes.coupon.GET, get(`/coupons/${couponId}`), params(at))).status).toBe(
      200,
    );
    for (const [handler, path] of [
      [routes.couponHistory.GET, 'history'],
      [routes.figures.GET, 'figures'],
      [routes.switchOff.GET, 'switch-off'],
    ] as const) {
      expect((await answer(handler, get(`/coupons/${couponId}/${path}`), params(at))).status).toBe(
        200,
      );
    }
    const uses = await answer(
      routes.uses.POST,
      post(`/coupons/${couponId}/uses`, { status: 'all', q: 'Mila' }),
      params(at),
    );
    expect(uses.status).toBe(200);
    const rows = await answer(routes.couponRows.GET, get('/coupons/rows', { ids: [couponId] }));
    expect((rows.body as unknown as { code: string }[]).map((row) => row.code)).toEqual(['KBBQ5']);
    const words = await answer(routes.words.POST, post('/coupons/words', { couponId, terms: {} }));
    expect(words.status).toBe(200);
    const review = await answer(
      routes.review.POST,
      post('/coupons/review', { couponId, terms: {} }),
    );
    // An empty form is checked by the review's own schema: its words, not a crash.
    expect([200, 422]).toContain(review.status);
    const suggestion = await answer(routes.suggestion.GET, get('/coupons/suggestion'));
    expect(suggestion.status).toBe(200);
    expect(suggestion.body.code).toMatch(/^[A-Z2-9]{8}$/);
  });

  it('lets the demo admin read, as the read actions do', async () => {
    switchBrowser(demoAdmin.browser);
    expect((await answer(routes.campaigns.GET, get('/campaigns'))).status).toBe(200);
    expect((await answer(routes.coupons.GET, get('/coupons'))).status).toBe(200);
  });
});

describe('who is refused', () => {
  it('answers a guest 401', async () => {
    switchBrowser(newBrowser());
    const refused = await answer(routes.campaigns.GET, get('/campaigns'));
    expect(refused.status).toBe(401);
    expect(refused.body.code).toBe('UNAUTHENTICATED');
  });

  it('refuses the kitchen, support on campaigns, and a customer', async () => {
    for (const member of [alex, morgan, customer]) {
      switchBrowser(member.browser);
      const refused = await answer(routes.now.GET, get('/campaigns/now'));
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('FORBIDDEN');
    }
  });

  it('asks staff without two-factor to set it up', async () => {
    switchBrowser(noCode.browser);
    const refused = await answer(routes.campaigns.GET, get('/campaigns'));
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('TWO_FACTOR_REQUIRED');
  });
});

describe('what a request may look like', () => {
  it('refuses another method, bad JSON, extra parameters, a long input and the wrong shape', async () => {
    switchBrowser(taylor.browser);
    const wrongMethod = await routes.campaigns.GET(
      new Request(`${API}/campaigns`, { method: 'POST', headers: { origin: SITE } }),
    );
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow')).toBe('GET');

    const badJson = await answer(
      routes.campaigns.GET,
      new Request(`${API}/campaigns?input=%7Bnope`, {
        headers: { 'sec-fetch-site': 'same-origin' },
      }),
    );
    expect(badJson.status).toBe(400);
    const extra = await answer(
      routes.campaigns.GET,
      new Request(`${API}/campaigns?tab=live`, { headers: { 'sec-fetch-site': 'same-origin' } }),
    );
    expect(extra.status).toBe(400);
    const long = await answer(routes.campaigns.GET, get('/campaigns', { q: 'x'.repeat(5_000) }));
    expect(long.status).toBe(413);
    const notAnObject = await answer(routes.campaigns.GET, get('/campaigns', ['live']));
    expect(notAnObject.status).toBe(422);
    const unknownKey = await answer(
      routes.campaigns.GET,
      get('/campaigns', { tab: 'live', all: 1 }),
    );
    expect(unknownKey.status).toBe(422);
    expect(unknownKey.body.code).toBe('INVALID_INPUT');

    const notAnId = await answer(
      routes.campaign.GET,
      get('/campaigns/nope'),
      params({ campaignId: 'nope' }),
    );
    expect(notAnId.status).toBe(422);
    expect(notAnId.body.fieldErrors).toHaveProperty('campaignId');
    const tooMany = await answer(
      routes.campaignRows.GET,
      get('/campaigns/rows', { ids: Array.from({ length: 51 }, () => uuid()) }),
    );
    expect(tooMany.status).toBe(422);
    // A read that takes nothing refuses something.
    expect((await answer(routes.now.GET, get('/campaigns/now', { tab: 'live' }))).status).toBe(422);
    // The path wins over the input: one campaign's route can't read another.
    const elsewhere = await answer(
      routes.campaign.GET,
      get(`/campaigns/${campaignId}`, { campaignId: uuid() }),
      params({ campaignId }),
    );
    expect(elsewhere.status).toBe(200);
    expect(elsewhere.body.id).toBe(campaignId);
    const missing = await answer(
      routes.campaign.GET,
      get(`/campaigns/${uuid()}`),
      params({ campaignId: uuid() }),
    );
    expect(missing.status).toBe(404);
  });

  it('refuses requests from other sites', async () => {
    switchBrowser(taylor.browser);
    const crossSite = await answer(
      routes.campaigns.GET,
      get('/campaigns', undefined, { 'sec-fetch-site': 'cross-site' }),
    );
    expect(crossSite.status).toBe(403);
    const sameSite = await answer(
      routes.campaigns.GET,
      get('/campaigns', undefined, { 'sec-fetch-site': 'same-site' }),
    );
    expect(sameSite.status).toBe(403);
    const foreign = await answer(
      routes.campaigns.GET,
      new Request(`${API}/campaigns`, { headers: { origin: 'https://evil.example' } }),
    );
    expect(foreign.status).toBe(403);
    // Opened from the address bar, it's hers.
    const typed = await answer(
      routes.campaigns.GET,
      get('/campaigns', undefined, { 'sec-fetch-site': 'none' }),
    );
    expect(typed.status).toBe(200);
    // A POST read must name the site.
    const noOrigin = await answer(
      routes.notes.POST,
      new Request(`${API}/campaigns/notes`, { method: 'POST', body: '{}' }),
    );
    expect(noOrigin.status).toBe(403);
    expect(
      (await answer(routes.notes.POST, post('/campaigns/notes', {}, 'https://evil.example')))
        .status,
    ).toBe(403);
  });

  it('refuses a POST read over 16 KB', async () => {
    switchBrowser(taylor.browser);
    const big = await answer(
      routes.notes.POST,
      post('/campaigns/notes', { content: { title: 'x'.repeat(17_000) } }),
    );
    expect(big.status).toBe(413);
  });
});

describe('rate limits', () => {
  it('counts against the read action’s own limit, with Retry-After', async () => {
    switchBrowser(taylor.browser);
    const key = `rl:campaign.read:user:${taylor.userId}`;
    await redis.set(key, 120, 'PX', 30_000);
    try {
      const response = await routes.campaigns.GET(get('/campaigns'));
      expect(response.status).toBe(429);
      const body = (await response.json()) as { code: string; retryAfterSeconds: number };
      expect(body.code).toBe('RATE_LIMITED');
      expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
      // Redis's clock can run a second or two ahead of ours on a laptop's Docker VM.
      expect(Number(response.headers.get('retry-after'))).toBeLessThanOrEqual(32);
      // The Server Action reads from the same count.
      const action = await campaignActions.campaignsListAction({});
      expect(action?.serverError?.code).toBe('RATE_LIMITED');
    } finally {
      await redis.del(key);
    }
  });
});
