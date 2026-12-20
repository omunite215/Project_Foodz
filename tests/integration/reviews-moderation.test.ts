import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { db } from '@/server/db/client';
import { runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders, switchBrowser } from './support/browser';
import { fixtureOrderNumber } from './support/order-number';
import { type StaffMember, staffMember } from './support/staff';
import { seededDishOnMenu } from './support/seeded-dishes';

/*
 * F14's review moderation (trimmed) through its Server Actions: the author shares a dish
 * review's words and stops sharing them, from the rating card's send too (F19 1.4); support
 * publishes, hides and shows again, with the version they saw; who may do what; and what the
 * tables let the app role do.
 */

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: async () => ({ ids: ['evt'] }) },
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const actions = await import('@/server/modules/reviews/actions');
const ratings = await import('@/server/modules/ratings/actions');

let migrator: PrismaClient;
let author: StaffMember;
let other: StaffMember;
let support: StaffMember;
let admin: StaffMember;
let demoAdmin: StaffMember;
let kitchen: StaffMember;
let dishIds: string[];
const orderIds: string[] = [];
let dishIndex = 0;

/** A delivered order with one dish, rated with words by `who`; answers the review's id. */
async function reviewed(
  who: StaffMember,
  comment = 'The broth was rich and the noodles chewy.',
  onDish?: string,
) {
  const dishId = onDish ?? dishIds[dishIndex % dishIds.length] ?? '';
  if (!onDish) dishIndex += 1;
  const orderId = await delivered(who, dishId);
  const review = await migrator.review.create({
    data: { userId: who.userId, menuItemId: dishId, orderId, rating: 5, comment },
    select: { id: true },
  });
  return review.id;
}

/** An order of one dish, delivered an hour ago to `who`. */
async function delivered(who: StaffMember, dishId: string) {
  const dish = await migrator.menuItem.findUniqueOrThrow({
    where: { id: dishId },
    select: { title: true, priceCents: true },
  });
  const order = await migrator.order.create({
    data: {
      number: await fixtureOrderNumber(migrator, 8_100_000),
      userId: who.userId,
      status: 'DELIVERED',
      paymentMethod: 'CARD',
      paymentStatus: 'PAID',
      contactName: who.name,
      contactPhone: '+16175550101',
      addressText: '1 Faneuil Hall Square, Boston, MA 02109',
      addressCity: 'Boston, MA 02109',
      addressLat: 42.3601,
      addressLng: -71.0549,
      distanceKm: 1.3,
      subtotalCents: dish.priceCents,
      deliveryFeeCents: 264,
      taxCents: 0,
      tipCents: 0,
      totalCents: dish.priceCents + 264,
      deliveredAt: new Date(Date.now() - 60 * 60_000),
      items: {
        create: [
          {
            menuItemId: dishId,
            title: dish.title,
            unitPriceCents: dish.priceCents,
            quantity: 1,
            flavors: [],
          },
        ],
      },
    },
    select: { id: true },
  });
  orderIds.push(order.id);
  return order.id;
}

async function share(who: StaffMember, reviewId: string, on = true) {
  switchBrowser(who.browser);
  return actions.shareReviewAction({ reviewId, share: on });
}

async function listed(who: StaffMember, tab: 'waiting' | 'reported' | 'published' | 'hidden') {
  switchBrowser(who.browser);
  const result = await actions.reviewsListAction({ tab });
  return result?.data?.rows ?? [];
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  dishIds = (
    await migrator.menuItem.findMany({
      where: seededDishOnMenu,
      take: 6,
      orderBy: { slug: 'asc' },
      select: { id: true },
    })
  ).map((dish) => dish.id);
  author = await staffMember(migrator, 'customer', { name: 'Priya Shah' });
  other = await staffMember(migrator, 'customer', { name: 'Maya Chen' });
  support = await staffMember(migrator, 'support', { name: 'Sam Rivera' });
  admin = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
  kitchen = await staffMember(migrator, 'kitchen');
});

afterAll(async () => {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.review.deleteMany({ where: { orderId: { in: orderIds } } }),
    migrator.order.deleteMany({ where: { id: { in: orderIds } } }),
  ]);
  await migrator.$disconnect();
});

