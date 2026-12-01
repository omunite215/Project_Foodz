import { v5 as uuidv5 } from 'uuid';
import { newCreditCode } from '../../server/modules/support/credit-code';
import { clearEarningsForOrders, type Tx } from './earnings';
import { clearBanLinksForOrders } from './users-clear';

/*
 * F11's fixtures (contract §22, story "Users fixtures"), placed relative to `at` (T): Mila with
 * six delivered orders (S4004 by Grace), her credit, favorites and ratings; Theo, Ezra (sharing
 * Sam's phone and card), Robin (ADMIN); Sam's and Nora's ban records with Nora's cash still to
 * hand in; and Theo's 15-minute ban from the run time. Local and CI only; runs as the migrator,
 * which owns the F11 tables and the users' ban columns and writes them directly.
 */

const NAMESPACE = '0d8e6b4a-2f71-4c3e-9a58-6b1d7e2c9f40';
const seedId = (name: string) => uuidv5(name, NAMESPACE);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TAX_BPS = 700;
const DELIVERY_FEE = 264;

export const USER_FIXTURE_ORDERS = [
  'S4001',
  'S4002',
  'S4003',
  'S4004',
  'S4005',
  'S4006',
  'S4101',
  'S4102',
] as const;
type FixtureNumber = (typeof USER_FIXTURE_ORDERS)[number];

export const USER_FIXTURES = {
  mila: { email: 'mila.customer@foodz.example', name: 'Mila Novak', phone: '+16175550144' },
  theo: { email: 'theo.customer@foodz.example', name: 'Theo Park', phone: null },
  ezra: { email: 'ezra.customer@foodz.example', name: 'Ezra Cole', phone: '+16175550188' },
  robin: { email: 'robin.admin@foodz.example', name: 'Robin Hayes', phone: null },
} as const;

/** The sample card both Sam and Ezra paid with; only its keyed hash is stored, as the app does. */
export const SHARED_SAMPLE_FINGERPRINT = 'fp_sample_shared';

export interface UserFixturePeople {
  /** Foodz Admin (the seed's owner account), who banned Sam and Nora. */
  admin: { id: string; name: string };
  morgan: { id: string; name: string };
  sam: string;
  nora: { userId: string; partnerId: string };
  grace: string;
  luis: string;
  /** Robin's authenticator, encrypted the way the library stores it (A94.3 needs an active admin). */
  robinTwoFactor: { secret: string; backupCodes: string };
  /** `SHARED_SAMPLE_FINGERPRINT` under the app's keyed hash (server/security/card-fingerprint.ts). */
  sharedFingerprintHash: string;
  /**
   * The sample customers' password hash (copied from a sample customer the main seed made), so
   * Mila, Theo and Ezra sign in with the same "Sample customers password". Null: none was set.
   */
  samplePasswordHash?: string | null;
}

async function ensurePerson(
  tx: Tx,
  person: { email: string; name: string; phone: string | null },
  at: Date,
  role: 'customer' | 'admin' = 'customer',
): Promise<string> {
  const found = await tx.user.findUnique({ where: { email: person.email }, select: { id: true } });
  if (found) {
    await tx.user.update({ where: { id: found.id }, data: { phone: person.phone, role } });
    return found.id;
  }
  const id = seedId(person.email);
  await tx.user.create({
    data: {
      id,
      name: person.name,
      email: person.email,
      emailVerified: true,
      isSample: true,
      phone: person.phone,
      role,
      createdAt: new Date(at.getTime() - 200 * DAY),
    },
  });
  return id;
}

async function setSamplePassword(tx: Tx, userId: string, passwordHash: string) {
  const account = await tx.account.findFirst({
    where: { userId, providerId: 'credential' },
    select: { id: true },
  });
  if (account) {
    await tx.account.update({ where: { id: account.id }, data: { password: passwordHash } });
  } else {
    await tx.account.create({
      data: {
        id: seedId(`credential-${userId}`),
        userId,
        providerId: 'credential',
        accountId: userId,
        password: passwordHash,
      },
    });
  }
}

interface OrderFacts {
  number: FixtureNumber;
  customer: { id: string; name: string };
  lines: { title: string; price: number; quantity: number }[];
  tipCents: number;
  deliveredAt: Date;
  courier: string;
}

