import { v5 as uuidv5 } from 'uuid';
import { addStoreDays, toStoreWall, weekdayOfDate } from '../../lib/store-time';
import type { Tx } from './index';

/*
 * F12.5's fixtures (contract §19, story "Seed data"), placed relative to `at` (T): Mango Sticky
 * Rice hidden since Oct 31 and sold out since the day before, Copy of Kimchi as Robin's draft,
 * Priya's S4301 (Bulgogi, rated 4 stars) and S4302 and Hana's S4303 (both Mango Sticky Rice),
 * Naengmyeon sold out since the Monday before T, and two favorites. Local and CI only; runs as
 * the migrator, which owns the menu tables and writes them past the definer functions.
 */

const NAMESPACE = '8f1c2d6e-5b3a-4e7f-9c0d-1a2b3c4d5e6f';
export const menuAdminSeedId = (name: string) => uuidv5(`menu-admin:${name}`, NAMESPACE);

const ZONE = 'America/New_York';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const TAX_BPS = 700;
const DELIVERY_FEE = 264;

export const MENU_ADMIN_ORDERS = ['S4301', 'S4302', 'S4303'] as const;
export const MENU_ADMIN_DISHES = {
  mango: menuAdminSeedId('dish:mango-sticky-rice'),
  copy: menuAdminSeedId('dish:copy-of-kimchi'),
} as const;

export const ROBIN_ELLIS = { email: 'admin2@foodz.example', name: 'Robin Ellis' } as const;

interface Person {
  id: string;
  name: string;
}

export interface MenuAdminPeople {
  /** Foodz Admin, who hid Mango Sticky Rice. */
  admin: Person;
  robin: Person;
  alex: Person;
  priya: Person;
  hana: Person;
  mila: Person;
  jordan: Person;
}

/** `days` store days before T's date, at `time` in the store's zone. */
function storeDaysBefore(at: Date, days: number, time: string): Date {
  const wall = addStoreDays(toStoreWall(at, ZONE).date, time, -days, ZONE, 'first');
  return wall.ok ? wall.at : new Date(at.getTime() - days * DAY);
}

/** The Monday before T (a week before when T is a Monday). */
function mondayBefore(at: Date): number {
  const order = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const today = order.indexOf(weekdayOfDate(toStoreWall(at, ZONE).date));
  return today === 0 ? 7 : today;
}

async function staffEvent(
  tx: Tx,
  dishId: string,
  kind: string,
  who: Person,
  role: 'admin' | 'kitchen',
  at: Date,
  changes: Record<string, unknown> = {},
  source: string | null = null,
) {
  await tx.$executeRaw`
    INSERT INTO menu_item_events (menu_item_id, kind, version, changes, source, actor_kind, actor_id,
      actor_name, actor_role, at)
    VALUES (${dishId}::uuid, ${kind}, 1, ${JSON.stringify(changes)}::jsonb, ${source}, 'staff',
      ${who.id}::uuid, ${who.name}, ${role}, ${at}::timestamp(3))`;
}

async function deliveredOrder(
  tx: Tx,
  number: (typeof MENU_ADMIN_ORDERS)[number],
  customer: Person,
  line: { dishId: string; title: string; price: number },
  deliveredAt: Date,
) {
  const tax = Math.floor((line.price * TAX_BPS * 2 + 10_000) / 20_000);
  const placedAt = new Date(deliveredAt.getTime() - 35 * MINUTE);
  await tx.order.create({
    data: {
      id: menuAdminSeedId(`order:${number}`),
      number,
      userId: customer.id,
      status: 'DELIVERED',
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      contactName: customer.name,
      contactPhone: '+16175550161',
      addressText: '1 Faneuil Hall Square, Boston, MA 02109',
      addressCity: 'Boston, MA 02109',
      addressLat: 42.3600335,
      addressLng: -71.0562341,
      distanceKm: 1.3,
      subtotalCents: line.price,
      deliveryFeeCents: DELIVERY_FEE,
      taxCents: tax,
      taxRateBps: TAX_BPS,
      tipCents: 0,
      totalCents: line.price + tax + DELIVERY_FEE,
      arrivalFromMinutes: 25,
      arrivalToMinutes: 35,
      placedAt,
      pickedUpAt: new Date(deliveredAt.getTime() - 12 * MINUTE),
      deliveredAt,
      createdAt: new Date(placedAt.getTime() - MINUTE),
      items: {
        create: [
          {
            menuItemId: line.dishId,
            title: line.title,
            unitPriceCents: line.price,
            quantity: 1,
            flavors: [],
          },
        ],
      },
    },
  });
}

