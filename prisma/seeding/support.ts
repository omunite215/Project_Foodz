import { clearBanLinksForOrders } from './users-clear';
import { v5 as uuidv5 } from 'uuid';
import { openRangesFrom } from '../../server/modules/menu/hours';
import { openingHoursSchema } from '../../server/modules/menu/schema';
import { newCreditCode } from '../../server/modules/support/credit-code';
import { clearEarningsForOrders, HANA, type Tx } from './earnings';
import { clearSupportRows } from './support-clear';

/*
 * F10's support fixtures (story "Support fixtures", Q10.1), placed relative to `at` (T): cases
 * 501–507 open in the states and clocks of the table, 510/511 and 520/521 decided, the window
 * fixtures S3008/S3009, the disputed S3010, Priya's credit expiry, Hana's expired credit and
 * Dana's practice credit. Hana owns most orders so Priya's and Maya's lists stay clean; Jordan
 * has three requests in 30 days and Diego two upheld reports. Local and CI only; runs as the
 * migrator, which owns the support tables and writes them directly.
 */

const NAMESPACE = '3f6b2a8e-1c4d-4e7a-9b25-7d0e8c1f4a63';
const seedId = (name: string) => uuidv5(name, NAMESPACE);
const MINUTE = 60_000;
const DAY = 86_400_000;
const TAX_BPS = 700;
const DELIVERY_FEE = 264;

export const JORDAN = { email: 'frequent.customer@foodz.example', name: 'Jordan Lee' };
export const HANA_EXPIRED_CREDIT = 'CREDIT-HANA-EXPD-5USD';
export const SUPPORT_ORDER_NUMBERS = [
  'S3001',
  'S3002',
  'S3004',
  'S3005',
  'S3006',
  'S3007',
  'S3008',
  'S3009',
  'S3010',
  'S3020',
  'S3021',
  'S3022',
  'S3030',
  'S3031',
] as const;
export const CASE_NUMBERS = [501, 502, 503, 504, 505, 506, 507, 510, 511, 520, 521];

export interface SupportPeople {
  luis: string;
  diego: string;
  grace: string;
  morgan: string;
  dana: string | null;
}

type Person = { id: string; name: string };
type FixtureOrder = { id: string; deliveryId: string; items: { id: string; title: string }[] };

const KIMCHI = { title: 'Kimchi', price: 699 };
const PAD_THAI = { title: 'Pad Thai', price: 2199 };
const CHA_GIO = { title: 'Chả Giò', price: 999 };
const GIMBAP = { title: 'Gimbap', price: 1299 };

async function ensureCustomer(
  tx: Tx,
  person: { email: string; name: string },
  at: Date,
): Promise<string> {
  const found = await tx.user.findUnique({ where: { email: person.email }, select: { id: true } });
  if (found) return found.id;
  const id = seedId(person.email);
  await tx.user.create({
    data: {
      id,
      name: person.name,
      email: person.email,
      emailVerified: true,
      isSample: true,
      createdAt: new Date(at.getTime() - 120 * DAY),
    },
  });
  return id;
}

/** Due times count open minutes only, as the app counts them (Q2.2). */
function dueAfter(ranges: readonly [number, number][], start: Date, minutes: number): Date {
  let left = minutes * MINUTE;
  for (const [open, close] of ranges) {
    if (close <= start.getTime()) continue;
    const begin = Math.max(open, start.getTime());
    if (close - begin >= left) return new Date(begin + left);
    left -= close - begin;
  }
  return new Date(start.getTime() + minutes * MINUTE);
}

interface OrderFacts {
  number: (typeof SUPPORT_ORDER_NUMBERS)[number];
  customer: Person;
  lines: { title: string; price: number; quantity: number }[];
  card?: boolean;
  tipCents?: number;
  deliveredAt: Date;
  lateMinutes?: number;
  courier: string;
  disputed?: boolean;
  /** How long he stood at the counter before picking up (A72.4); 6 minutes by default. */
  kitchenWaitMinutes?: number;
}

/** The kitchen's steps on the fixture orders' timelines (F5), by the seeded kitchen lead. */
const KITCHEN_LEAD = { name: 'Alex Kim', role: 'kitchen' } as const;