async function deliveredOrder(tx: Tx, dishId: string, facts: OrderFacts) {
  const subtotal = facts.lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  const tax = Math.floor((subtotal * TAX_BPS * 2 + 10_000) / 20_000);
  const placedAt = new Date(facts.deliveredAt.getTime() - 30 * MINUTE);
  const pickedUpAt = new Date(facts.deliveredAt.getTime() - 12 * MINUTE);
  const order = await tx.order.create({
    data: {
      id: seedId(`order-${facts.number}`),
      number: facts.number,
      userId: facts.customer.id,
      status: 'DELIVERED',
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      contactName: facts.customer.name,
      contactPhone: '+16175550144',
      addressText: '30 Tremont Street, Boston, MA 02108',
      addressCity: 'Boston, MA 02108',
      addressLat: 42.3584,
      addressLng: -71.0598,
      distanceKm: 1.1,
      subtotalCents: subtotal,
      deliveryFeeCents: DELIVERY_FEE,
      taxCents: tax,
      taxRateBps: TAX_BPS,
      tipCents: facts.tipCents,
      totalCents: subtotal + tax + DELIVERY_FEE + facts.tipCents,
      arrivalFromMinutes: 25,
      arrivalToMinutes: 35,
      placedAt,
      pickedUpAt,
      deliveredAt: facts.deliveredAt,
      createdAt: new Date(placedAt.getTime() - MINUTE),
      items: {
        create: facts.lines.map((line) => ({
          menuItemId: dishId,
          title: line.title,
          unitPriceCents: line.price,
          quantity: line.quantity,
          flavors: [],
        })),
      },
    },
    select: { id: true, totalCents: true },
  });
  // Written already delivered: it never counts as his order in hand, so a courier who still holds
  // another seed's order (an e2e run cut short mid-delivery) doesn't block the reseed, and that
  // order is left for its own seed to put back.
  const delivery = await tx.delivery.create({
    data: {
      orderId: order.id,
      status: 'DELIVERED',
      partnerId: facts.courier,
      endedPartnerId: facts.courier,
      partnerFeeCents: DELIVERY_FEE + facts.tipCents,
      tipCents: facts.tipCents,
      assignedAt: new Date(placedAt.getTime() + 5 * MINUTE),
      pickedUpAt,
      deliveredAt: facts.deliveredAt,
      endedAt: facts.deliveredAt,
      handoverHow: 'code',
    },
    select: { id: true },
  });
  // The courier's entries at the delivered time, as the ledger trigger writes them when a delivery
  // ends (F9).
  await tx.$executeRaw`SELECT app_write_delivery_entries(${delivery.id}::uuid)`;
  return order;
}

/** The F11 rows on the fixture accounts, and their orders, so a rerun starts clean. */
async function clearUserFixtures(tx: Tx, userIds: readonly string[]) {
  const orderIds = USER_FIXTURE_ORDERS.map((number) => seedId(`order-${number}`));
  await clearEarningsForOrders(tx, orderIds);
  await clearBanLinksForOrders(tx, orderIds);
  await tx.$executeRaw`DELETE FROM reviews WHERE order_id = ANY (${orderIds}::uuid[])`;
  await tx.$executeRaw`DELETE FROM partner_ratings WHERE order_id = ANY (${orderIds}::uuid[])`;
  await tx.$executeRaw`DELETE FROM coupons WHERE source_order_id = ANY (${orderIds}::uuid[])`;
  await tx.$executeRaw`DELETE FROM deliveries WHERE order_id = ANY (${orderIds}::uuid[])`;
  await tx.$executeRaw`DELETE FROM orders WHERE id = ANY (${orderIds}::uuid[])`;
  await tx.$executeRaw`DELETE FROM user_account_events WHERE user_id = ANY (${[...userIds]}::uuid[])`;
  await tx.$executeRaw`DELETE FROM user_bans WHERE user_id = ANY (${[...userIds]}::uuid[])`;
  await tx.$executeRaw`DELETE FROM payment_fingerprints WHERE user_id = ANY (${[...userIds]}::uuid[])`;
  await tx.$executeRaw`
    UPDATE users SET banned = false, ban_reason = NULL, ban_expires = NULL
    WHERE id = ANY (${[...userIds]}::uuid[])`;
}

interface BanFacts {
  userId: string;
  by: { id: string; name: string; role: 'admin' | 'support' };
  at: Date;
  endsAt: Date | null;
  reason: string;
  note: string | null;
}