/**
 * Robin Ellis (ADMIN with two-factor, the story's second admin): made on the first run with the
 * sample password and a seeded authenticator, like the other sample staff.
 */
export async function ensureRobinEllis(
  tx: Tx,
  facts: { twoFactor: { secret: string; backupCodes: string }; passwordHash: string | null },
  at: Date,
): Promise<Person> {
  const found = await tx.user.findUnique({
    where: { email: ROBIN_ELLIS.email },
    select: { id: true, name: true },
  });
  const id = found?.id ?? menuAdminSeedId('user:robin-ellis');
  if (!found) {
    await tx.user.create({
      data: {
        id,
        name: ROBIN_ELLIS.name,
        email: ROBIN_ELLIS.email,
        emailVerified: true,
        isSample: true,
        role: 'admin',
        createdAt: new Date(at.getTime() - 120 * DAY),
      },
    });
  }
  if (facts.passwordHash && !found) {
    await tx.account.create({
      data: {
        id: menuAdminSeedId(`credential:${id}`),
        userId: id,
        providerId: 'credential',
        accountId: id,
        password: facts.passwordHash,
      },
    });
  }
  await tx.twoFactor.deleteMany({ where: { userId: id } });
  await tx.twoFactor.create({
    data: {
      id: menuAdminSeedId(`two-factor:${id}`),
      userId: id,
      secret: facts.twoFactor.secret,
      backupCodes: facts.twoFactor.backupCodes,
      verified: true,
    },
  });
  await tx.user.update({ where: { id }, data: { role: 'admin', twoFactorEnabled: true } });
  return { id, name: found?.name ?? ROBIN_ELLIS.name };
}

/** Removes this fixture's own rows: its orders (with their lines and rating), favorites and dishes. */
export async function clearMenuAdminFixtures(
  tx: Tx,
  people: Pick<MenuAdminPeople, 'mila' | 'jordan'>,
) {
  const orderIds = MENU_ADMIN_ORDERS.map((number) => menuAdminSeedId(`order:${number}`));
  await tx.review.deleteMany({ where: { orderId: { in: orderIds } } });
  await tx.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
  await tx.order.deleteMany({ where: { id: { in: orderIds } } });
  const bulgogi = await tx.menuItem.findUnique({
    where: { slug: 'bulgogi' },
    select: { id: true },
  });
  await tx.favorite.deleteMany({
    where: {
      OR: [
        { userId: people.mila.id, menuItemId: MENU_ADMIN_DISHES.mango },
        ...(bulgogi ? [{ userId: people.jordan.id, menuItemId: bulgogi.id }] : []),
      ],
    },
  });
  await tx.menuItem.deleteMany({ where: { id: { in: Object.values(MENU_ADMIN_DISHES) } } });
}