async function fixtureOrder(tx: Tx, dishId: string, facts: OrderFacts): Promise<FixtureOrder> {
  const subtotal = facts.lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  const tax = Math.floor((subtotal * TAX_BPS * 2 + 10_000) / 20_000);
  const tip = facts.tipCents ?? 0;
  const arrivalTo = 35;
  // On time unless `lateMinutes`: delivered that long after the latest time promised.
  const placedAt = new Date(
    facts.deliveredAt.getTime() - (arrivalTo + (facts.lateMinutes ?? -10)) * MINUTE,
  );
  const pickedUpAt = new Date(facts.deliveredAt.getTime() - 15 * MINUTE);
  const wait = facts.kitchenWaitMinutes ?? 6;
  const atKitchenAt = new Date(pickedUpAt.getTime() - wait * MINUTE);
  const acceptedAt = new Date(placedAt.getTime() + MINUTE);
  const preparingAt = new Date(placedAt.getTime() + 2 * MINUTE);
  // A long wait at the counter means the food was ready only just before he took it.
  const readyAt = new Date(
    wait > 10 ? pickedUpAt.getTime() - MINUTE : atKitchenAt.getTime() - 2 * MINUTE,
  );
  const order = await tx.order.create({
    data: {
      id: seedId(`order-${facts.number}`),
      number: facts.number,
      userId: facts.customer.id,
      status: 'DELIVERED',
      paymentMethod: facts.card ? 'CARD' : 'CASH',
      paymentStatus: 'PAID',
      contactName: facts.customer.name,
      contactPhone: '+16175550188',
      addressText: '12 Hanover Street, Boston, MA 02113',
      addressCity: 'Boston, MA 02113',
      addressLat: 42.3632,
      addressLng: -71.0559,
      distanceKm: 1.2,
      subtotalCents: subtotal,
      deliveryFeeCents: DELIVERY_FEE,
      taxCents: tax,
      taxRateBps: TAX_BPS,
      tipCents: tip,
      totalCents: subtotal + tax + DELIVERY_FEE + tip,
      disputeStatus: facts.disputed ? 'OPEN' : 'NONE',
      disputeOpenedAt: facts.disputed ? new Date(facts.deliveredAt.getTime() + 30 * MINUTE) : null,
      arrivalFromMinutes: 25,
      arrivalToMinutes: arrivalTo,
      placedAt,
      acceptedAt,
      preparingAt,
      readyAt,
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
    select: { id: true, items: { select: { id: true, title: true } } },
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
      partnerFeeCents: DELIVERY_FEE + tip,
      tipCents: tip,
      assignedAt: new Date(placedAt.getTime() + 5 * MINUTE),
      atRestaurantAt: atKitchenAt,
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
  // F5's timeline for the order (A72.1): placed, the kitchen's steps, and the courier's pickup and
  // hand-over with the code.
  const method = facts.card ? 'card' : 'cash';
  type Step = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'READY';
  const kitchen = (type: string, from: Step, to: Step, at: Date, version: number) => ({
    orderId: order.id,
    type,
    fromStatus: from,
    toStatus: to,
    actorId: null,
    data: { by: KITCHEN_LEAD, versionAfter: version },
    createdAt: at,
  });
  await tx.orderEvent.createMany({
    data: [
      {
        orderId: order.id,
        type: 'created',
        toStatus: 'PLACED',
        actorId: facts.customer.id,
        data: { actor: 'customer', method },
        createdAt: placedAt,
      },
      {
        orderId: order.id,
        type: 'placed',
        toStatus: 'PLACED',
        actorId: facts.customer.id,
        data: { actor: 'customer', method },
        createdAt: new Date(placedAt.getTime() + 1),
      },
      kitchen('accepted', 'PLACED', 'ACCEPTED', acceptedAt, 2),
      kitchen('preparing', 'ACCEPTED', 'PREPARING', preparingAt, 3),
      kitchen('ready', 'PREPARING', 'READY', readyAt, 4),
      {
        orderId: order.id,
        type: 'picked-up',
        fromStatus: 'READY',
        toStatus: 'PICKED_UP',
        actorId: null,
        data: { actor: 'courier', partnerId: facts.courier },
        createdAt: pickedUpAt,
      },
      {
        orderId: order.id,
        type: 'delivered',
        fromStatus: 'PICKED_UP',
        toStatus: 'DELIVERED',
        actorId: null,
        data: { actor: 'courier', partnerId: facts.courier },
        createdAt: facts.deliveredAt,
      },
    ],
  });
  return { ...order, deliveryId: delivery.id };
}

interface CaseFacts {
  number: number;
  kind: 'REFUND' | 'ABOUT_COURIER' | 'FROM_COURIER';
  status: 'SENT' | 'IN_REVIEW' | 'NEEDS_INFO' | 'APPROVED' | 'REJECTED' | 'UPHELD';
  order: FixtureOrder;
  customerId: string | null;
  partnerId: string | null;
  reasons: string[];
  askedCents: number | null;
  paidWith: 'cash' | 'sample';
  budget: [number, number];
  sentAt: Date;
  dueAt: Date | null;
  reviewedAt?: Date;
  decidedAt?: Date;
  moneyState?: 'credited';
}

async function caseEvent(
  tx: Tx,
  caseId: string,
  type: string,
  actor: string,
  staff: Person | null,
  at: Date,
  data: Record<string, unknown> = {},
) {
  await tx.$executeRaw`
    INSERT INTO case_events (case_id, type, actor_kind, actor_id, actor_name, data, created_at)
    VALUES (${caseId}::uuid, ${type}, ${actor}, ${staff?.id ?? null}::uuid, ${staff?.name ?? null},
      ${JSON.stringify(data)}::jsonb, ${at}::timestamp(3))`;
}

async function insertCase(tx: Tx, facts: CaseFacts): Promise<string> {
  const id = seedId(`case-${facts.number}`);
  const filedBy = facts.kind === 'FROM_COURIER' ? 'partner' : 'customer';
  const decided = facts.decidedAt ?? null;
  const paused = facts.status === 'NEEDS_INFO' ? 'needs-info' : null;
  await tx.$executeRaw`
    INSERT INTO support_cases (id, number, kind, status, order_id, customer_id, partner_id, filed_by, reasons,
      asked_cents, paid_with, due_minutes, amber_minutes, clock_started_at, due_at, paused_reason, reviewed_at,
      money_state, sent_at, decided_at, closed_at, idempotency_key, updated_at)
    VALUES (${id}::uuid, ${facts.number}, ${facts.kind}, ${facts.status}, ${facts.order.id}::uuid,
      ${facts.customerId}::uuid, ${facts.partnerId}::uuid, ${filedBy}, ${facts.reasons}::text[],
      ${facts.askedCents}::integer, ${facts.paidWith}, ${facts.budget[0]}, ${facts.budget[1]},
      ${facts.sentAt}::timestamp(3), ${facts.dueAt}::timestamp(3), ${paused}, ${facts.reviewedAt ?? null}::timestamp(3),
      ${facts.moneyState ?? null}, ${facts.sentAt}::timestamp(3), ${decided}::timestamp(3), ${decided}::timestamp(3),
      ${seedId(`case-key-${facts.number}`)}::uuid, ${decided ?? facts.sentAt}::timestamp(3))`;
  await tx.$executeRaw`INSERT INTO support_case_staff (case_id) VALUES (${id}::uuid)`;
  await caseEvent(tx, id, 'sent', filedBy, null, facts.sentAt);
  return id;
}

async function refundRequest(
  tx: Tx,
  caseId: string,
  order: FixtureOrder,
  kind: 'food' | 'late' | 'never-arrived',
  route: 'credit' | 'sample',
  at: Date,
  line: { dish?: string; problem: string; figureCents: number },
) {
  const lineKind = line.dish ? 'dish' : kind === 'late' ? 'delivery-fee' : 'whole-order';
  const itemId = line.dish
    ? (order.items.find((item) => item.title === line.dish)?.id ?? null)
    : null;
  await tx.$executeRaw`
    INSERT INTO refund_requests (case_id, order_id, request_kind, route, created_at)
    VALUES (${caseId}::uuid, ${order.id}::uuid, ${kind}, ${route}, ${at}::timestamp(3))`;
  await tx.$executeRaw`
    INSERT INTO refund_request_lines (case_id, line_no, kind, order_item_id, count, problem, figure_cents)
    VALUES (${caseId}::uuid, 1, ${lineKind}, ${itemId}::uuid, 1, ${line.problem}, ${line.figureCents})`;
}

async function decision(
  tx: Tx,
  caseId: string,
  staff: Person,
  at: Date,
  facts: {
    kind: 'refund' | 'courier-report';
    outcome: 'approved' | 'rejected' | 'upheld';
    totalCents?: number;
    route?: 'credit' | 'none';
    reasonCode?: string;
    reportAction?: 'warned';
  },
) {
  const id = seedId(`decision-${caseId}`);
  await tx.$executeRaw`
    INSERT INTO support_decisions (id, case_id, kind, outcome, total_cents, route, reason_code, report_action,
      decided_at, idempotency_key)
    VALUES (${id}::uuid, ${caseId}::uuid, ${facts.kind}, ${facts.outcome}, ${facts.totalCents ?? 0},
      ${facts.route ?? 'none'}, ${facts.reasonCode ?? null}, ${facts.reportAction ?? null}, ${at}::timestamp(3),
      ${seedId(`decision-key-${caseId}`)}::uuid)`;
  await tx.$executeRaw`
    INSERT INTO support_decision_staff (decision_id, staff_id, staff_name, staff_role)
    VALUES (${id}::uuid, ${staff.id}::uuid, ${staff.name}, 'support')`;
  await caseEvent(tx, caseId, 'taken', 'staff', staff, new Date(at.getTime() - 10 * MINUTE));
  await caseEvent(tx, caseId, 'decided', 'staff', staff, at, {
    outcome: facts.outcome,
    ...(facts.kind === 'refund'
      ? { cents: facts.totalCents ?? 0, route: facts.route ?? 'none' }
      : { action: facts.reportAction ?? 'none' }),
  });
}

async function courierReport(
  tx: Tx,
  caseId: string,
  facts: {
    reporter: string;
    partner: string;
    order: FixtureOrder;
    category: 'LATE' | 'RUDE' | 'UNSAFE_DRIVING' | 'EXTRA_MONEY';
    description: string;
    at: Date;
    reviewedAt?: Date;
  },
) {
  await tx.$executeRaw`
    INSERT INTO partner_reports (case_id, reporter_id, partner_id, order_id, category, description, reviewed_at,
      created_at)
    VALUES (${caseId}::uuid, ${facts.reporter}::uuid, ${facts.partner}::uuid, ${facts.order.id}::uuid,
      ${facts.category}::"ReportCategory", ${facts.description}, ${facts.reviewedAt ?? null}::timestamp(3),
      ${facts.at}::timestamp(3))`;
}

/** Deletes the F10 rows and the orders of earlier runs, ledger entries included. */
export async function clearSupportFixtures(tx: Tx, dana: string | null) {
  const orders = await tx.order.findMany({
    where: { number: { in: [...SUPPORT_ORDER_NUMBERS] } },
    select: { id: true },
  });
  const orderIds = orders.map((order) => order.id);
  await clearSupportRows(tx, { orderIds, caseNumbers: CASE_NUMBERS });
  await tx.$executeRaw`
    DELETE FROM coupons c WHERE c.code = ${HANA_EXPIRED_CREDIT}
      AND NOT EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = c.id)`;
  if (dana) {
    await tx.$executeRaw`
      DELETE FROM coupons c WHERE c.owner_user_id = ${dana}::uuid AND c.is_store_credit AND c.pool = 'DEMO'
        AND c.refund_case_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = c.id)`;
  }
  await clearEarningsForOrders(tx, orderIds);
  await clearBanLinksForOrders(tx, orderIds);
  await tx.order.deleteMany({ where: { id: { in: orderIds } } });
}

/** Puts the support fixtures back for T = `at`. Returns how many cases it wrote. */
export async function resetSupportFixtures(
  tx: Tx,
  people: SupportPeople,
  at: Date,
): Promise<number> {
  const hana = { id: await ensureCustomer(tx, HANA, at), name: HANA.name };
  const jordan = { id: await ensureCustomer(tx, JORDAN, at), name: JORDAN.name };
  const morgan = await tx.user.findUniqueOrThrow({
    where: { id: people.morgan },
    select: { id: true, name: true },
  });
  await clearSupportFixtures(tx, people.dana);

  const settings = await tx.siteSettings.findUnique({
    where: { id: 1 },
    select: { openingHours: true, timezone: true },
  });
  const hours = openingHoursSchema.safeParse(settings?.openingHours);
  const ranges = settings && hours.success ? openRangesFrom(hours.data, settings.timezone, at) : [];
  const dish = await tx.menuItem.findFirstOrThrow({
    orderBy: { slug: 'asc' },
    select: { id: true },
  });
  const ago = (minutes: number) => new Date(at.getTime() - minutes * MINUTE);
  const daysAgo = (days: number, minutes = 0) => ago(days * 24 * 60 + minutes);
  const order = (facts: Omit<OrderFacts, 'customer'> & { customer?: Person }) =>
    fixtureOrder(tx, dish.id, { customer: hana, ...facts });

  const s3001 = await order({
    number: 'S3001',
    courier: people.luis,
    deliveredAt: ago(30),
    lines: [
      { ...KIMCHI, quantity: 2 },
      { ...PAD_THAI, quantity: 1 },
    ],
  });
  const s3002 = await order({
    number: 'S3002',
    courier: people.luis,
    deliveredAt: ago(120),
    lateMinutes: 38,
    lines: [{ ...PAD_THAI, quantity: 1 }],
  });
  const s3004 = await order({
    number: 'S3004',
    courier: people.grace,
    deliveredAt: ago(150),
    lines: [{ ...CHA_GIO, quantity: 2 }],
  });
  const s3005 = await order({
    number: 'S3005',
    courier: people.grace,
    deliveredAt: ago(180),
    lines: [{ ...KIMCHI, quantity: 1 }],
  });
  const s3006 = await order({
    number: 'S3006',
    courier: people.diego,
    deliveredAt: ago(200),
    lines: [{ ...PAD_THAI, quantity: 1 }],
  });
  const s3007 = await order({
    number: 'S3007',
    courier: people.luis,
    deliveredAt: ago(240),
    // 507: Luis waited 25 minutes at the counter.
    kitchenWaitMinutes: 25,
    lines: [{ ...KIMCHI, quantity: 1 }],
  });
  await order({
    number: 'S3008',
    courier: people.luis,
    deliveredAt: ago(23 * 60 + 50),
    lines: [{ ...KIMCHI, quantity: 1 }],
  });
  await order({
    number: 'S3009',
    courier: people.luis,
    deliveredAt: ago(24 * 60 + 10),
    lines: [{ ...KIMCHI, quantity: 1 }],
  });
  await order({
    number: 'S3010',
    courier: people.luis,
    deliveredAt: ago(90),
    card: true,
    disputed: true,
    lines: [{ ...PAD_THAI, quantity: 1 }],
  });
  // F4 T8: a card fixture with no PaymentIntent, so a refund on it is sample money.
  const s3020 = await order({
    number: 'S3020',
    customer: jordan,
    courier: people.diego,
    deliveredAt: ago(180),
    card: true,
    tipCents: 350,
    lines: [{ ...KIMCHI, quantity: 5 }],
  });
  const s3021 = await order({
    number: 'S3021',
    customer: jordan,
    courier: people.diego,
    deliveredAt: daysAgo(18, 60),
    lines: [{ ...GIMBAP, quantity: 2 }],
  });
  const s3022 = await order({
    number: 'S3022',
    customer: jordan,
    courier: people.diego,
    deliveredAt: daysAgo(11, 60),
    lines: [{ ...PAD_THAI, quantity: 1 }],
  });
  const s3030 = await order({
    number: 'S3030',
    courier: people.diego,
    deliveredAt: daysAgo(17, 60),
    lines: [{ ...KIMCHI, quantity: 1 }],
  });
  const s3031 = await order({
    number: 'S3031',
    courier: people.diego,
    deliveredAt: daysAgo(8, 60),
    lines: [{ ...KIMCHI, quantity: 1 }],
  });

  // 501: one Kimchi missing; sent 25 minutes ago, due in 5 (amber).
  const c501 = await insertCase(tx, {
    number: 501,
    kind: 'REFUND',
    status: 'SENT',
    order: s3001,
    customerId: hana.id,
    partnerId: null,
    reasons: ['missing'],
    askedCents: 748,
    paidWith: 'cash',
    budget: [30, 10],
    sentAt: ago(25),
    dueAt: dueAfter(ranges, ago(25), 30),
  });
  await refundRequest(tx, c501, s3001, 'food', 'credit', ago(25), {
    dish: KIMCHI.title,
    problem: 'missing',
    figureCents: 748,
  });
  // 502: late; sent 42 minutes ago, overdue by 12.
  const c502 = await insertCase(tx, {
    number: 502,
    kind: 'REFUND',
    status: 'SENT',
    order: s3002,
    customerId: hana.id,
    partnerId: null,
    reasons: ['late'],
    askedCents: 264,
    paidWith: 'cash',
    budget: [30, 10],
    sentAt: ago(42),
    dueAt: dueAfter(ranges, ago(42), 30),
  });
  await refundRequest(tx, c502, s3002, 'late', 'credit', ago(42), {
    problem: 'late',
    figureCents: 264,
  });
  // 503: never arrived on Jordan's sample card order; Morgan took it.
  const c503 = await insertCase(tx, {
    number: 503,
    kind: 'REFUND',
    status: 'IN_REVIEW',
    order: s3020,
    customerId: jordan.id,
    partnerId: null,
    reasons: ['never-arrived'],
    askedCents: 4354,
    paidWith: 'sample',
    budget: [30, 10],
    sentAt: ago(12),
    dueAt: dueAfter(ranges, ago(12), 30),
    reviewedAt: ago(10),
  });
  await refundRequest(tx, c503, s3020, 'never-arrived', 'sample', ago(12), {
    problem: 'never-arrived',
    figureCents: 4354,
  });
  await tx.$executeRaw`
    UPDATE support_case_staff SET holder_id = ${morgan.id}::uuid, holder_name = ${morgan.name},
      held_since = ${ago(10)}::timestamp(3), holder_active_at = ${ago(2)}::timestamp(3)
    WHERE case_id = ${c503}::uuid`;
  await caseEvent(tx, c503, 'taken', 'staff', morgan, ago(10));
  // 504: one Chả Giò damaged; Morgan asked for a photo an hour ago.
  const c504 = await insertCase(tx, {
    number: 504,
    kind: 'REFUND',
    status: 'NEEDS_INFO',
    order: s3004,
    customerId: hana.id,
    partnerId: null,
    reasons: ['damaged'],
    askedCents: 1069,
    paidWith: 'cash',
    budget: [30, 10],
    sentAt: ago(80),
    dueAt: null,
    reviewedAt: ago(70),
  });
  await refundRequest(tx, c504, s3004, 'food', 'credit', ago(80), {
    dish: CHA_GIO.title,
    problem: 'damaged',
    figureCents: 1069,
  });
  const question = seedId('message-504');
  await tx.$executeRaw`
    INSERT INTO case_messages (id, case_id, author, body, is_question, asked_for_photo, created_at)
    VALUES (${question}::uuid, ${c504}::uuid, 'support', 'Could you send a photo of the label on the bag?', true, true,
      ${ago(60)}::timestamp(3))`;
  await tx.$executeRaw`
    INSERT INTO case_message_staff (message_id, staff_id, staff_name, staff_role)
    VALUES (${question}::uuid, ${morgan.id}::uuid, ${morgan.name}, 'support')`;
  await caseEvent(tx, c504, 'taken', 'staff', morgan, ago(70));
  await caseEvent(tx, c504, 'info-requested', 'staff', morgan, ago(60));
  // 505, 506: Hana's reports about Grace and Diego.
  const c505 = await insertCase(tx, {
    number: 505,
    kind: 'ABOUT_COURIER',
    status: 'SENT',
    order: s3005,
    customerId: hana.id,
    partnerId: people.grace,
    reasons: ['UNSAFE_DRIVING'],
    askedCents: null,
    paidWith: 'cash',
    budget: [120, 30],
    sentAt: ago(20),
    dueAt: dueAfter(ranges, ago(20), 120),
  });
  await courierReport(tx, c505, {
    reporter: hana.id,
    partner: people.grace,
    order: s3005,
    category: 'UNSAFE_DRIVING',
    description: 'She rode on the sidewalk on Hanover Street with my bag.',
    at: ago(20),
  });
  const c506 = await insertCase(tx, {
    number: 506,
    kind: 'ABOUT_COURIER',
    status: 'SENT',
    order: s3006,
    customerId: hana.id,
    partnerId: people.diego,
    reasons: ['EXTRA_MONEY'],
    askedCents: null,
    paidWith: 'cash',
    budget: [120, 30],
    sentAt: ago(5),
    dueAt: dueAfter(ranges, ago(5), 120),
  });
  await courierReport(tx, c506, {
    reporter: hana.id,
    partner: people.diego,
    order: s3006,
    category: 'EXTRA_MONEY',
    description: 'He asked for $5 more because of the stairs.',
    at: ago(5),
  });
  // 507: Luis waited too long for the food.
  const c507 = await insertCase(tx, {
    number: 507,
    kind: 'FROM_COURIER',
    status: 'SENT',
    order: s3007,
    customerId: null,
    partnerId: people.luis,
    reasons: ['food-not-ready'],
    askedCents: null,
    paidWith: 'cash',
    budget: [480, 120],
    sentAt: ago(20),
    dueAt: dueAfter(ranges, ago(20), 480),
  });
  await tx.$executeRaw`
    INSERT INTO partner_incidents (case_id, partner_id, delivery_id, order_id, kind, stage, note, details_at, created_at)
    VALUES (${c507}::uuid, ${people.luis}::uuid, ${s3007.deliveryId}::uuid, ${s3007.id}::uuid, 'food-not-ready',
      'history', 'Waited 25 minutes, the food wasn''t ready.', ${ago(20)}::timestamp(3), ${ago(20)}::timestamp(3))`;

  // 510: Jordan's missing Gimbap, approved as $13.90 credit (Nov 2 for T on Nov 20).
  const c510 = await insertCase(tx, {
    number: 510,
    kind: 'REFUND',
    status: 'APPROVED',
    order: s3021,
    customerId: jordan.id,
    partnerId: null,
    reasons: ['missing'],
    askedCents: 1390,
    paidWith: 'cash',
    budget: [30, 10],
    sentAt: daysAgo(18, 30),
    dueAt: null,
    reviewedAt: daysAgo(18, 20),
    decidedAt: daysAgo(18, 5),
    moneyState: 'credited',
  });
  await refundRequest(tx, c510, s3021, 'food', 'credit', daysAgo(18, 30), {
    dish: GIMBAP.title,
    problem: 'missing',
    figureCents: 1390,
  });
  await decision(tx, c510, morgan, daysAgo(18, 5), {
    kind: 'refund',
    outcome: 'approved',
    totalCents: 1390,
    route: 'credit',
  });
  await tx.$executeRaw`
    INSERT INTO coupons (id, code, description, type, value, usage_limit, per_user_limit, owner_user_id, is_store_credit,
      starts_at, ends_at, updated_at, refund_case_id, source_order_id)
    VALUES (${seedId('credit-510')}::uuid, ${newCreditCode()}, 'Store credit', 'FIXED', 1390, 1, 1, ${jordan.id}::uuid,
      true, ${daysAgo(18, 5)}::timestamp(3),
      app_store_day_start((app_store_date(${daysAgo(18, 5)}::timestamp(3)) + interval '12 months')::date + 1),
      now(), ${c510}::uuid, ${s3021.id}::uuid)`;
  await tx.order.update({ where: { id: s3021.id }, data: { creditedCents: 1390 } });
  // 511: Jordan's "never arrived", rejected (Nov 9).
  const c511 = await insertCase(tx, {
    number: 511,
    kind: 'REFUND',
    status: 'REJECTED',
    order: s3022,
    customerId: jordan.id,
    partnerId: null,
    reasons: ['never-arrived'],
    askedCents: 2617,
    paidWith: 'cash',
    budget: [30, 10],
    sentAt: daysAgo(11, 30),
    dueAt: null,
    reviewedAt: daysAgo(11, 20),
    decidedAt: daysAgo(11, 5),
  });
  await refundRequest(tx, c511, s3022, 'never-arrived', 'credit', daysAgo(11, 30), {
    problem: 'never-arrived',
    figureCents: 2617,
  });
  await decision(tx, c511, morgan, daysAgo(11, 5), {
    kind: 'refund',
    outcome: 'rejected',
    reasonCode: 'order-was-complete',
  });

  // 520, 521: Diego's two upheld reports with their warnings; upholding 506 makes three.
  const upheld = [
    {
      number: 520,
      order: s3030,
      category: 'LATE',
      days: 17,
      text: 'The order came very late and cold.',
      warning:
        "Head to the customer as soon as you've picked up, and call Foodz Kitchen if something holds you up.",
    },
    {
      number: 521,
      order: s3031,
      category: 'RUDE',
      days: 8,
      text: 'He was rude to me at the door.',
      warning:
        'Be polite at every hand-over, and call Foodz Kitchen if a customer makes you feel unsafe.',
    },
  ] as const;
  for (const report of upheld) {
    const sentAt = daysAgo(report.days, 30);
    const decidedAt = daysAgo(report.days, -60);
    // oxlint-disable-next-line no-await-in-loop -- one transaction runs one query at a time
    const id = await insertCase(tx, {
      number: report.number,
      kind: 'ABOUT_COURIER',
      status: 'UPHELD',
      order: report.order,
      customerId: hana.id,
      partnerId: people.diego,
      reasons: [report.category],
      askedCents: null,
      paidWith: 'cash',
      budget: [480, 120],
      sentAt,
      dueAt: null,
      reviewedAt: daysAgo(report.days, -40),
      decidedAt,
    });
    // oxlint-disable-next-line no-await-in-loop -- one transaction runs one query at a time
    await courierReport(tx, id, {
      reporter: hana.id,
      partner: people.diego,
      order: report.order,
      category: report.category,
      description: report.text,
      at: sentAt,
      reviewedAt: decidedAt,
    });
    // oxlint-disable-next-line no-await-in-loop -- one transaction runs one query at a time
    await decision(tx, id, morgan, decidedAt, {
      kind: 'courier-report',
      outcome: 'upheld',
      reportAction: 'warned',
    });
    // oxlint-disable-next-line no-await-in-loop -- one transaction runs one query at a time
    await tx.$executeRaw`
      INSERT INTO partner_warnings (case_id, partner_id, category, message, week_of, visible_at, notified_at, created_at)
      VALUES (${id}::uuid, ${people.diego}::uuid, ${report.category}::"ReportCategory", ${report.warning},
        app_store_date(${decidedAt}::timestamp(3))
          - (extract(isodow FROM app_store_date(${decidedAt}::timestamp(3)))::integer - 1),
        ${new Date(decidedAt.getTime() + DAY)}::timestamp(3), ${new Date(decidedAt.getTime() + DAY)}::timestamp(3),
        ${decidedAt}::timestamp(3))`;
  }

  // Credits: Priya's $8.00 ends 12 months after T; Hana's $5.00 ended at the start of T's day.
  await tx.$executeRaw`
    UPDATE coupons SET ends_at = app_store_day_start((app_store_date(${at}::timestamp(3)) + interval '12 months')::date + 1),
      updated_at = now()
    WHERE code = 'CREDIT-PRIYA-7Q2XK9'`;
  await tx.$executeRaw`
    INSERT INTO coupons (id, code, description, type, value, usage_limit, per_user_limit, owner_user_id, is_store_credit,
      starts_at, ends_at, updated_at)
    VALUES (${seedId('credit-hana-expired')}::uuid, ${HANA_EXPIRED_CREDIT}, 'Store credit', 'FIXED', 500, 1, 1,
      ${hana.id}::uuid, true, ${daysAgo(366)}::timestamp(3), app_store_day_start(app_store_date(${at}::timestamp(3))), now())`;
  if (people.dana) {
    await tx.$executeRaw`
      INSERT INTO coupons (id, code, description, type, value, usage_limit, per_user_limit, owner_user_id, is_store_credit,
        starts_at, ends_at, updated_at, pool)
      VALUES (${seedId('credit-dana-practice')}::uuid, ${newCreditCode()}, 'Practice credit', 'FIXED', 800, 1, 1,
        ${people.dana}::uuid, true, ${at}::timestamp(3),
        app_store_day_start((app_store_date(${at}::timestamp(3)) + interval '12 months')::date + 1), now(), 'DEMO')`;
  }
  await tx.$executeRaw`
    SELECT setval('support_case_number_seq', greatest((SELECT max(number) FROM support_cases), 521) + 1, false)`;
  return CASE_NUMBERS.length;
}
