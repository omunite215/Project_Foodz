import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { db } from '@/server/db/client';
import { type Actor, runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import { newBrowser, nextHeaders, switchBrowser } from './support/browser';
import { fixtureOrderNumber } from './support/order-number';
import { type StaffMember, staffMember } from './support/staff';
import { seededDishOnMenu } from './support/seeded-dishes';

/*
 * F14's contact and review side tables at the database, with the services bypassed (F14 security
 * M1): raw SELECTs as every role, so a policy that regresses fails here even when `can()` in the
 * action would still refuse. Then the brief's abuse cases through the actions: Turnstile, the
 * limits, Undo after its window, two-factor, assign, and the fixed replay and Try again rules.
 */

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: { name: string; data: Record<string, unknown> }) => Promise<unknown>>(),
  email: vi.fn<(email: Record<string, unknown>) => Promise<{ providerMessageId: string | null }>>(),
  turnstile: { result: 'passed' },
}));
vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/notifications/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/notifications/email')>()),
  sendEmail: mocks.email,
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => mocks.turnstile.result,
}));

const publicActions = await import('@/server/modules/contact/public-actions');
const actions = await import('@/server/modules/contact/actions');
const service = await import('@/server/modules/contact/service');
const reviewActions = await import('@/server/modules/reviews/actions');
const { networkHash } = await import('@/server/modules/contact/hash');
const { redis } = await import('@/server/redis');

const TAG = uuid().slice(-8);
const MESSAGE = 'Hello, does the bibimbap bowl come with a fried egg on top by default?';
const CONTACT_TABLES = [
  'contact_messages',
  'contact_message_staff',
  'contact_replies',
  'contact_notes',
  'contact_events',
] as const;
const REVIEW_TABLES = ['review_moderation', 'review_reports', 'review_events'] as const;

let migrator: PrismaClient;
let readonly: PrismaClient;
let sender: StaffMember;
let otherCustomer: StaffMember;
let partner: StaffMember;
let demoCustomer: StaffMember;
let support: StaffMember;
let support2: StaffMember;
let admin: StaffMember;
let demoAdmin: StaffMember;
let kitchen: StaffMember;
let editor: StaffMember;
let noTwoFactor: StaffMember;
const sent: string[] = [];
const orderIds: string[] = [];

const ids = { real: '', sample: '', demo: '' };
const reviews = { real: '', demo: '' };

async function clearLimits() {
  const keys = await redis.keys('rl:contact.*');
  if (keys.length) await redis.del(...keys);
}

function form(extra: Record<string, unknown> = {}) {
  return {
    key: uuid(),
    topic: 'feedback',
    name: 'Ana Lima',
    email: `ana-${uuid().slice(-8)}-${TAG}@example.com`,
    phone: '',
    message: MESSAGE,
    captchaToken: 'ok',
    signedIn: false,
    ...extra,
  };
}

async function submit(browser = newBrowser(), input: Record<string, unknown> = form()) {
  switchBrowser(browser);
  const result = await publicActions.submitContactAction(input as never);
  if (result?.data) {
    const row = await migrator.contactMessage.findFirst({
      where: { number: BigInt(result.data.reference) },
      select: { id: true },
    });
    if (row) sent.push(row.id);
    return { result, id: row?.id ?? '' };
  }
  return { result, id: '' };
}

async function versionOf(id: string) {
  const row = await migrator.contactMessage.findUniqueOrThrow({
    where: { id },
    select: { version: true },
  });
  return row.version;
}

/** A queued reply by `staff` on message `id`; answers its id. */
async function reply(staff: StaffMember, id: string) {
  switchBrowser(staff.browser);
  const result = await actions.replyMessageAction({
    messageId: id,
    expectedVersion: await versionOf(id),
    key: uuid(),
    body: 'Hi Ana, yes: every bibimbap comes with a fried egg unless you ask.',
    after: 'keep',
  });
  return result?.data?.replyId ?? '';
}