/** An active ban as the definer function writes it: record, history entry, library columns. */
async function activeBan(tx: Tx, facts: BanFacts) {
  const id = seedId(`ban-${facts.userId}-${facts.at.toISOString()}`);
  await tx.$executeRaw`
    INSERT INTO user_bans (id, user_id, state, banned_by, banned_by_name, banned_by_role, reason, staff_note, source,
      starts_at, ends_at, started_how, idempotency_key, created_at)
    VALUES (${id}::uuid, ${facts.userId}::uuid, 'ACTIVE', ${facts.by.id}::uuid, ${facts.by.name}, ${facts.by.role},
      ${facts.reason}, ${facts.note}, 'account', ${facts.at}::timestamp(3), ${facts.endsAt}::timestamp(3), 'now',
      ${seedId(`ban-key-${id}`)}::uuid, ${facts.at}::timestamp(3))`;
  await tx.$executeRaw`
    INSERT INTO user_account_events (user_id, ban_id, kind, actor_kind, actor_id, actor_name, actor_role, new_ends_at,
      new_text, note, data, at)
    VALUES (${facts.userId}::uuid, ${id}::uuid, 'banned', 'staff', ${facts.by.id}::uuid, ${facts.by.name},
      ${facts.by.role}, ${facts.endsAt}::timestamp(3), ${facts.reason}, ${facts.note},
      '{"source":"account","sessions":0}'::jsonb, ${facts.at}::timestamp(3))`;
  await tx.$executeRaw`
    UPDATE users SET banned = true, ban_reason = ${facts.reason}, ban_expires = NULL,
      account_version = account_version + 1
    WHERE id = ${facts.userId}::uuid`;
  await tx.$executeRaw`DELETE FROM sessions WHERE user_id = ${facts.userId}::uuid`;
  return id;
}

