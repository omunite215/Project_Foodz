import { v5 as uuidv5 } from 'uuid';
import type { Prisma } from '../../server/db/generated/client';
import { clearEarningsForOrders, clearEarningsForPartners, type Tx } from './earnings';
import { clearSupportRows } from './support-clear';
import { clearBanLinksForOrders } from './users-clear';

/*
 * F16's sample history (`npm run seed:analytics`, F19 D2): `days` store days ending today, dates
 * relative to `at`, from a fixed PRNG seed, so the Overview has figures in every section. Its own
 * sample customers (created once, made-up names) place 15-30 orders a day: card and cash, the
 * seeded WELCOME10, KBBQ5 and FREEDELIVERY codes on some, about 6% cancelled and 2% abandoned
 * at payment, a few refunded (refund payments marked SAMPLE, never Stripe) or given store
 * credit, and one lost dispute three days ago. Every delivered order has a delivery by one of its
 * own three couriers, whose ledger comes from F9's own entries (app_write_delivery_entries) with
 * the day's cash handed in and a payout each Monday, and whose online sessions cover their
 * deliveries. Nothing ends after `at`, so no order is left on the board and no courier online.
 * A rerun replaces only its own rows. Local and CI only; runs as the migrator.
 */

const NAMESPACE = '3b8e6f0a-2c4d-4e1f-9a7b-5d6c8e2f1a40';
const seedId = (name: string) => uuidv5(name, NAMESPACE);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PRNG_SEED = 20_270_111;
export const HISTORY_DAYS = 28;
export const MAX_HISTORY_DAYS = 366;

const FIRST = [
  'Avery',
  'Bianca',
  'Caleb',
  'Dalia',
  'Elif',
  'Felix',
  'Gwen',
  'Hugo',
  'Isla',
  'Jonah',
  'Kira',
  'Leo',
  'Maren',
  'Nico',
  'Olive',
  'Pavel',
  'Quinn',
  'Rosa',
  'Soren',
  'Tess',
  'Umar',
  'Vera',
  'Wes',
  'Yara',
] as const;
const LAST = [
  'Chen',
  'Rossi',
  'Wright',
  'Nasser',
  'Yilmaz',
  'Wagner',
  'Park',
  'Martin',
  'Murphy',
  'Levi',
  'Novak',
  'Santos',
  'Brandt',
  'Costa',
  'Hughes',
  'Ivanov',
  'Doyle',
  'Ortega',
  'Lund',
  'Baker',
  'Siddiqui',
  'Klein',
  'Adams',
  'Haddad',
] as const;

/** The history's own customers; the first 16 order from the first day, the rest join later. */
export const HISTORY_CUSTOMERS = FIRST.map((first, index) => {
  const last = LAST[index] ?? 'Sample';
  return {
    name: `${first} ${last}`,
    email: `history.${first.toLowerCase()}.${last.toLowerCase()}@foodz.example`,
    phone: `+1617555${String(2100 + index).padStart(4, '0')}`,
  };
});
const FROM_THE_START = 16;

export const HISTORY_COURIERS = [
  { key: 'ines', name: 'Ines Duarte', email: 'ines.courier@foodz.example', vehicle: 'BICYCLE' },
  { key: 'kofi', name: 'Kofi Asante', email: 'kofi.courier@foodz.example', vehicle: 'SCOOTER' },
  { key: 'rui', name: 'Rui Tanaka', email: 'rui.courier@foodz.example', vehicle: 'CAR' },
] as const;