describe('sharing', () => {
  it('keeps a shared review in Waiting when its dish is off the menu', async () => {
    const draft = await migrator.menuItem.create({
      data: {
        slug: `rm-off-menu-${Date.now()}`,
        title: `Off-menu dish ${Date.now()}`,
        description: 'A dish that is not on the menu.',
        priceCents: 1200,
        cuisine: 'THAI',
      },
      select: { id: true },
    });
    const reviewId = await reviewed(author, 'Lovely, shame it went off the menu.', draft.id);
    expect((await share(author, reviewId))?.data).toMatchObject({ state: 'WAITING' });
    const row = (await listed(support, 'waiting')).find((item) => item.id === reviewId);
    expect(row).toMatchObject({ dish: 'A dish no longer on the menu', stars: 5 });
    await share(author, reviewId, false);
  });

  it("puts the author's words in Waiting, once, and takes them out when they stop", async () => {
    const reviewId = await reviewed(author);
    const shared = await share(author, reviewId);
    expect(shared?.data).toMatchObject({ state: 'WAITING', version: 1 });
    expect((await share(author, reviewId))?.data).toMatchObject({ state: 'WAITING', version: 1 });
    const row = (await listed(support, 'waiting')).find((item) => item.id === reviewId);
    expect(row).toMatchObject({ author: 'Priya S.', stars: 5, counted: true });

    const stopped = await share(author, reviewId, false);
    expect(stopped?.data?.state).toBe('WITHDRAWN');
    expect((await listed(support, 'waiting')).map((item) => item.id)).not.toContain(reviewId);
  });

  it("refuses to share someone else's review", async () => {
    const reviewId = await reviewed(author);
    const result = await share(other, reviewId);
    expect(result?.serverError?.code).toBe('FORBIDDEN');
  });
});

describe('the rating card', () => {
  const words = 'Crisp edges, a soft middle and plenty of kimchi.';

  it("shares a sample customer's words from the send, for the queue and the demo admin", async () => {
    const sample = await staffMember(migrator, 'customer', { name: 'Mila Novak', sample: true });
    const dishId = dishIds[0] ?? '';
    const orderId = await delivered(sample, dishId);
    switchBrowser(sample.browser);
    const rated = await ratings.rateOrderAction({
      orderId,
      dishes: [{ menuItemId: dishId, stars: 5, comment: words, share: true }],
    });
    expect(rated?.data?.dishes[0]).toMatchObject({ share: 'waiting', comment: words });
    const review = await migrator.review.findFirstOrThrow({
      where: { orderId },
      select: { id: true, isSample: true, shareState: true },
    });
    expect(review).toMatchObject({ isSample: true, shareState: 'WAITING' });
    expect((await listed(support, 'waiting')).map((item) => item.id)).toContain(review.id);
    expect(
      (await listed(demoAdmin, 'waiting')).find((item) => item.id === review.id),
    ).toMatchObject({ author: 'Mila N.', stars: 5 });

    // Clearing the words stops sharing them; the stars stay.
    switchBrowser(sample.browser);
    const cleared = await ratings.rateOrderAction({
      orderId,
      dishes: [{ menuItemId: dishId, stars: 4, comment: null, share: true }],
    });
    expect(cleared?.data?.dishes[0]).toMatchObject({ stars: 4, comment: null, share: 'withdrawn' });
    expect((await listed(support, 'waiting')).map((item) => item.id)).not.toContain(review.id);
  });

  it("keeps words private unless asked, and a real customer's out of the demo", async () => {
    const dishId = dishIds[1] ?? '';
    const orderId = await delivered(author, dishId);
    switchBrowser(author.browser);
    const rated = await ratings.rateOrderAction({
      orderId,
      dishes: [{ menuItemId: dishId, stars: 5, comment: words }],
    });
    expect(rated?.data?.dishes[0]).toMatchObject({ share: 'private' });
    const shared = await ratings.rateOrderAction({
      orderId,
      dishes: [{ menuItemId: dishId, stars: 5, comment: words, share: true }],
    });
    expect(shared?.data?.dishes[0]).toMatchObject({ share: 'waiting' });
    const reviewId = shared?.data?.dishes[0]?.reviewId ?? '';
    expect(
      await migrator.review.findUniqueOrThrow({
        where: { id: reviewId },
        select: { isSample: true },
      }),
    ).toEqual({ isSample: false });
    expect((await listed(demoAdmin, 'waiting')).map((item) => item.id)).not.toContain(reviewId);

    // Turning the switch off on the summary withdraws them.
    const stopped = await share(author, reviewId, false);
    expect(stopped?.data?.state).toBe('WITHDRAWN');
  });

  it("won't let an author mark their own review as sample data", async () => {
    const reviewId = await reviewed(author);
    await expect(
      runAs(author.actor, (ctx) =>
        db(ctx).review.updateMany({ where: { id: reviewId }, data: { isSample: true } }),
      ),
    ).rejects.toThrow(/may not change \{is_sample\}/);
    expect(
      await migrator.review.findUniqueOrThrow({
        where: { id: reviewId },
        select: { isSample: true },
      }),
    ).toEqual({ isSample: false });
  });
});