/** Writes the fixtures; returns the ids the script reports (and Theo's ban for its sleeper). */
export async function resetUserFixtures(tx: Tx, people: UserFixturePeople, at: Date) {
  const mila = await ensurePerson(tx, USER_FIXTURES.mila, at);
  const theo = await ensurePerson(tx, USER_FIXTURES.theo, at);
  const ezra = await ensurePerson(tx, USER_FIXTURES.ezra, at);
  const robin = await ensurePerson(tx, USER_FIXTURES.robin, at, 'admin');
  // Acceptance plays Mila, Theo and Ezra: the sample password, local and CI only (as the seed's).
  if (people.samplePasswordHash) {
    for (const userId of [mila, theo, ezra]) {
      await setSamplePassword(tx, userId, people.samplePasswordHash);
    }
  }
  // Two-factor as the fixtures say on every run: none for the customers and couriers (a key someone
  // set up in an earlier run is unknown to everyone), and Robin's seeded authenticator.
  const plain = [mila, theo, ezra, people.sam, people.nora.userId];
  await tx.twoFactor.deleteMany({ where: { userId: { in: [...plain, robin] } } });
  await tx.user.updateMany({ where: { id: { in: plain } }, data: { twoFactorEnabled: false } });
  await tx.twoFactor.create({
    data: {
      id: seedId(`two-factor-${robin}`),
      userId: robin,
      secret: people.robinTwoFactor.secret,
      backupCodes: people.robinTwoFactor.backupCodes,
      verified: true,
    },
  });
  await tx.user.update({ where: { id: robin }, data: { twoFactorEnabled: true } });
  await clearUserFixtures(tx, [mila, theo, ezra, people.sam, people.nora.userId]);

  const dishes = await tx.menuItem.findMany({
    where: { slug: { in: ['gimbap', 'kimchi'] } },
    select: { id: true, slug: true },
  });
  const gimbap = dishes.find((dish) => dish.slug === 'gimbap')?.id;
  const kimchi = dishes.find((dish) => dish.slug === 'kimchi')?.id;
  if (!gimbap || !kimchi) throw new Error('Run the seed first: Gimbap and Kimchi are missing.');

  // Mila: six delivered orders over the last month, S4004 by Grace.
  const milaPerson = { id: mila, name: USER_FIXTURES.mila.name };
  const orders: Record<string, { id: string }> = {};
  for (const [index, number] of (
    ['S4001', 'S4002', 'S4003', 'S4004', 'S4005', 'S4006'] as const
  ).entries()) {
    orders[number] = await deliveredOrder(tx, gimbap, {
      number,
      customer: milaPerson,
      lines: [{ title: 'Gimbap', price: 1299, quantity: 2 }],
      tipCents: 300,
      deliveredAt: new Date(at.getTime() - (30 - index * 5) * DAY),
      courier: number === 'S4004' ? people.grace : people.luis,
    });
  }
  await tx.$executeRaw`
    INSERT INTO coupons (id, code, description, type, value, usage_limit, per_user_limit, owner_user_id, is_store_credit,
      starts_at, ends_at, updated_at, source_order_id)
    VALUES (${seedId('credit-mila')}::uuid, ${newCreditCode()}, 'Store credit', 'FIXED', 800, 1, 1, ${mila}::uuid,
      true, ${new Date(at.getTime() - 20 * DAY)}::timestamp(3), ${new Date('2027-11-21T05:00:00Z')}::timestamp(3),
      now(), ${orders.S4003!.id}::uuid)`;
  await tx.favorite.createMany({
    data: [gimbap, kimchi].map((menuItemId) => ({ userId: mila, menuItemId })),
    skipDuplicates: true,
  });
  await tx.review.create({
    data: {
      userId: mila,
      menuItemId: gimbap,
      orderId: orders.S4005!.id,
      rating: 5,
      comment: 'Best gimbap in Boston',
      createdAt: new Date(at.getTime() - 9 * DAY),
    },
  });
  await tx.partnerRating.create({
    data: {
      userId: mila,
      partnerId: people.grace,
      orderId: orders.S4004!.id,
      rating: 4,
      tags: [],
      createdAt: new Date(at.getTime() - 14 * DAY),
    },
  });
  await tx.$executeRaw`SELECT app_recalc_dish_rating(${gimbap}::uuid)`;
  await tx.$executeRaw`SELECT app_recalc_partner_rating(${people.grace}::uuid)`;

  // Sam and Ezra share a phone and a card (A98).
  const shared = people.sharedFingerprintHash;
  await tx.user.update({ where: { id: people.sam }, data: { phone: '+16175550188' } });
  for (const userId of [people.sam, ezra]) {
    await tx.$executeRaw`
      INSERT INTO payment_fingerprints (user_id, fingerprint_hash, source, first_seen_at, last_seen_at)
      VALUES (${userId}::uuid, ${shared}, 'seed', ${new Date(at.getTime() - 30 * DAY)}::timestamp(3),
        ${new Date(at.getTime() - 9 * DAY)}::timestamp(3))`;
  }
  const admin = { ...people.admin, role: 'admin' as const };
  // Sam: Thu, Nov 12, 3:10 pm when T is Fri, Nov 20, 8:45 pm.
  await activeBan(tx, {
    userId: people.sam,
    by: admin,
    at: new Date(at.getTime() - (8 * DAY + 5 * HOUR + 35 * MINUTE)),
    endsAt: null,
    reason: 'Repeated misuse of refunds or promotions.',
    note: 'Five accounts, same card (test).',
  });

  // Nora: two cash deliveries the day before her ban, so she holds $36.40 for Foodz.
  const nora = { id: people.nora.userId, name: 'Nora Quinn' };
  await deliveredOrder(tx, kimchi, {
    number: 'S4101',
    customer: { id: ezra, name: USER_FIXTURES.ezra.name },
    lines: [{ title: 'Kimchi', price: 699, quantity: 2 }],
    tipCents: 0,
    deliveredAt: new Date(at.getTime() - (4 * DAY + 2 * HOUR)),
    courier: people.nora.partnerId,
  });
  await deliveredOrder(tx, gimbap, {
    number: 'S4102',
    customer: { id: theo, name: USER_FIXTURES.theo.name },
    lines: [{ title: 'Gimbap', price: 1299, quantity: 1 }],
    tipCents: 226,
    deliveredAt: new Date(at.getTime() - (4 * DAY + 1 * HOUR)),
    courier: people.nora.partnerId,
  });
  await tx.$executeRaw`SELECT app_rebuild_partner_ledger(${people.nora.partnerId}::uuid)`;
  await tx.$executeRaw`
    UPDATE delivery_partners SET is_online = false, online_since = NULL, online_session_id = NULL,
      last_location = NULL, offline_reason = 'banned', offline_at = ${at}::timestamp(3)
    WHERE id = ${people.nora.partnerId}::uuid`;
  await activeBan(tx, {
    userId: nora.id,
    by: admin,
    at: new Date(at.getTime() - (3 * DAY + 9 * HOUR + 25 * MINUTE)),
    endsAt: null,
    reason: 'Fraudulent cash collection.',
    note: null,
  });

  // Theo: banned by Morgan for 15 minutes from the run time.
  const theoBan = await activeBan(tx, {
    userId: theo,
    by: { ...people.morgan, role: 'support' },
    at,
    endsAt: new Date(at.getTime() + 15 * MINUTE),
    reason: 'Abusive messages to staff or couriers.',
    note: null,
  });
  return { mila, theo, ezra, robin, theoBan, theoEndsAt: new Date(at.getTime() + 15 * MINUTE) };
}
