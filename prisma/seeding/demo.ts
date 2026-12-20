import { v5 as uuidv5 } from 'uuid';
import { KINDS, type KindType } from '../../lib/notifications/kinds';
import type { Prisma } from '../../server/db/generated/client';
import { DEMO_ACCOUNTS, DEMO_FAVORITE_SLUGS, type Tx } from './index';

/*
 * F19 D1-D4: the parts of the demo's story no other fixture writes, and the demo reset. Every
 * date is relative to `now`. Runs as the migrator, after the seed (with SEED_SAMPLE_ACCOUNTS=1),
 * `seed:partners`, `seed:support` and `seed:users`; local and CI databases only.
 *
 * - Notices (F17 contract §25.2): Dana's 8 (3 unread), Riley's 6 ("Practice data.", 2 unread),
 *   the demo admin's 2.
 * - The inbox (F14): four sample messages, one in each place a message sits.
 * - Reviews (F14): two of Mila's comments shared, one waiting for a check and one published,
 *   beside her private one from `seed:users`.
 * - The audit log (F18): what the sample staff did, so the demo admin's page has entries.
 *
 * A rerun puts each of these back as it was: the story's own rows are found by fixed ids and
 * written again. Audit entries can't be changed, so they are added at most once a week.
 */

const NAMESPACE = '8c1d7a52-5b1e-4f0e-9a37-2f4b9d0c6e11';
const storyId = (name: string) => uuidv5(`demo-story:${name}`, NAMESPACE);

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The device line on the story's audit entries, which tells a rerun they are there. */
export const STORY_AUDIT_DEVICE = 'seed:demo';

const EMAILS = {
  dana: 'demo.customer@foodz.example',
  riley: 'demo.partner@foodz.example',
  demoAdmin: 'demo.admin@foodz.example',
  morgan: 'support@foodz.example',
  noor: 'support2@foodz.example',
  alex: 'kitchen@foodz.example',
  taylor: 'editor@foodz.example',
  mila: 'mila.customer@foodz.example',
  sam: 'suspended.customer@foodz.example',
} as const;
type Person = keyof typeof EMAILS;

interface Notice {
  key: string;
  type: KindType;
  title: string;
  body: string;
  link: string | null;
  /** How long ago it arrived. */
  agoMs: number;
  read: boolean;
}

const DANA_NOTICES: readonly Notice[] = [
  {
    key: 'dana-accepted',
    type: 'order.accepted',
    title: 'The kitchen has your order',
    body: "We're making it now. We'll tell you when it's on its way.",
    link: '/account/orders',
    agoMs: 12 * MINUTE_MS,
    read: false,
  },
  {
    key: 'dana-help-answered',
    type: 'help.answered',
    title: 'Support answered your question',
    body: 'Morgan replied about the missing dumplings.',
    link: '/account/orders',
    agoMs: 2 * HOUR_MS,
    read: false,
  },
  {
    key: 'dana-rate',
    type: 'order.rate-reminder',
    title: 'How was dinner?',
    body: 'Rate your dishes and your courier. It takes a few seconds.',
    link: '/account/orders',
    agoMs: 26 * HOUR_MS,
    read: false,
  },
  {
    key: 'dana-delivered',
    type: 'order.delivered',
    title: 'Your order was delivered',
    body: 'Enjoy your meal.',
    link: '/account/orders',
    agoMs: 27 * HOUR_MS,
    read: true,
  },
  {
    key: 'dana-picked-up',
    type: 'order.picked-up',
    title: 'Your courier has your order',
    body: 'Riley is on the way.',
    link: '/account/orders',
    agoMs: 27 * HOUR_MS + 18 * MINUTE_MS,
    read: true,
  },
  {
    key: 'dana-refunded',
    type: 'order.refunded',
    title: 'Your refund is on its way',
    body: '$8.50 back to your card. It can take 5 to 10 days to show.',
    link: '/account/orders',
    agoMs: 3 * DAY_MS,
    read: true,
  },
  {
    key: 'dana-decided',
    type: 'help.decided',
    title: 'We decided on your request',
    body: 'Store credit of $6.00 is on your account.',
    link: '/account/credit',
    agoMs: 4 * DAY_MS,
    read: true,
  },
  {
    key: 'dana-receipt',
    type: 'order.receipt',
    title: 'Your receipt',
    body: 'Thanks for ordering from Foodz.',
    link: '/account/orders',
    agoMs: 6 * DAY_MS,
    read: true,
  },
];