describe('moderation', () => {
  it.each([
    ['customer', () => author],
    ['kitchen', () => kitchen],
  ])('refuses the %s', async (_name, who) => {
    switchBrowser(who().browser);
    expect((await actions.reviewsListAction({}))?.serverError?.code).toBe('FORBIDDEN');
  });

  it('publishes, hides with a reason, and shows again, each on the version it saw', async () => {
    const reviewId = await reviewed(author);
    await share(author, reviewId);
    switchBrowser(support.browser);
    const published = await actions.publishReviewAction({ reviewId, expectedVersion: 1 });
    expect(published?.data?.version).toBe(2);
    const stale = await actions.publishReviewAction({ reviewId, expectedVersion: 1 });
    expect(stale?.serverError?.code).toBe('STALE_VERSION');
    expect(stale?.serverError?.message).toBe('Sam Rivera decided on this review a moment ago.');
    expect((await listed(admin, 'published')).find((item) => item.id === reviewId)).toMatchObject({
      publishedBy: 'Sam Rivera',
    });

    switchBrowser(admin.browser);
    const noWords = await actions.hideReviewAction({
      reviewId,
      expectedVersion: 2,
      reason: 'other',
      message: 'short',
    });
    expect(noWords?.serverError?.code).toBe('INVALID_INPUT');
    const hidden = await actions.hideReviewAction({
      reviewId,
      expectedVersion: 2,
      reason: 'delivery',
    });
    expect(hidden?.data?.version).toBe(3);
    const row = (await listed(support, 'hidden')).find((item) => item.id === reviewId);
    expect(row).toMatchObject({ hiddenReason: 'delivery', hiddenBy: 'Foodz Admin' });
    const stored = await migrator.review.findUniqueOrThrow({ where: { id: reviewId } });
    expect(stored).toMatchObject({ shareState: 'NOT_PUBLISHED', rating: 5 });

    switchBrowser(support.browser);
    const again = await actions.publishReviewAction({
      reviewId,
      expectedVersion: 3,
      mode: 'show-again',
    });
    expect(again?.data?.version).toBe(4);
    const audits = await migrator.auditLog.count({ where: { targetId: reviewId } });
    expect(audits).toBe(3);
  });

  it('refuses to publish words the author withdrew, and the demo admin anything', async () => {
    const reviewId = await reviewed(author);
    await share(author, reviewId);
    await share(author, reviewId, false);
    switchBrowser(support.browser);
    const withdrawn = await actions.publishReviewAction({ reviewId, expectedVersion: 2 });
    expect(withdrawn?.serverError?.code).toBe('REVIEW_NOT_SHARED');

    const waiting = await reviewed(author);
    await share(author, waiting);
    switchBrowser(demoAdmin.browser);
    const demo = await actions.publishReviewAction({ reviewId: waiting, expectedVersion: 1 });
    expect(demo?.serverError).toMatchObject({
      code: 'DEMO_READ_ONLY',
      message: 'Read-only in the demo',
    });
    const list = await actions.reviewsListAction({ tab: 'waiting' });
    expect(list?.data?.readOnly).toBe(true);
    expect(list?.data?.rows.map((item) => item.id)).not.toContain(waiting);
  });
});

describe('the newest step', () => {
  it('is the last one recorded when two share an instant, whatever their ids', async () => {
    const reviewId = await reviewed(author);
    const at = new Date(Date.now() - 60_000);
    // Ids that sort the other way round, so only the insert order can name the right step.
    const ids = [`ffffffff-${reviewId.slice(9)}`, `00000000-${reviewId.slice(9)}`];
    for (const [index, kind] of ['shared', 'published'].entries()) {
      await migrator.reviewEvent.create({
        data: {
          id: ids[index],
          reviewId,
          kind,
          actorKind: kind === 'shared' ? 'author' : 'staff',
          actorName: kind === 'shared' ? 'Priya S.' : 'Sam Rivera',
          shareVersionAfter: 1,
          createdAt: at,
        },
      });
    }
    const [row] = await migrator.$queryRaw<{ r: { step: string; by: string } }[]>`
      SELECT app_review_stale(${reviewId}::uuid, 1) AS r`;
    expect(row?.r).toMatchObject({ step: 'published', by: 'Sam Rivera' });
  });
});

describe('the tables', () => {
  it('give the app role reads only, and the read-only role nothing', async () => {
    const grants = await migrator.$queryRaw<{ privilege_type: string }[]>`
      SELECT privilege_type FROM information_schema.role_table_grants
      WHERE grantee = 'foodz_app' AND table_name IN ('review_moderation', 'review_reports', 'review_events')`;
    expect(new Set(grants.map((grant) => grant.privilege_type))).toEqual(new Set(['SELECT']));
    const readonly = await migrator.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM information_schema.role_table_grants
      WHERE grantee = 'foodz_readonly' AND table_name LIKE 'review\\_%'`;
    expect(Number(readonly[0]?.count)).toBe(0);
  });
});