async function failReply(replyId: string) {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.$executeRaw`UPDATE contact_replies
      SET send_after = app_now() - interval '1 second', undo_until = app_now() - interval '1 second'
      WHERE id = ${replyId}::uuid`,
  ]);
  mocks.email.mockRejectedValueOnce(new Error('smtp down'));
  await expect(service.sendReplyStep(replyId)).rejects.toThrow('smtp down');
  expect(await service.failReplyStep(replyId, 'send-failed')).toBe('ok');
}

async function deliveredReview(who: StaffMember, pool: 'REAL' | 'DEMO') {
  const dish = await migrator.menuItem.findFirstOrThrow({
    where: seededDishOnMenu,
    orderBy: { slug: 'asc' },
    select: { id: true, title: true, priceCents: true },
  });
  const order = await migrator.order.create({
    data: {
      number: await fixtureOrderNumber(migrator, 8_200_000),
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
            menuItemId: dish.id,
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
  const review = await migrator.review.create({
    data: {
      userId: who.userId,
      menuItemId: dish.id,
      orderId: order.id,
      rating: 5,
      // Demo reviews carry no words (F9).
      comment: pool === 'REAL' ? 'The broth was rich and the noodles chewy.' : null,
      pool,
    },
    select: { id: true },
  });
  await migrator.reviewReport.create({
    data: {
      reviewId: review.id,
      reporterId: otherCustomer.userId,
      reporterShortName: 'Maya C.',
      reason: 'other',
      note: 'A private note from a real customer about this review.',
      idempotencyKey: uuid(),
    },
  });
  await migrator.$executeRaw`INSERT INTO review_moderation (review_id, hidden_note)
    VALUES (${review.id}::uuid, 'A staff-only note')`;
  return review.id;
}

const anonymous: Actor = { kind: 'anonymous' };
const system: Actor = { kind: 'system', reason: 'contact rls test' };

/** Rows of `table` this actor reads, among the ones the suite made. */
async function visible(actor: Actor, table: string, column: string, among: string[]) {
  return runAs(actor, async (ctx) => {
    const rows = await db(ctx).$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM ${table} WHERE ${column} = ANY($1::uuid[])`,
      among,
    );
    return rows[0]?.n ?? 0;
  });
}

const columnOf = (table: string) => (table === 'contact_messages' ? 'id' : 'message_id');

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  const url = new URL(inject('migratorUrl'));
  url.username = 'foodz_readonly';
  url.password = 'test-readonly';
  readonly = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });

  sender = await staffMember(migrator, 'customer', { name: 'Olivia Park' });
  otherCustomer = await staffMember(migrator, 'customer', { name: 'Maya Chen' });
  partner = await staffMember(migrator, 'partner', { name: 'Leo Courier' });
  demoCustomer = await staffMember(migrator, 'customer', { name: 'Demo Customer', demo: true });
  support = await staffMember(migrator, 'support', { name: 'Sam Rivera' });
  support2 = await staffMember(migrator, 'support', { name: 'Jo Chen' });
  admin = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
  kitchen = await staffMember(migrator, 'kitchen');
  editor = await staffMember(migrator, 'content_editor');
  noTwoFactor = await staffMember(migrator, 'support', { twoFactor: false });

  await clearLimits();
  mocks.send.mockResolvedValue({ ids: ['event'] });
  mocks.email.mockResolvedValue({ providerMessageId: '<provider@example.com>' });
  // A real message from a signed-in customer, with a staff row, a reply, a note and events.
  ids.real = (await submit(sender.browser, form({ signedIn: true, email: '' }))).id;
  await reply(support, ids.real);
  switchBrowser(support.browser);
  await actions.addNoteAction({ messageId: ids.real, key: uuid(), body: 'Called her back.' });
  // A real message later marked as seeded sample data, and one from the shared demo customer.
  ids.sample = (await submit()).id;
  await reply(support, ids.sample);
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.$executeRaw`UPDATE contact_messages SET is_sample = true WHERE id = ${ids.sample}::uuid`,
  ]);
  ids.demo = (await submit(demoCustomer.browser, form({ signedIn: true, email: '' }))).id;
  if (!ids.real || !ids.sample || !ids.demo) throw new Error('a fixture message was not stored');

  reviews.real = await deliveredReview(sender, 'REAL');
  reviews.demo = await deliveredReview(demoCustomer, 'DEMO');
  // The real review is public now, which the demo admin's review policy shows.
  switchBrowser(sender.browser);
  await reviewActions.shareReviewAction({ reviewId: reviews.real, share: true });
  switchBrowser(support.browser);
  const published = await reviewActions.publishReviewAction({
    reviewId: reviews.real,
    expectedVersion: 1,
  });
  if (!published?.data) throw new Error('the fixture review was not published');
});

beforeEach(async () => {
  mocks.send.mockReset();
  mocks.send.mockResolvedValue({ ids: ['event'] });
  mocks.email.mockReset();
  mocks.email.mockResolvedValue({ providerMessageId: '<provider@example.com>' });
  mocks.turnstile.result = 'passed';
  await clearLimits();
});

afterAll(async () => {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.contactMessage.deleteMany({ where: { id: { in: sent } } }),
    migrator.review.deleteMany({ where: { orderId: { in: orderIds } } }),
    migrator.order.deleteMany({ where: { id: { in: orderIds } } }),
  ]);
  await clearLimits();
  await readonly.$disconnect();
  await migrator.$disconnect();
});

const all = () => [ids.real, ids.sample, ids.demo];
const both = () => [reviews.real, reviews.demo];

/** Rows per table, so a failure names the table. */
async function perTable(
  tables: readonly string[],
  read: (table: string) => Promise<number>,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of tables) counts[table] = await read(table);
  return counts;
}
const zeros = (tables: readonly string[]) => Object.fromEntries(tables.map((t) => [t, 0]));

describe('the contact tables, read raw as each role', () => {
  it.each([
    ['a guest', () => anonymous],
    ['the sender', () => sender.actor],
    ['another customer', () => otherCustomer.actor],
    ['a partner', () => partner.actor],
    ['the kitchen', () => kitchen.actor],
    ['a content editor', () => editor.actor],
  ])('gives %s no row of any contact table', async (_name, who) => {
    expect(
      await perTable(CONTACT_TABLES, (table) => visible(who(), table, columnOf(table), all())),
    ).toEqual(zeros(CONTACT_TABLES));
  });

  it('gives support, the admin and the system real rows, never the demo pool', async () => {
    for (const actor of [support.actor, admin.actor]) {
      expect(await visible(actor, 'contact_messages', 'id', all())).toBe(2);
      expect(await visible(actor, 'contact_messages', 'id', [ids.demo])).toBe(0);
      expect(await visible(actor, 'contact_replies', 'message_id', [ids.real])).toBe(1);
      expect(await visible(actor, 'contact_notes', 'message_id', [ids.real])).toBe(1);
    }
    expect(await visible(system, 'contact_messages', 'id', all())).toBe(3);
  });

  it('gives the demo admin sample and demo rows only', async () => {
    const demo = demoAdmin.actor;
    expect(await visible(demo, 'contact_messages', 'id', [ids.real])).toBe(0);
    expect(await visible(demo, 'contact_messages', 'id', [ids.sample, ids.demo])).toBe(2);
    const children = CONTACT_TABLES.slice(1);
    expect(
      await perTable(children, (table) => visible(demo, table, 'message_id', [ids.real])),
    ).toEqual(zeros(children));
    expect(await visible(demo, 'contact_replies', 'message_id', [ids.sample])).toBe(1);
  });

  it('gives the read-only role nothing', async () => {
    for (const table of CONTACT_TABLES) {
      await expect(readonly.$queryRawUnsafe(`SELECT 1 FROM ${table} LIMIT 1`)).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});

describe('the review side tables, read raw as each role', () => {
  it.each([
    ['a guest', () => anonymous],
    ['the author', () => sender.actor],
    ['the reporter', () => otherCustomer.actor],
    ['the kitchen', () => kitchen.actor],
    ['a content editor', () => editor.actor],
  ])('gives %s no row', async (_name, who) => {
    expect(
      await perTable(REVIEW_TABLES, (table) => visible(who(), table, 'review_id', both())),
    ).toEqual(zeros(REVIEW_TABLES));
  });

  it('gives support real rows, and the demo admin the demo review only (L2)', async () => {
    const tables = REVIEW_TABLES.slice(0, 2);
    const ones = Object.fromEntries(tables.map((t) => [t, 1]));
    expect(
      await perTable(tables, (table) => visible(support.actor, table, 'review_id', [reviews.real])),
    ).toEqual(ones);
    expect(
      await perTable(tables, (table) =>
        visible(demoAdmin.actor, table, 'review_id', [reviews.real]),
      ),
    ).toEqual(zeros(tables));
    expect(
      await perTable(tables, (table) =>
        visible(demoAdmin.actor, table, 'review_id', [reviews.demo]),
      ),
    ).toEqual(ones);
  });

  it('gives the read-only role nothing', async () => {
    for (const table of REVIEW_TABLES) {
      await expect(readonly.$queryRawUnsafe(`SELECT 1 FROM ${table} LIMIT 1`)).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  it('refuses a new review that presets its publish date (L4)', async () => {
    const order = orderIds[0] ?? '';
    const dish = await migrator.menuItem.findFirstOrThrow({
      where: seededDishOnMenu,
      orderBy: { slug: 'asc' },
      select: { id: true },
    });
    await expect(
      runAs(
        sender.actor,
        (ctx) =>
          db(ctx).$executeRaw`INSERT INTO reviews (id, user_id, menu_item_id, order_id, rating,
          first_published_at) VALUES (${uuid()}::uuid, ${sender.userId}::uuid,
          ${dish.id}::uuid, ${order}::uuid, 5, now() + interval '1 year')`,
      ),
    ).rejects.toThrow(/row-level security|violates/);
  });
});

describe('abuse cases', () => {
  it.each(['missing', 'failed', 'unavailable'])(
    'refuses a %s Turnstile answer (a wrong action reads as failed) before any point is spent',
    async (outcome) => {
      mocks.turnstile.result = outcome;
      const { result } = await submit();
      expect(result?.serverError?.code).toMatch(/^CAPTCHA_/);
      expect(await redis.keys('rl:contact.submit-site*')).toEqual([]);
    },
  );

  it('refuses the 21st message a day from one network, even with Redis counts cleared', async () => {
    const browser = newBrowser();
    const hash = networkHash(browser.ip);
    await redis.set(`rl:contact.submit-day:net:${hash}`, '20', 'EX', 86_400);
    expect((await submit(browser)).result?.serverError?.code).toBe('RATE_LIMITED');

    // Redis emptied (or down): the database's own count refuses the 21st.
    await migrator.contactMessage.createMany({
      data: Array.from({ length: 20 }, (_, n) => ({
        topic: 'feedback',
        name: 'Flood',
        email: `flood-${n}-${TAG}@example.com`,
        message: MESSAGE,
        networkHash: hash,
      })),
    });
    await clearLimits();
    expect((await submit(browser)).result?.serverError?.code).toBe('RATE_LIMITED');
    await migrator.$transaction([
      migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
      migrator.contactMessage.deleteMany({ where: { networkHash: hash } }),
    ]);
  });

  it('refuses the 6th message a day to one address and the 301st an hour on the site', async () => {
    const email = `limit-${TAG}@example.com`;
    for (let n = 0; n < 5; n += 1) {
      expect((await submit(newBrowser(), form({ email }))).result?.data).toBeDefined();
    }
    expect((await submit(newBrowser(), form({ email }))).result?.serverError?.code).toBe(
      'RATE_LIMITED',
    );
    await clearLimits();
    await redis.set('rl:contact.submit-site:site', '300', 'EX', 3600);
    expect((await submit()).result?.serverError?.code).toBe('RATE_LIMITED');
  });

  it('answers a replayed key only for the same address, and never echoes the stored one (L1)', async () => {
    const browser = newBrowser();
    const input = form();
    expect((await submit(browser, input)).result?.data?.email).toBe(input.email);
    const empty = await submit(browser, { ...input, email: '' });
    expect(empty.result?.serverError?.code).toBe('CONFLICT');
    expect(JSON.stringify(empty.result)).not.toContain(input.email);
    const garbled = await submit(browser, { ...input, email: 'not-an-address' });
    expect(garbled.result?.serverError?.code).toBe('CONFLICT');
  });

  it('refuses Undo after the window and by someone else', async () => {
    const { id } = await submit();
    const replyId = await reply(support, id);
    switchBrowser(support2.browser);
    expect((await actions.undoReplyAction({ replyId }))?.serverError).toBeDefined();
    await migrator.$transaction([
      migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
      migrator.$executeRaw`UPDATE contact_replies SET undo_until = app_now() - interval '1 second',
        send_after = app_now() - interval '1 second' WHERE id = ${replyId}::uuid`,
    ]);
    switchBrowser(support.browser);
    expect((await actions.undoReplyAction({ replyId }))?.serverError?.code).toBe(
      'UNDO_WINDOW_OVER',
    );
  });

  it('asks staff without two-factor for it, and refuses support assigning', async () => {
    switchBrowser(noTwoFactor.browser);
    expect((await actions.messagesListAction({}))?.serverError?.code).toBe('TWO_FACTOR_REQUIRED');
    const { id } = await submit();
    switchBrowser(support.browser);
    const assigned = await actions.assignMessageAction({
      messageId: id,
      expectedVersion: await versionOf(id),
      staffId: support2.userId,
    });
    expect(assigned?.serverError?.code).toBe('FORBIDDEN');
  });

  it('sends a failed reply again only to the holder, and never from Spam (L3)', async () => {
    const { id } = await submit();
    const replyId = await reply(support, id);
    await failReply(replyId);

    switchBrowser(support2.browser);
    const notHolder = await actions.retryReplyAction({
      messageId: id,
      expectedVersion: await versionOf(id),
      replyId,
    });
    expect(notHolder?.serverError?.code).toBe('NOT_HOLDER');

    switchBrowser(support.browser);
    await actions.spamMessageAction({ messageId: id, expectedVersion: await versionOf(id) });
    const spam = await actions.retryReplyAction({
      messageId: id,
      expectedVersion: await versionOf(id),
      replyId,
    });
    expect(spam?.serverError?.code).toBe('MESSAGE_IN_SPAM');
  });
});

describe('the step a stale version names', () => {
  // Closing a message nobody holds records "taken" and then "closed" in one transaction, at the
  // same instant. The newer of the two must win every time, not by the order of random ids.
  it('is the last step of a write that records two, every time', async () => {
    const { id } = await submit();
    switchBrowser(support.browser);
    for (let round = 0; round < 8; round += 1) {
      const closed = await actions.closeMessageAction({
        messageId: id,
        expectedVersion: await versionOf(id),
        outcome: 'answered',
      });
      expect(closed?.data?.view.status).toBe('CLOSED');
      const rows = await migrator.$queryRaw<{ step: string }[]>`
        SELECT app_contact_stale(${id}::uuid, 0) ->> 'step' AS step`;
      expect(rows[0]?.step).toBe('closed');
      const history = closed?.data?.view.history.map((line) => line.words) ?? [];
      expect(history[0]).toMatch(/closed/i);
      await actions.reopenMessageAction({ messageId: id, expectedVersion: await versionOf(id) });
      await actions.releaseMessageAction({ messageId: id, expectedVersion: await versionOf(id) });
    }
  });
});