const RILEY_NOTICES: readonly Notice[] = [
  {
    key: 'riley-payout',
    type: 'earnings.payout-recorded',
    title: 'Payout recorded: $212.40',
    body: 'Practice data. It covers last week’s deliveries and tips.',
    link: '/partner/earnings',
    agoMs: 3 * HOUR_MS,
    read: false,
  },
  {
    key: 'riley-report-closed',
    type: 'support.report-closed',
    title: 'Your report was closed',
    body: 'Practice data. Support looked into the blocked entrance you reported.',
    link: '/partner/notifications',
    agoMs: 9 * HOUR_MS,
    read: false,
  },
  {
    key: 'riley-cash',
    type: 'earnings.cash-recorded',
    title: 'Cash hand-in recorded: $46.00',
    body: 'Practice data. You hold no cash now.',
    link: '/partner/earnings',
    agoMs: 2 * DAY_MS,
    read: true,
  },
  {
    key: 'riley-offline',
    type: 'partner.offline-missed-offers',
    title: 'We took you offline',
    body: 'Practice data. Three offers in a row went unanswered.',
    link: '/partner',
    agoMs: 3 * DAY_MS,
    read: true,
  },
  {
    key: 'riley-statement',
    type: 'partner.weekly-statement',
    title: 'Your week: 23 deliveries',
    body: 'Practice data. $318.75 in pay and tips.',
    link: '/partner/earnings',
    agoMs: 5 * DAY_MS,
    read: true,
  },
  {
    key: 'riley-approved',
    type: 'partner.approved',
    title: 'You’re approved to deliver',
    body: 'Practice data. Go online whenever you’re ready.',
    link: '/partner',
    agoMs: 20 * DAY_MS,
    read: true,
  },
];

const DEMO_ADMIN_NOTICES: readonly Notice[] = [
  {
    key: 'admin-assigned',
    type: 'support.assigned',
    title: 'A case was handed to you',
    body: 'Morgan Diaz handed you a refund request to decide.',
    link: '/admin/support',
    agoMs: 40 * MINUTE_MS,
    read: false,
  },
  {
    key: 'admin-taken-over',
    type: 'support.taken-over',
    title: 'Noor took over a case',
    body: 'Noor Rahman is working a case you held.',
    link: '/admin/support',
    agoMs: 5 * HOUR_MS,
    read: true,
  },
];

interface SampleMessage {
  key: string;
  topic: 'order' | 'allergies' | 'catering' | 'feedback';
  name: string;
  email: string;
  phone: string | null;
  message: string;
  orderRef: string | null;
  agoMs: number;
  status: 'NEW' | 'OPEN' | 'CLOSED';
  /** Who holds it (OPEN), or who closed it (CLOSED). */
  staff?: Person;
}

const SAMPLE_MESSAGES: readonly SampleMessage[] = [
  {
    key: 'message-allergies',
    topic: 'allergies',
    name: 'Lena Ortiz',
    email: 'lena.ortiz@example.com',
    phone: null,
    message:
      'Is the japchae made with any sesame oil? My son is allergic and we would love to order it tonight.',
    orderRef: null,
    agoMs: 25 * MINUTE_MS,
    status: 'NEW',
  },
  {
    key: 'message-catering',
    topic: 'catering',
    name: 'Owen Brandt',
    email: 'owen.brandt@example.com',
    phone: '+1 617 555 0173',
    message:
      'We have a team lunch for 30 people on Friday. Can you do a mix of bibimbap and pad thai, delivered at noon?',
    orderRef: null,
    agoMs: 3 * HOUR_MS,
    status: 'NEW',
  },
  {
    key: 'message-order',
    topic: 'order',
    name: 'Priya Shah',
    email: 'second.customer@foodz.example',
    phone: null,
    message:
      'My order came without the extra kimchi I paid for. Everything else was great, just letting you know.',
    orderRef: 'S1001',
    agoMs: 7 * HOUR_MS,
    status: 'OPEN',
    staff: 'morgan',
  },
  {
    key: 'message-feedback',
    topic: 'feedback',
    name: 'Hana Kim',
    email: 'history.customer@foodz.example',
    phone: null,
    message: 'The new tteokbokki is fantastic. Please keep it on the menu after the winter.',
    orderRef: null,
    agoMs: 2 * DAY_MS,
    status: 'CLOSED',
    staff: 'noor',
  },
];