const ADDRESSES = [
  { line1: '75 State Street', city: 'Boston, MA 02109', lat: 42.3588, lng: -71.0553, km: 1.2 },
  {
    line1: '1 Faneuil Hall Square',
    city: 'Boston, MA 02109',
    lat: 42.3601,
    lng: -71.0549,
    km: 1.3,
  },
  { line1: '200 Clarendon Street', city: 'Boston, MA 02116', lat: 42.3496, lng: -71.0746, km: 2.4 },
  { line1: '33 Harrison Avenue', city: 'Boston, MA 02111', lat: 42.3513, lng: -71.0618, km: 0.9 },
  { line1: '50 Milk Street', city: 'Boston, MA 02109', lat: 42.3567, lng: -71.0571, km: 1.1 },
  { line1: '100 Cambridge Street', city: 'Boston, MA 02114', lat: 42.3611, lng: -71.0622, km: 1.8 },
] as const;

const KITCHEN_REFUSALS = ['dish-unavailable', 'too-busy', 'closing'] as const;
const CARD_TIPS = [0, 200, 300, 400, 500, 700] as const;
const CASH_TIPS = [0, 0, 200, 300] as const;
const DELIVERY_FEE = 299;
const ARRIVAL = { from: 30, to: 45 };

/** Mulberry32: the same history from the same seed on every run. */
function prng(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface HistoryPeople {
  /** Records the cash hand-ins (support). */
  morgan: string;
  /** Records the payouts. */
  admin: string;
}

export interface HistoryCounts {
  orders: number;
  delivered: number;
  cancelled: number;
  abandoned: number;
  customers: number;
  couriers: number;
}

interface Dish {
  id: string;
  slug: string;
  title: string;
  priceCents: number;
  cuisine: string;
}

interface Day {
  day: string;
  start: Date;
  dow: number;
}

/** The store days of the history, oldest first, each with its midnight. */
function historyDays(tx: Tx, at: Date, days: number): Promise<Day[]> {
  return tx.$queryRaw<Day[]>`
    SELECT g::date::text AS day, app_store_day_start(g::date) AS start,
      extract(isodow FROM g)::int AS dow
    FROM generate_series(
      (app_store_date(${at}::timestamp(3)) - ${days - 1}::int)::timestamp,
      app_store_date(${at}::timestamp(3))::timestamp,
      interval '1 day') AS g
    ORDER BY g`;
}

async function ensureCustomers(tx: Tx, createdAt: Date): Promise<string[]> {
  const ids: string[] = [];
  for (const person of HISTORY_CUSTOMERS) {
    const row = await tx.user.upsert({
      where: { email: person.email },
      update: {},
      create: {
        id: seedId(`customer:${person.email}`),
        name: person.name,
        email: person.email,
        phone: person.phone,
        emailVerified: true,
        isSample: true,
        createdAt,
      },
      select: { id: true },
    });
    ids.push(row.id);
  }
  return ids;
}

async function ensureCouriers(tx: Tx, approvedAt: Date): Promise<string[]> {
  const ids: string[] = [];
  for (const courier of HISTORY_COURIERS) {
    const user = await tx.user.upsert({
      where: { email: courier.email },
      update: {},
      create: {
        id: seedId(`courier-user:${courier.key}`),
        name: courier.name,
        email: courier.email,
        phone: `+1617555${String(2200 + ids.length).padStart(4, '0')}`,
        role: 'partner',
        emailVerified: true,
        isSample: true,
        createdAt: approvedAt,
      },
      select: { id: true },
    });
    const partner = await tx.deliveryPartner.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        id: seedId(`courier:${courier.key}`),
        userId: user.id,
        status: 'APPROVED',
        vehicleType: courier.vehicle,
        submittedAt: approvedAt,
        approvedAt,
        decidedAt: approvedAt,
        welcomedAt: approvedAt,
        partnerTermsVersion: 1,
        partnerTermsAcceptedAt: approvedAt,
        adultConfirmedAt: approvedAt,
        version: 2,
      },
      select: { id: true },
    });
    ids.push(partner.id);
  }
  return ids;
}