export async function resetMenuAdminFixtures(tx: Tx, people: MenuAdminPeople, at: Date) {
  await clearMenuAdminFixtures(tx, people);
  const seeded = await tx.menuItem.findMany({
    where: { slug: { in: ['kimchi', 'bulgogi', 'naengmyeon'] } },
    select: { id: true, slug: true, title: true, priceCents: true, images: true },
  });
  const dish = (slug: string) => {
    const found = seeded.find((row) => row.slug === slug);
    if (!found) throw new Error('Run the seed first: Kimchi, Bulgogi and Naengmyeon are missing.');
    return found;
  };
  const kimchi = dish('kimchi');
  const bulgogi = dish('bulgogi');
  const naengmyeon = dish('naengmyeon');

  // Mango Sticky Rice: on the menu from T − 60 days, sold out Fri, Oct 30, hidden Sat, Oct 31.
  const published = new Date(at.getTime() - 60 * DAY);
  const soldOutAt = storeDaysBefore(at, 42, '20:15');
  const hiddenAt = storeDaysBefore(at, 41, '10:05');
  const end = await tx.menuItem.aggregate({
    where: { cuisine: 'THAI', onMenu: true },
    _max: { position: true },
  });
  await tx.menuItem.create({
    data: {
      id: MENU_ADMIN_DISHES.mango,
      slug: 'mango-sticky-rice',
      title: 'Mango Sticky Rice',
      description: 'Sweet coconut sticky rice with ripe mango slices and toasted mung beans.',
      priceCents: 899,
      cuisine: 'THAI',
      images: [],
      flavors: ['Extra coconut cream'],
      prepMinutes: 10,
      tags: ['VEGETARIAN'],
      isAvailable: false,
      soldOutAt,
      soldOutById: people.alex.id,
      publishedAt: published,
      onMenuSince: null,
      hiddenAt,
      hiddenById: people.admin.id,
      hiddenReason: 'Out of season',
      position: (end._max.position ?? 0) + 1024,
      createdById: people.admin.id,
      updatedById: people.admin.id,
      createdAt: published,
      editedAt: published,
    },
  });
  await staffEvent(tx, MENU_ADMIN_DISHES.mango, 'created', people.admin, 'admin', published);
  await staffEvent(tx, MENU_ADMIN_DISHES.mango, 'put-on', people.admin, 'admin', published, {
    first: true,
  });
  await staffEvent(
    tx,
    MENU_ADMIN_DISHES.mango,
    'sold-out',
    people.alex,
    'kitchen',
    soldOutAt,
    { soldOutAt: soldOutAt.toISOString(), soldOutBy: people.alex.id },
    'board',
  );
  await staffEvent(tx, MENU_ADMIN_DISHES.mango, 'hidden', people.admin, 'admin', hiddenAt, {
    reason: 'Out of season',
  });

  // Copy of Kimchi: Robin's draft from T − 1 day, with Kimchi's photo.
  const copied = new Date(at.getTime() - DAY);
  const photo = kimchi.images[0] ?? null;
  await tx.menuItem.create({
    data: {
      id: MENU_ADMIN_DISHES.copy,
      slug: 'copy-of-kimchi',
      title: 'Copy of Kimchi',
      description: 'House-fermented napa cabbage with chili, garlic and ginger.',
      priceCents: kimchi.priceCents,
      cuisine: 'KOREAN',
      images: photo ? [photo] : [],
      flavors: [],
      prepMinutes: 5,
      createdById: people.robin.id,
      updatedById: people.robin.id,
      createdAt: copied,
      editedAt: copied,
    },
  });
  if (photo) {
    await tx.$executeRaw`
      INSERT INTO menu_item_photos (menu_item_id, position, url, made_as, decorative, added_at)
      VALUES (${MENU_ADMIN_DISHES.copy}::uuid, 1, ${photo}, 'SEEDED', true, ${copied}::timestamp(3))`;
  }
  await staffEvent(tx, MENU_ADMIN_DISHES.copy, 'duplicated', people.robin, 'admin', copied, {
    fromId: kimchi.id,
  });

  // Priya's S4301 (Nov 27, Bulgogi, 4 stars) and S4302, Hana's S4303: delivered, no deliveries.
  const s4301At = storeDaysBefore(at, 14, '19:20');
  await deliveredOrder(
    tx,
    'S4301',
    people.priya,
    { dishId: bulgogi.id, title: bulgogi.title, price: bulgogi.priceCents },
    s4301At,
  );
  await tx.review.create({
    data: {
      userId: people.priya.id,
      menuItemId: bulgogi.id,
      orderId: menuAdminSeedId('order:S4301'),
      rating: 4,
      createdAt: new Date(s4301At.getTime() + 2 * 60 * MINUTE),
    },
  });
  const mango = { dishId: MENU_ADMIN_DISHES.mango, title: 'Mango Sticky Rice', price: 899 };
  await deliveredOrder(tx, 'S4302', people.priya, mango, storeDaysBefore(at, 50, '13:10'));
  await deliveredOrder(tx, 'S4303', people.hana, mango, storeDaysBefore(at, 47, '18:45'));

  // Naengmyeon: sold out since the Monday before T, 6:40 pm, by Alex.
  const naengmyeonAt = storeDaysBefore(at, mondayBefore(at), '18:40');
  await tx.$executeRaw`SELECT set_config('foodz.availability_from', 'board', true)`;
  await tx.menuItem.update({
    where: { id: naengmyeon.id },
    data: { isAvailable: false, soldOutAt: naengmyeonAt, soldOutById: people.alex.id },
  });

  // Mila's Mango Sticky Rice, and Jordan's Bulgogi beside Dana's (the base seed's).
  await tx.favorite.createMany({
    data: [
      { userId: people.mila.id, menuItemId: MENU_ADMIN_DISHES.mango },
      { userId: people.jordan.id, menuItemId: bulgogi.id },
    ],
    skipDuplicates: true,
  });

  return { dishes: 2, orders: MENU_ADMIN_ORDERS.length, favorites: 2, reviews: 1 };
}