/** Allergy questions are on a 120-minute clock (amber at 30); the rest 480 (120). F14 §1.4. */
const budgetOf = (topic: SampleMessage['topic']) =>
  topic === 'allergies'
    ? { minutes: 120, amber: 30, urgent: true }
    : { minutes: 480, amber: 120, urgent: false };

interface SharedReview {
  key: string;
  order: string;
  rating: number;
  comment: string;
  state: 'WAITING' | 'PUBLISHED';
  sharedAgoMs: number;
}

const SHARED_REVIEWS: readonly SharedReview[] = [
  {
    key: 'review-waiting',
    order: 'S4001',
    rating: 4,
    comment: 'Generous rolls and the pickled radish was crisp. Would order again.',
    state: 'WAITING',
    sharedAgoMs: 90 * MINUTE_MS,
  },
  {
    key: 'review-published',
    order: 'S4002',
    rating: 5,
    comment: 'Still warm when it arrived, and the sesame came through in every bite.',
    state: 'PUBLISHED',
    sharedAgoMs: 6 * DAY_MS,
  },
];

interface StoryAudit {
  action: string;
  actor: Person;
  actorRole: string;
  agoMs: number;
  target: (ids: StoryIds) => { type: string; id: string | null };
  data?: Prisma.InputJsonObject;
}

interface StoryIds {
  people: Record<Person, string>;
  firstCase: string | null;
  gimbap: string | null;
  firstPost: string | null;
}

const STORY_AUDIT: readonly StoryAudit[] = [
  {
    action: 'support.refund-approved',
    actor: 'morgan',
    actorRole: 'support',
    agoMs: 50 * MINUTE_MS,
    target: (ids) => ({ type: 'support_case', id: ids.firstCase }),
    data: { amountCents: 850 },
  },
  {
    action: 'support.report-upheld',
    actor: 'morgan',
    actorRole: 'support',
    agoMs: 3 * HOUR_MS,
    target: (ids) => ({ type: 'support_case', id: ids.firstCase }),
  },
  {
    action: 'menu.dish-sold-out',
    actor: 'alex',
    actorRole: 'kitchen',
    agoMs: 5 * HOUR_MS,
    target: (ids) => ({ type: 'menu_item', id: ids.gimbap }),
  },
  {
    action: 'menu.dish-back-on',
    actor: 'alex',
    actorRole: 'kitchen',
    agoMs: 4 * HOUR_MS,
    target: (ids) => ({ type: 'menu_item', id: ids.gimbap }),
  },
  {
    action: 'user.banned',
    actor: 'noor',
    actorRole: 'support',
    agoMs: 2 * DAY_MS,
    target: (ids) => ({ type: 'user', id: ids.people.sam }),
    data: { reason: 'Repeated refund requests for orders that arrived' },
  },
  {
    action: 'blog.post-published',
    actor: 'taylor',
    actorRole: 'content_editor',
    agoMs: 3 * DAY_MS,
    target: (ids) => ({ type: 'blog_post', id: ids.firstPost }),
  },
];