/** Removes an earlier run: its orders with everything under them, its couriers' ledgers and sessions. */
async function clearHistory(tx: Tx, customerIds: string[], courierIds: string[]) {
  const old = await tx.order.findMany({
    where: { userId: { in: customerIds } },
    select: { id: true },
  });
  const orderIds = old.map((row) => row.id);
  await clearEarningsForPartners(tx, courierIds);
  await clearEarningsForOrders(tx, orderIds);
  await clearSupportRows(tx, { orderIds });
  await clearBanLinksForOrders(tx, orderIds);
  await tx.order.deleteMany({ where: { id: { in: orderIds } } });
  await tx.partnerOnlineSession.deleteMany({ where: { partnerId: { in: courierIds } } });
}

interface CourierDay {
  firstAssigned: number;
  lastDelivered: number;
  cash: number;
}

/** Writes the history for `days` store days ending on `at`'s day. */
export async function writeAnalyticsHistory(
  tx: Tx,
  people: HistoryPeople,
  options: { at: Date; days: number },
): Promise<HistoryCounts> {
  const { at } = options;
  const days = Math.min(Math.max(Math.trunc(options.days), 1), MAX_HISTORY_DAYS);
  const calendar = await historyDays(tx, at, days);
  const first = calendar[0];
  if (!first) throw new Error('The store clock gave no days.');
  const customerIds = await ensureCustomers(tx, new Date(first.start.getTime() - 30 * 24 * HOUR));
  const courierIds = await ensureCouriers(tx, new Date(first.start.getTime() - 14 * 24 * HOUR));
  await clearHistory(tx, customerIds, courierIds);

  const dishes = await tx.menuItem.findMany({
    where: { onMenu: true },
    orderBy: { slug: 'asc' },
    select: { id: true, slug: true, title: true, priceCents: true, cuisine: true },
  });
  if (dishes.length === 0) throw new Error('Seed the menu first.');
  const codes = await tx.coupon.findMany({
    where: { code: { in: ['WELCOME10', 'KBBQ5', 'FREEDELIVERY'] } },
    select: { id: true, code: true },
  });
  const codeId = (code: string) => codes.find((row) => row.code === code)?.id;

  const random = prng(PRNG_SEED);
  const pick = <T>(list: readonly T[]): T => {
    const item = list[Math.floor(random() * list.length)];
    if (item === undefined) throw new Error('empty list');
    return item;
  };
  const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));

  const orders: Prisma.OrderCreateManyInput[] = [];
  const items: Prisma.OrderItemCreateManyInput[] = [];
  const redemptions: Prisma.CouponRedemptionCreateManyInput[] = [];
  const deliveries: Prisma.DeliveryCreateManyInput[] = [];
  const refunds: Prisma.RefundPaymentCreateManyInput[] = [];
  const courierDays = new Map<string, CourierDay>();
  const ordered = new Set<string>();
  const counts: HistoryCounts = {
    orders: 0,
    delivered: 0,
    cancelled: 0,
    abandoned: 0,
    customers: customerIds.length,
    couriers: courierIds.length,
  };
  let number = 1000;
  // The last 7 days always hold a card refund and a store credit, whatever the dice say.
  let refundedLately = false;
  let creditedLately = false;

  for (const [index, day] of calendar.entries()) {
    const joined = customerIds.filter(
      (_, i) => i < FROM_THE_START || Math.round(((i - FROM_THE_START + 1) * days) / 9) <= index,
    );
    const busy = day.dow === 5 || day.dow === 6 ? 4 : 0;
    const howMany = Math.min(30, between(15, 30 - busy) + busy);
    const disputeDay = index === calendar.length - 4;
    const lastWeek = index >= calendar.length - 7;
    const yesterday = index === calendar.length - 2;
    let disputed = false;
    const times = Array.from({ length: howMany }, () =>
      random() < 0.4 ? between(11 * 60 + 30, 14 * 60) : between(17 * 60, 21 * 60 + 30),
    ).toSorted((a, b) => a - b);

    for (const minutes of times) {
      const placed = day.start.getTime() + minutes * MINUTE;
      const userId = pick(joined);
      const customer = HISTORY_CUSTOMERS[customerIds.indexOf(userId)] ?? HISTORY_CUSTOMERS[0];
      const address = pick(ADDRESSES);
      const lines = new Map<string, { dish: Dish; quantity: number }>();
      for (let line = between(1, 3); line > 0; line -= 1) {
        const dish = pick(dishes);
        lines.set(dish.id, { dish, quantity: random() < 0.85 ? 1 : 2 });
      }
      const subtotal = [...lines.values()].reduce(
        (sum, line) => sum + line.dish.priceCents * line.quantity,
        0,
      );
      const method = random() < 0.22 ? 'CASH' : 'CARD';
      const tip = method === 'CARD' ? pick(CARD_TIPS) : pick(CASH_TIPS);
      const tax = Math.round(subtotal * 0.07);
      const fate = random();
      const outcome =
        fate < 0.02 && method === 'CARD' ? 'abandoned' : fate < 0.08 ? 'cancelled' : 'delivered';

      const accepted = placed + between(1, 3) * MINUTE;
      const prep = between(12, 25);
      const ready = accepted + prep * MINUTE;
      const pickedUp = ready + between(2, 7) * MINUTE;
      const delivered = pickedUp + between(6, 20) * MINUTE;
      const cancelled = placed + between(3, 10) * MINUTE;
      const abandonedAt = placed + 30 * MINUTE;
      const ends =
        outcome === 'delivered' ? delivered : outcome === 'cancelled' ? cancelled : abandonedAt;
      if (ends > at.getTime()) continue;

      number += 1;
      const orderNumber = `H${number}`;
      const orderId = seedId(`order:${orderNumber}`);
      let discount = 0;
      let feeDiscount = 0;
      let couponId: string | undefined;
      if (outcome === 'delivered') {
        const welcome = codeId('WELCOME10');
        const kbbq = codeId('KBBQ5');
        const free = codeId('FREEDELIVERY');
        const korean = [...lines.values()].some((line) => line.dish.cuisine === 'KOREAN');
        if (welcome && !ordered.has(userId) && subtotal >= 1500 && random() < 0.7) {
          couponId = welcome;
          discount = Math.min(Math.round(subtotal * 0.1), 1000);
        } else if (kbbq && korean && subtotal >= 2500 && random() < 0.35) {
          couponId = kbbq;
          discount = 500;
        } else if (free && subtotal >= 3000 && random() < 0.3) {
          couponId = free;
          feeDiscount = DELIVERY_FEE;
        }
      }
      const total = subtotal - discount + DELIVERY_FEE - feeDiscount + tax + tip;

      let paymentStatus: 'PAID' | 'UNPAID' | 'REFUNDED' | 'PARTIALLY_REFUNDED' =
        method === 'CARD' ? 'PAID' : 'UNPAID';
      let refunded = 0;
      let credited = 0;
      let dispute: 'NONE' | 'LOST' = 'NONE';
      if (outcome === 'delivered') {
        paymentStatus = 'PAID';
        const unlucky = random();
        if (method === 'CARD' && disputeDay && !disputed) {
          dispute = 'LOST';
          disputed = true;
        } else if (method === 'CARD' && (unlucky < 0.04 || (yesterday && !refundedLately))) {
          refundedLately ||= lastWeek;
          const line = [...lines.values()][0];
          refunded = Math.min(line?.dish.priceCents ?? 500, total);
          paymentStatus = 'PARTIALLY_REFUNDED';
          refunds.push({
            orderId,
            kind: 'auto-retry',
            amountCents: refunded,
            idempotencyKey: `seed-history-refund:${orderNumber}`,
            status: 'SAMPLE',
            createdAt: new Date(Math.min(delivered + 2 * HOUR, at.getTime())),
            settledAt: new Date(Math.min(delivered + 26 * HOUR, at.getTime())),
          });
        } else if (method === 'CASH' && (unlucky < 0.06 || (yesterday && !creditedLately))) {
          creditedLately ||= lastWeek;
          credited = Math.min(500 + 100 * between(0, 5), total);
        }
      } else if (outcome === 'cancelled' && method === 'CARD') {
        paymentStatus = 'REFUNDED';
        refunded = total;
      }
      const kitchenRefused = outcome === 'cancelled' && random() < 0.5;

      orders.push({
        id: orderId,
        number: orderNumber,
        userId,
        status: outcome === 'delivered' ? 'DELIVERED' : 'CANCELLED',
        paymentMethod: method,
        paymentStatus,
        contactName: customer?.name ?? 'Sample customer',
        contactPhone: customer?.phone ?? '+16175552100',
        addressText: `${address.line1}, ${address.city}`,
        addressLine1: address.line1,
        addressCity: address.city,
        addressLat: address.lat,
        addressLng: address.lng,
        distanceKm: address.km,
        subtotalCents: subtotal,
        discountCents: discount,
        deliveryFeeCents: DELIVERY_FEE,
        deliveryDiscountCents: feeDiscount,
        taxCents: tax,
        tipCents: tip,
        totalCents: total,
        refundedCents: refunded,
        creditedCents: credited,
        couponId: couponId ?? null,
        disputeStatus: dispute,
        arrivalFromMinutes: ARRIVAL.from,
        arrivalToMinutes: ARRIVAL.to,
        placedAt: outcome === 'abandoned' ? null : new Date(placed),
        acceptedAt: outcome === 'delivered' ? new Date(accepted) : null,
        readyAt: outcome === 'delivered' ? new Date(ready) : null,
        prepMinutes: outcome === 'delivered' ? prep : null,
        pickedUpAt: outcome === 'delivered' ? new Date(pickedUp) : null,
        deliveredAt: outcome === 'delivered' ? new Date(delivered) : null,
        cancelledAt:
          outcome === 'cancelled'
            ? new Date(cancelled)
            : outcome === 'abandoned'
              ? new Date(abandonedAt)
              : null,
        cancelReason:
          outcome === 'abandoned'
            ? 'payment-expired'
            : outcome === 'cancelled'
              ? kitchenRefused
                ? 'kitchen-refused'
                : 'customer'
              : null,
        cancelCode: kitchenRefused ? pick(KITCHEN_REFUSALS) : null,
        createdAt: new Date(placed - MINUTE),
      });
      for (const { dish, quantity } of lines.values()) {
        items.push({
          orderId,
          menuItemId: dish.id,
          title: dish.title,
          unitPriceCents: dish.priceCents,
          quantity,
          flavors: [],
        });
      }
      counts.orders += 1;
      if (outcome !== 'delivered') {
        counts[outcome] += 1;
        continue;
      }

      counts.delivered += 1;
      ordered.add(userId);
      if (couponId) {
        redemptions.push({
          couponId,
          userId,
          orderId,
          status: 'REDEEMED',
          discountCents: discount || feeDiscount,
          createdAt: new Date(placed),
        });
      }
      const partnerId = pick(courierIds);
      const pay = 300 + Math.round(address.km * 120);
      deliveries.push({
        id: seedId(`delivery:${orderNumber}`),
        orderId,
        status: 'DELIVERED',
        partnerId,
        endedPartnerId: partnerId,
        partnerFeeCents: pay + tip,
        tipCents: tip,
        assignedAt: new Date(ready - 5 * MINUTE),
        pickedUpAt: new Date(pickedUp),
        deliveredAt: new Date(delivered),
        endedAt: new Date(delivered),
        handoverHow: 'code',
      });
      const key = `${partnerId}:${day.day}`;
      const shift = courierDays.get(key) ?? {
        firstAssigned: ready - 5 * MINUTE,
        lastDelivered: delivered,
        cash: 0,
      };
      shift.firstAssigned = Math.min(shift.firstAssigned, ready - 5 * MINUTE);
      shift.lastDelivered = Math.max(shift.lastDelivered, delivered);
      if (method === 'CASH') shift.cash += total;
      courierDays.set(key, shift);
    }
  }

  await tx.order.createMany({ data: orders });
  await tx.orderItem.createMany({ data: items });
  await tx.couponRedemption.createMany({ data: redemptions });
  await tx.refundPayment.createMany({ data: refunds });
  await tx.delivery.createMany({ data: deliveries });
  // The entries at the delivered time, as the ledger trigger writes them when a delivery ends.
  const deliveryIds = deliveries.flatMap((row) => (row.id ? [row.id] : []));
  await tx.$executeRaw`
    SELECT app_write_delivery_entries(d.id) FROM deliveries d
    WHERE d.id = ANY (${deliveryIds}::uuid[]) ORDER BY d.delivered_at`;

  // Each shift: online from just before the first pickup to just after the last drop-off, and the
  // day's cash handed in to Morgan afterwards.
  for (const [key, shift] of courierDays) {
    const partnerId = key.slice(0, key.indexOf(':'));
    const startedAt = new Date(shift.firstAssigned - 20 * MINUTE);
    const endedAt = new Date(shift.lastDelivered + 15 * MINUTE);
    if (endedAt.getTime() <= at.getTime()) {
      await tx.partnerOnlineSession.create({
        data: { partnerId, startedAt, endedAt, endReason: 'self', pool: 'REAL' },
      });
    }
    const handInAt = new Date(shift.lastDelivered + 40 * MINUTE);
    if (shift.cash > 0 && handInAt.getTime() <= at.getTime()) {
      const idempotency = `seed-history-handin:${key}`;
      await tx.$executeRaw`
        SELECT app_append_entry(${partnerId}::uuid, 'CASH_HANDED_IN', ${shift.cash}::int, NULL, NULL,
          NULL, NULL, NULL, NULL, 'REAL', ${idempotency}, ${handInAt}::timestamp(3), 'staff')`;
      await tx.$executeRaw`
        INSERT INTO partner_earning_staff (earning_id, recorded_by, recorded_name, recorded_role)
        SELECT id, ${people.morgan}::uuid, 'Morgan Diaz', 'support' FROM partner_earnings
        WHERE idempotency_key = ${idempotency}`;
    }
  }

  // Mondays at 10:05 am: what each courier earned since the last payout goes out by transfer.
  for (const day of calendar) {
    if (day.dow !== 1) continue;
    const paidAt = new Date(day.start.getTime() + (10 * HOUR + 5 * MINUTE));
    if (paidAt.getTime() > at.getTime()) continue;
    for (const partnerId of courierIds) {
      const rows = await tx.$queryRaw<{ owed: number }[]>`
        SELECT coalesce(sum(amount_cents), 0)::int AS owed FROM partner_earnings
        WHERE partner_id = ${partnerId}::uuid AND occurred_at < ${paidAt}::timestamp(3)`;
      const owed = rows[0]?.owed ?? 0;
      if (owed <= 0) continue;
      const idempotency = `seed-history-payout:${partnerId}:${day.day}`;
      await tx.$executeRaw`
        SELECT app_append_entry(${partnerId}::uuid, 'PAYOUT', ${-owed}::int, NULL, NULL, NULL,
          'bank-transfer', ${`Week before ${day.day}`}, ${day.day}::date, 'REAL', ${idempotency},
          ${paidAt}::timestamp(3), 'staff')`;
      await tx.$executeRaw`
        INSERT INTO partner_earning_staff (earning_id, recorded_by, recorded_name, recorded_role)
        SELECT id, ${people.admin}::uuid, 'Foodz Admin', 'admin' FROM partner_earnings
        WHERE idempotency_key = ${idempotency}`;
    }
  }
  for (const id of courierIds) await tx.$executeRaw`SELECT app_rebuild_partner_ledger(${id}::uuid)`;
  return counts;
}