async function peopleOf(tx: Tx): Promise<Record<Person, string>> {
  const rows = await tx.user.findMany({
    where: { email: { in: Object.values(EMAILS) } },
    select: { id: true, email: true },
  });
  const idOf = (person: Person) => {
    const id = rows.find((row) => row.email === EMAILS[person])?.id;
    if (!id) {
      throw new Error(
        `${EMAILS[person]} is missing. Run the seed with SEED_SAMPLE_ACCOUNTS=1, then seed:users.`,
      );
    }
    return id;
  };
  return {
    dana: idOf('dana'),
    riley: idOf('riley'),
    demoAdmin: idOf('demoAdmin'),
    morgan: idOf('morgan'),
    noor: idOf('noor'),
    alex: idOf('alex'),
    taylor: idOf('taylor'),
    mila: idOf('mila'),
    sam: idOf('sam'),
  };
}

const demoIds = (people: Record<Person, string>) => [people.dana, people.riley, people.demoAdmin];

async function writeNotices(tx: Tx, people: Record<Person, string>, now: Date) {
  await tx.notification.deleteMany({ where: { userId: { in: demoIds(people) } } });
  const rows = (
    [
      [people.dana, DANA_NOTICES],
      [people.riley, RILEY_NOTICES],
      [people.demoAdmin, DEMO_ADMIN_NOTICES],
    ] as const
  ).flatMap(([userId, notices]) =>
    notices.map((notice) => {
      const at = new Date(now.getTime() - notice.agoMs);
      return {
        id: storyId(notice.key),
        userId,
        type: notice.type,
        audience: KINDS[notice.type].audience,
        category: KINDS[notice.type].category,
        title: notice.title,
        body: notice.body,
        link: notice.link,
        readAt: notice.read ? new Date(at.getTime() + 10 * MINUTE_MS) : null,
        createdAt: at,
      };
    }),
  );
  await tx.notification.createMany({ data: rows });
  return rows.length;
}

async function writeMessages(tx: Tx, people: Record<Person, string>, now: Date) {
  const ids = SAMPLE_MESSAGES.map((message) => storyId(message.key));
  await tx.contactMessage.deleteMany({ where: { id: { in: ids } } });
  const staffNames = await tx.user.findMany({
    where: { id: { in: [people.morgan, people.noor] } },
    select: { id: true, name: true },
  });
  const nameOf = (id: string) => staffNames.find((row) => row.id === id)?.name ?? null;
  for (const message of SAMPLE_MESSAGES) {
    const id = storyId(message.key);
    const received = new Date(now.getTime() - message.agoMs);
    const budget = budgetOf(message.topic);
    const closed = message.status === 'CLOSED';
    const staff = message.staff ? people[message.staff] : null;
    const activity = closed ? new Date(received.getTime() + 3 * HOUR_MS) : received;
    await tx.contactMessage.create({
      data: {
        id,
        topic: message.topic,
        name: message.name,
        email: message.email,
        phone: message.phone,
        phoneE164: message.phone?.replaceAll(' ', '') ?? null,
        message: message.message,
        orderRef: message.orderRef,
        pool: 'REAL',
        isSample: true,
        status: message.status,
        outcome: closed ? 'no-answer-needed' : null,
        urgent: budget.urgent,
        clockStartedAt: closed ? null : received,
        dueMinutes: closed ? null : budget.minutes,
        amberMinutes: closed ? null : budget.amber,
        dueAt: closed ? null : new Date(received.getTime() + budget.minutes * MINUTE_MS),
        noClock: closed ? 'closed' : null,
        receivedAt: received,
        lastActivityAt: activity,
        closedAt: closed ? activity : null,
        version: message.status === 'NEW' ? 1 : 2,
        createdAt: received,
        updatedAt: activity,
      },
    });
    await tx.contactMessageStaff.create({
      data: {
        messageId: id,
        ...(message.status === 'OPEN' && staff
          ? {
              holderId: staff,
              holderName: nameOf(staff),
              heldSince: new Date(received.getTime() + 20 * MINUTE_MS),
              holderActiveAt: new Date(received.getTime() + 20 * MINUTE_MS),
            }
          : {}),
        ...(closed && staff ? { closedBy: staff, closedByName: nameOf(staff) } : {}),
      },
    });
    await tx.contactEvent.create({
      data: {
        messageId: id,
        kind: 'received',
        actorKind: 'sender',
        data: { turnstile: 'passed' },
        versionAfter: 1,
        createdAt: received,
      },
    });
    if (staff && message.status !== 'NEW') {
      await tx.contactEvent.create({
        data: {
          messageId: id,
          kind: closed ? 'closed' : 'taken',
          actorKind: 'staff',
          actorId: staff,
          actorName: nameOf(staff),
          actorRole: 'support',
          data: closed ? { outcome: 'no-answer-needed' } : {},
          versionAfter: 2,
          createdAt: closed ? activity : new Date(received.getTime() + 20 * MINUTE_MS),
        },
      });
    }
  }
  return SAMPLE_MESSAGES.length;
}

async function writeReviews(tx: Tx, people: Record<Person, string>, now: Date) {
  const orders = await tx.order.findMany({
    where: { number: { in: SHARED_REVIEWS.map((review) => review.order) }, userId: people.mila },
    select: { id: true, number: true, items: { select: { menuItemId: true }, take: 1 } },
  });
  let written = 0;
  const dishes = new Set<string>();
  for (const review of SHARED_REVIEWS) {
    const order = orders.find((row) => row.number === review.order);
    const menuItemId = order?.items[0]?.menuItemId;
    if (!order || !menuItemId) continue;
    dishes.add(menuItemId);
    const id = storyId(review.key);
    const shared = new Date(now.getTime() - review.sharedAgoMs);
    const published = review.state === 'PUBLISHED' ? new Date(shared.getTime() + HOUR_MS) : null;
    await tx.review.deleteMany({ where: { orderId: order.id, menuItemId } });
    await tx.review.create({
      data: {
        id,
        userId: people.mila,
        menuItemId,
        orderId: order.id,
        rating: review.rating,
        comment: review.comment,
        isSample: true,
        shareState: review.state,
        shareVersion: 1,
        sharedAt: shared,
        publishedAt: published,
        firstPublishedAt: published,
        createdAt: new Date(shared.getTime() - 10 * MINUTE_MS),
      },
    });
    await tx.reviewModeration.create({
      data: {
        reviewId: id,
        dueAt: review.state === 'WAITING' ? new Date(shared.getTime() + 8 * HOUR_MS) : null,
        ...(published
          ? {
              publishedBy: people.morgan,
              publishedByName: 'Morgan Diaz',
              publishedWords: review.comment,
              publishedWordsAt: published,
            }
          : {}),
      },
    });
    await tx.reviewEvent.create({
      data: {
        reviewId: id,
        kind: 'shared',
        actorKind: 'author',
        actorId: people.mila,
        shareVersionAfter: 1,
        createdAt: shared,
      },
    });
    if (published) {
      await tx.reviewEvent.create({
        data: {
          reviewId: id,
          kind: 'published',
          actorKind: 'staff',
          actorId: people.morgan,
          actorName: 'Morgan Diaz',
          actorRole: 'support',
          shareVersionAfter: 1,
          createdAt: published,
        },
      });
    }
    written += 1;
  }
  for (const dish of dishes) await tx.$executeRaw`SELECT app_recalc_dish_rating(${dish}::uuid)`;
  return written;
}

async function writeAudit(tx: Tx, people: Record<Person, string>, now: Date) {
  // One transaction runs one query at a time: each is awaited in turn.
  const firstCase = await tx.supportCase.findFirst({
    orderBy: { number: 'asc' },
    select: { id: true },
  });
  const gimbap = await tx.menuItem.findUnique({ where: { slug: 'gimbap' }, select: { id: true } });
  const firstPost = await tx.blogPost.findFirst({
    where: { firstPublishedAt: { not: null }, unpublishedAt: null, deletedAt: null },
    orderBy: { firstPublishedAt: 'asc' },
    select: { id: true },
  });
  const ids: StoryIds = {
    people,
    firstCase: firstCase?.id ?? null,
    gimbap: gimbap?.id ?? null,
    firstPost: firstPost?.id ?? null,
  };
  // Audit entries are never changed or deleted (F18 §7.1), so a rerun adds a set only when the
  // newest is more than a week old: the page always has recent entries, and reruns don't pile up.
  const recent = await tx.auditLog.count({
    where: {
      userAgent: STORY_AUDIT_DEVICE,
      createdAt: { gt: new Date(now.getTime() - 7 * DAY_MS) },
    },
  });
  if (recent > 0) return 0;
  const rows = STORY_AUDIT.map((entry) => {
    const target = entry.target(ids);
    return {
      actorId: people[entry.actor],
      actorRole: entry.actorRole,
      action: entry.action,
      targetType: target.type,
      targetId: target.id,
      userAgent: STORY_AUDIT_DEVICE,
      data: entry.data ?? {},
      createdAt: new Date(now.getTime() - entry.agoMs),
      isDemo: false,
      demoVisible: true,
    };
  });
  await tx.auditLog.createMany({ data: rows });
  return rows.length;
}

/** Writes the story's notices, messages, shared reviews and audit entries again. */
export async function writeDemoStory(tx: Tx, now: Date) {
  const people = await peopleOf(tx);
  // The story's messages and reviews carry append-only histories (F14); they go with their rows.
  await tx.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`;
  return {
    notices: await writeNotices(tx, people, now),
    messages: await writeMessages(tx, people, now),
    reviews: await writeReviews(tx, people, now),
    auditEntries: await writeAudit(tx, people, now),
  };
}

/**
 * The demo reset's own part (F19 D4): what the shared demo accounts may change goes back. As the
 * platform, the nightly job's F9 and F10 steps (demo ratings, ledger rows, finished demo orders,
 * demo cases and credit); then F17's notices and settings, F14's DEMO messages (I4), Dana's
 * favorites and the demo accounts' names. `writeDemoStory` puts the samples back afterwards.
 */
export async function resetDemoAccounts(tx: Tx) {
  const demo = await tx.user.findMany({
    where: { email: { in: DEMO_ACCOUNTS.map((account) => account.email) } },
    select: { id: true, email: true },
  });
  const idOf = (email: string) => demo.find((row) => row.email === email)?.id;
  const dana = idOf(EMAILS.dana);
  if (!dana || demo.length < DEMO_ACCOUNTS.length) {
    throw new Error('The demo accounts are missing. Run the seed first.');
  }
  const ids = demo.map((row) => row.id);
  await tx.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`;

  await tx.$executeRaw`SELECT set_config('app.role', 'system', true)`;
  const [support] = await tx.$queryRaw<
    { result: unknown }[]
  >`SELECT app_reset_demo_f10() AS result`;
  const [earnings] = await tx.$queryRaw<
    { result: unknown }[]
  >`SELECT app_reset_demo_f9() AS result`;
  await tx.$executeRaw`SELECT set_config('app.role', '', true)`;

  const notices = await tx.notification.deleteMany({ where: { userId: { in: ids } } });
  const settings = await tx.notificationSetting.deleteMany({ where: { userId: { in: ids } } });
  const messages = await tx.contactMessage.deleteMany({ where: { pool: 'DEMO' } });

  const favoriteDishes = await tx.menuItem.findMany({
    where: { slug: { in: [...DEMO_FAVORITE_SLUGS] } },
    select: { id: true, slug: true },
  });
  const favorites = await tx.favorite.deleteMany({ where: { userId: dana } });
  const now = Date.now();
  await tx.favorite.createMany({
    data: favoriteDishes.map((dish) => ({
      userId: dana,
      menuItemId: dish.id,
      // As the seed writes them: Bulgogi saved last, so it leads the list.
      createdAt: new Date(now - (dish.slug === 'bulgogi' ? 1 : 2) * DAY_MS),
    })),
  });

  for (const account of DEMO_ACCOUNTS) {
    await tx.user.update({
      where: { email: account.email },
      data: { name: account.name, phone: null, image: null },
    });
  }

  return {
    support: support?.result,
    earnings: earnings?.result,
    notices: notices.count,
    settings: settings.count,
    demoMessages: messages.count,
    favorites: favorites.count,
  };
}
