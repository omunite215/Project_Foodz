import 'server-only';
import { z } from 'zod';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import { QUEUE_KIND_OF, type SupportQueueQuery } from './schema';

/*
 * F10's data access. Reads use explicit selects under the caller's row-level security; every
 * write calls one of the SECURITY DEFINER functions of migration 20261128120100, which answer a
 * jsonb outcome the service maps to words.
 */

export const outcomeSchema = z.looseObject({ outcome: z.string() });
export type Outcome = z.infer<typeof outcomeSchema> & Record<string, unknown>;

const resultRows = z.array(z.object({ result: z.unknown() }));
const outcomeOf = (rows: unknown): Outcome => {
  const [row] = resultRows.parse(rows);
  return outcomeSchema.parse(row?.result ?? { outcome: 'not-found' });
};
const json = (value: unknown) => JSON.stringify(value);

/** A text field of an outcome, or the fallback. */
export const outcomeText = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;

// ------------------------------------------------------------------ store

export function findStore(ctx: DbContext) {
  return db(ctx).siteSettings.findUnique({
    where: { id: 1 },
    select: { openingHours: true, timezone: true, contactPhone: true, taxRateBps: true },
  });
}

// ------------------------------------------------------------------ orders for help

const helpOrderSelect = {
  id: true,
  number: true,
  userId: true,
  status: true,
  paymentMethod: true,
  paymentStatus: true,
  subtotalCents: true,
  discountCents: true,
  deliveryFeeCents: true,
  deliveryDiscountCents: true,
  taxRateBps: true,
  tipCents: true,
  totalCents: true,
  refundedCents: true,
  creditedCents: true,
  cardBrand: true,
  cardLast4: true,
  stripePaymentIntentId: true,
  disputeStatus: true,
  placedAt: true,
  arrivalFromMinutes: true,
  arrivalToMinutes: true,
  pickedUpAt: true,
  deliveredAt: true,
  version: true,
  user: { select: { isDemo: true, name: true } },
  items: {
    select: {
      id: true,
      title: true,
      quantity: true,
      unitPriceCents: true,
      promoEligible: true,
      menuItem: { select: { images: true } },
    },
    orderBy: { id: 'asc' as const },
  },
} as const;

export function findOrderForHelp(ctx: DbContext, orderId: string) {
  return db(ctx).order.findUnique({ where: { id: orderId }, select: helpOrderSelect });
}
export type HelpOrderRow = NonNullable<Awaited<ReturnType<typeof findOrderForHelp>>>;

/** The courier who holds or held the order (read as the platform after the caller's check). */
export async function findCourierOf(ctx: DbContext, orderId: string) {
  const delivery = await db(ctx).delivery.findUnique({
    where: { orderId },
    select: {
      id: true,
      status: true,
      partnerId: true,
      endedPartnerId: true,
      endedAt: true,
      deliveredAt: true,
      pool: true,
    },
  });
  const partnerId = delivery?.partnerId ?? delivery?.endedPartnerId ?? null;
  if (!delivery || !partnerId) return delivery ? { delivery, courier: null } : null;
  const courier = await db(ctx).deliveryPartner.findUnique({
    where: { id: partnerId },
    select: { id: true, userId: true, user: { select: { name: true } } },
  });
  return { delivery, courier };
}

/** Refunds of ours that count against the order: pending, done or sample. */
export async function oursRefundedCents(ctx: DbContext, orderId: string): Promise<number> {
  const sum = await db(ctx).refundPayment.aggregate({
    where: { orderId, status: { not: 'FAILED' } },
    _sum: { amountCents: true },
  });
  return sum._sum.amountCents ?? 0;
}

export async function succeededRefundedCents(ctx: DbContext, orderId: string): Promise<number> {
  const sum = await db(ctx).refundPayment.aggregate({
    where: { orderId, status: 'SUCCEEDED' },
    _sum: { amountCents: true },
  });
  return sum._sum.amountCents ?? 0;
}

// ------------------------------------------------------------------ the customer's cases

const photoSelect = {
  id: true,
  uploadId: true,
  messageId: true,
  deletedAt: true,
  addedAt: true,
} as const;

export function findCustomerCases(ctx: DbContext, orderId: string) {
  return db(ctx).supportCase.findMany({
    where: { orderId, kind: { in: ['REFUND', 'ORDER_HELP'] } },
    orderBy: { sentAt: 'asc' },
    select: {
      id: true,
      kind: true,
      status: true,
      outcome: true,
      filedBy: true,
      askedCents: true,
      reviewedAt: true,
      moneyState: true,
      sentAt: true,
      decidedAt: true,
      closedAt: true,
      photoCount: true,
      version: true,
      refundRequest: { select: { requestKind: true, note: true, paidCourier: true, route: true } },
      requestLines: {
        orderBy: { lineNo: 'asc' },
        select: {
          id: true,
          kind: true,
          orderItemId: true,
          count: true,
          problem: true,
          figureCents: true,
        },
      },
      orderHelp: { select: { kind: true, reason: true, note: true } },
      messages: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          author: true,
          body: true,
          isQuestion: true,
          askedForPhoto: true,
          createdAt: true,
        },
      },
      photos: { orderBy: { addedAt: 'asc' }, select: photoSelect },
      decision: {
        select: {
          outcome: true,
          totalCents: true,
          route: true,
          reasonCode: true,
          message: true,
          decidedAt: true,
          lines: {
            select: {
              requestLineId: true,
              kind: true,
              orderItemId: true,
              figureCents: true,
              approvedCents: true,
            },
          },
        },
      },
      refundPayments: {
        orderBy: { attempt: 'desc' },
        select: { status: true, amountCents: true, settledAt: true, attempt: true },
      },
      credit: { select: { value: true, endsAt: true } },
    },
  });
}
export type CustomerCaseRow = Awaited<ReturnType<typeof findCustomerCases>>[number];

/** The customer's own report about the courier of an order (never its decision). */
export function findOwnReport(ctx: DbContext, orderId: string) {
  return db(ctx).partnerReport.findUnique({
    where: { orderId },
    select: {
      caseId: true,
      reporterId: true,
      category: true,
      description: true,
      reviewedAt: true,
      createdAt: true,
    },
  });
}

export function findOwnReportPhotos(ctx: DbContext, caseId: string) {
  return db(ctx).casePhoto.findMany({
    where: { caseId },
    orderBy: { addedAt: 'asc' },
    select: photoSelect,
  });
}

/** Help words for the Orders list rows: the newest refund case on each order. */
export function findListCases(ctx: DbContext, orderIds: readonly string[]) {
  return db(ctx).supportCase.findMany({
    where: { orderId: { in: [...orderIds] }, kind: 'REFUND' },
    orderBy: { sentAt: 'asc' },
    select: {
      orderId: true,
      status: true,
      moneyState: true,
      filedBy: true,
      decision: { select: { totalCents: true } },
    },
  });
}

/** The uploader's own files (uploads' policy: owner and platform only). */
export function findOwnUploads(ctx: DbContext, uploadIds: readonly string[]) {
  return db(ctx).upload.findMany({
    where: { id: { in: [...uploadIds] } },
    select: { id: true, key: true, status: true, bucket: true },
  });
}

export function findCaseOwner(ctx: DbContext, caseId: string) {
  return db(ctx).supportCase.findUnique({
    where: { id: caseId },
    select: {
      id: true,
      orderId: true,
      kind: true,
      status: true,
      customerId: true,
      pool: true,
      version: true,
    },
  });
}

// ------------------------------------------------------------------ store credit (M5–M7)

const CREDIT_SELECT = {
  id: true,
  code: true,
  value: true,
  isActive: true,
  usedCount: true,
  endsAt: true,
  createdAt: true,
  removedAt: true,
  removedReason: true,
  removedMessage: true,
  sourceOrder: { select: { number: true } },
  parentCoupon: { select: { value: true } },
  redemptions: {
    orderBy: { createdAt: 'desc' },
    select: {
      status: true,
      updatedAt: true,
      order: { select: { number: true, expiresAt: true } },
    },
  },
} as const;

export function findOwnCredits(ctx: DbContext, userId: string) {
  return db(ctx).coupon.findMany({
    where: { ownerUserId: userId, isStoreCredit: true },
    orderBy: { createdAt: 'desc' },
    select: CREDIT_SELECT,
  });
}
export type CreditRow = Awaited<ReturnType<typeof findOwnCredits>>[number];

// ------------------------------------------------------------------ customer writes

export async function fileRefundRequest(
  ctx: DbContext,
  args: {
    orderId: string;
    key: string;
    payload: unknown;
    uploadIds: readonly string[];
    windowSeconds: number;
  },
) {
  return outcomeOf(
    await db(ctx).$queryRaw`SELECT app_file_refund_request(${args.orderId}::uuid, ${args.key}::uuid,
      ${json(args.payload)}::jsonb, ${[...args.uploadIds]}::uuid[], ${args.windowSeconds}::integer) AS result`,
  );
}

export async function fileOrderHelp(
  ctx: DbContext,
  args: {
    orderId: string;
    key: string;
    kind: 'cancel' | 'late';
    reason: string | null;
    note: string | null;
    payload: unknown;
  },
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_file_order_help(${args.orderId}::uuid, ${args.key}::uuid, ${args.kind},
      ${args.reason}, ${args.note}, ${json(args.payload)}::jsonb) AS result`,
  );
}

export async function fileCourierReport(
  ctx: DbContext,
  args: {
    orderId: string;
    key: string;
    category: string;
    description: string;
    uploadIds: readonly string[];
    windowDays: number;
    payload: unknown;
  },
) {
  return outcomeOf(
    await db(ctx).$queryRaw`SELECT app_file_courier_report(${args.orderId}::uuid, ${args.key}::uuid,
      ${args.category}::"ReportCategory", ${args.description}, ${[...args.uploadIds]}::uuid[], ${args.windowDays}::integer,
      ${json(args.payload)}::jsonb) AS result`,
  );
}

export async function addCaseMessage(
  ctx: DbContext,
  args: {
    caseId: string;
    key: string;
    body: string | null;
    uploadIds: readonly string[];
    dueAt: Date;
  },
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_add_case_message(${args.caseId}::uuid, ${args.key}::uuid, ${args.body},
      ${[...args.uploadIds]}::uuid[], ${args.dueAt}::timestamp(3)) AS result`,
  );
}

export async function withdrawCase(ctx: DbContext, caseId: string, expectedVersion: number) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_withdraw_case(${caseId}::uuid, ${expectedVersion}::integer) AS result`,
  );
}

export async function fileIncident(
  ctx: DbContext,
  args: {
    deliveryId: string;
    key: string;
    kind: string;
    note: string | null;
    uploadIds: readonly string[];
    windowDays: number;
    payload: unknown;
  },
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_file_incident(${args.deliveryId}::uuid, ${args.key}::uuid, ${args.kind},
      ${args.note}, ${[...args.uploadIds]}::uuid[], ${args.windowDays}::integer, ${json(args.payload)}::jsonb) AS result`,
  );
}

// ------------------------------------------------------------------ staff writes

export async function takeCase(
  ctx: DbContext,
  caseId: string,
  version: number,
  takeOver: boolean,
  idle: number,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_take_case(${caseId}::uuid, ${version}::integer, ${takeOver}, ${idle}::integer) AS result`,
  );
}

export async function releaseCase(ctx: DbContext, caseId: string, version: number) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_release_case(${caseId}::uuid, ${version}::integer) AS result`,
  );
}

export async function assignCase(
  ctx: DbContext,
  caseId: string,
  version: number,
  assigneeId: string,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_assign_case(${caseId}::uuid, ${version}::integer, ${assigneeId}::uuid) AS result`,
  );
}

export async function markNeedsAdmin(ctx: DbContext, caseId: string, version: number) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_mark_needs_admin(${caseId}::uuid, ${version}::integer) AS result`,
  );
}

export async function askCustomer(
  ctx: DbContext,
  args: {
    caseId: string;
    version: number;
    question: string;
    askForPhoto: boolean;
    takeOver: boolean;
    idle: number;
  },
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_ask_customer(${args.caseId}::uuid, ${args.version}::integer, ${args.question},
      ${args.askForPhoto}, ${args.takeOver}, ${args.idle}::integer) AS result`,
  );
}

export async function replyCase(
  ctx: DbContext,
  args: { caseId: string; version: number; body: string; takeOver: boolean; idle: number },
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_reply_case(${args.caseId}::uuid, ${args.version}::integer, ${args.body},
      ${args.takeOver}, ${args.idle}::integer) AS result`,
  );
}

export async function addCaseNote(ctx: DbContext, caseId: string, body: string) {
  return outcomeOf(
    await db(ctx).$queryRaw`SELECT app_add_case_note(${caseId}::uuid, ${body}) AS result`,
  );
}

export async function decideRefund(
  ctx: DbContext,
  caseId: string,
  key: string,
  version: number,
  payload: unknown,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_decide_refund(${caseId}::uuid, ${key}::uuid, ${version}::integer,
      ${json(payload)}::jsonb) AS result`,
  );
}

export async function createStaffRefund(
  ctx: DbContext,
  orderId: string,
  key: string,
  request: unknown,
  decision: unknown,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_create_staff_refund(${orderId}::uuid, ${key}::uuid, ${json(request)}::jsonb,
      ${json(decision)}::jsonb) AS result`,
  );
}

export async function retryCaseRefund(
  ctx: DbContext,
  caseId: string,
  version: number,
  paid: number,
  external: number,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_retry_case_refund(${caseId}::uuid, ${version}::integer, ${paid}::integer,
      ${external}::integer) AS result`,
  );
}

export async function creditInstead(
  ctx: DbContext,
  caseId: string,
  version: number,
  code: string,
  endsAt: Date,
  paid: number,
  external: number,
) {
  return outcomeOf(
    await db(ctx).$queryRaw`SELECT app_credit_instead(${caseId}::uuid, ${version}::integer, ${code},
      ${endsAt}::timestamp(3), ${paid}::integer, ${external}::integer) AS result`,
  );
}

export async function retryAutoRefund(
  ctx: DbContext,
  orderId: string,
  version: number,
  amountCents: number,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_retry_auto_refund(${orderId}::uuid, ${version}::integer, ${amountCents}::integer) AS result`,
  );
}

export async function removeStoreCredit(
  ctx: DbContext,
  couponId: string,
  reason: string,
  message: string | null,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_remove_store_credit(${couponId}::uuid, ${reason}, ${message}) AS result`,
  );
}

export async function decideCourierReport(
  ctx: DbContext,
  caseId: string,
  key: string,
  version: number,
  payload: unknown,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_decide_courier_report(${caseId}::uuid, ${key}::uuid, ${version}::integer,
      ${json(payload)}::jsonb) AS result`,
  );
}

export async function closeIncident(
  ctx: DbContext,
  caseId: string,
  key: string,
  version: number,
  payload: unknown,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_close_incident(${caseId}::uuid, ${key}::uuid, ${version}::integer,
      ${json(payload)}::jsonb) AS result`,
  );
}

export async function answerOrderHelp(
  ctx: DbContext,
  caseId: string,
  version: number,
  payload: unknown,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_answer_order_help(${caseId}::uuid, ${version}::integer, ${json(payload)}::jsonb) AS result`,
  );
}

/** The store-credit end for a new credit: the end of the same store date `months` later. */
export async function creditEndsAt(ctx: DbContext, months: number): Promise<Date> {
  const rows = await db(ctx).$queryRaw<
    { ends: Date }[]
  >`SELECT app_credit_ends_at(${months}::integer) AS ends`;
  const ends = rows[0]?.ends;
  if (!ends) throw new Error('no credit end date');
  return ends;
}

/** A82.4: one staff member's money actions in the last hour, serialized on an advisory lock. */
export async function countMoneyActions(
  ctx: DbContext,
  userId: string,
  since: Date,
): Promise<number> {
  await db(ctx).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-money:${userId}`}))`;
  return db(ctx).auditLog.count({
    where: {
      actorId: userId,
      createdAt: { gte: since },
      action: {
        in: [
          'support.refund-approved',
          'support.refund-retried',
          'support.refund-switched-to-credit',
          'support.credit-removed',
        ],
      },
    },
  });
}

// ------------------------------------------------------------------ the platform

export async function settleRefundPayment(
  ctx: DbContext,
  args: { id: string; stripeRefundId: string | null; status: string; failureCode: string | null },
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_settle_refund_payment(${args.id}::uuid, ${args.stripeRefundId}, ${args.status},
      ${args.failureCode}) AS result`,
  );
}

export async function supportRemind(ctx: DbContext, caseId: string, askedAt: Date) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_support_remind(${caseId}::uuid, ${askedAt}::timestamp(3)) AS result`,
  );
}

export async function closeNoReply(ctx: DbContext, caseId: string, askedAt: Date) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_support_close_no_reply(${caseId}::uuid, ${askedAt}::timestamp(3)) AS result`,
  );
}

export async function issueCreditLeftover(ctx: DbContext, orderId: string, code: string) {
  return outcomeOf(
    await db(ctx).$queryRaw`SELECT app_issue_credit_leftover(${orderId}::uuid, ${code}) AS result`,
  );
}

export async function releaseWarning(ctx: DbContext, warningId: string) {
  return outcomeOf(
    await db(ctx).$queryRaw`SELECT app_release_warning(${warningId}::uuid) AS result`,
  );
}

export function photoRetention(ctx: DbContext, days: number) {
  return db(ctx).$queryRaw<{ upload_id: string; key: string; bucket: string }[]>`
    SELECT upload_id::text, key, bucket FROM app_support_photo_retention(${days}::integer)`;
}

export function eraseOwnSupportData(ctx: DbContext) {
  return db(ctx).$queryRaw<{ upload_id: string; key: string; bucket: string }[]>`
    SELECT upload_id::text, key, bucket FROM app_erase_own_support_data()`;
}

export async function demoBotAnswer(
  ctx: DbContext,
  caseId: string,
  code: string,
  endsAt: Date,
  payload: unknown,
) {
  return outcomeOf(
    await db(ctx)
      .$queryRaw`SELECT app_demo_bot_answer(${caseId}::uuid, ${code}, ${endsAt}::timestamp(3),
      ${json(payload)}::jsonb) AS result`,
  );
}

export async function resetDemo(ctx: DbContext) {
  return outcomeOf(await db(ctx).$queryRaw`SELECT app_reset_demo_f10() AS result`);
}

export async function setDue(ctx: DbContext, caseId: string, dueAt: Date, startedAt: Date) {
  await db(ctx)
    .$executeRaw`SELECT app_support_set_due(${caseId}::uuid, ${dueAt}::timestamp(3), ${startedAt}::timestamp(3))`;
}

export function customerFlagStats(ctx: DbContext, userIds: readonly string[]) {
  return db(ctx).$queryRaw<
    {
      user_id: string;
      requests_30d: number;
      never_arrived_90d: number;
      paid_90d_cents: bigint;
      back_90d_cents: bigint;
    }[]
  >`SELECT user_id::text, requests_30d, never_arrived_90d, paid_90d_cents, back_90d_cents
    FROM app_customer_support_flags(${[...userIds]}::uuid[])`;
}

/** F11: customers on the queue whose account is banned (the row's tag). */
export async function bannedCustomers(ctx: DbContext, userIds: readonly string[]) {
  const rows = await db(ctx).user.findMany({
    where: { id: { in: [...userIds] }, banned: true },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

export function courierFlagStats(ctx: DbContext, partnerIds: readonly string[]) {
  return db(ctx).$queryRaw<{ partner_id: string; upheld_30d: number }[]>`
    SELECT partner_id::text, upheld_30d FROM app_courier_flags(${[...partnerIds]}::uuid[])`;
}

/** Cases whose clock the database restarted in wall time (a won dispute), to redo in open time. */
export function findRestartedClocks(ctx: DbContext, orderId: string) {
  return db(ctx).supportCase.findMany({
    where: { orderId, status: { in: ['SENT', 'IN_REVIEW'] }, dueAt: { not: null } },
    select: { id: true, clockStartedAt: true, dueMinutes: true, pool: true },
  });
}

/** Cases changed on an order since an instant, for the realtime ping after a trigger moved them. */
export function findChangedCases(ctx: DbContext, orderId: string, since: Date) {
  return db(ctx).supportCase.findMany({
    where: { orderId, updatedAt: { gte: since } },
    select: { id: true, kind: true, urgent: true, pool: true, partnerId: true },
  });
}

// ------------------------------------------------------------------ decisions (staff reads)

export function findCaseForDecision(ctx: DbContext, caseId: string) {
  return db(ctx).supportCase.findUnique({
    where: { id: caseId },
    select: {
      id: true,
      kind: true,
      status: true,
      version: true,
      pool: true,
      orderId: true,
      customerId: true,
      partnerId: true,
      askedCents: true,
      sentAt: true,
      customer: { select: { name: true } },
      staff: { select: { holderId: true, holderName: true, needsAdmin: true } },
      refundRequest: { select: { requestKind: true, paidCourier: true, route: true } },
      requestLines: {
        orderBy: { lineNo: 'asc' },
        select: {
          id: true,
          kind: true,
          orderItemId: true,
          count: true,
          problem: true,
          figureCents: true,
        },
      },
      report: {
        select: { category: true, partnerId: true, partner: { select: { userId: true } } },
      },
      incident: { select: { kind: true, partnerId: true, deliveryId: true } },
      orderHelp: { select: { kind: true } },
      order: { select: helpOrderSelect },
    },
  });
}
export type DecisionCaseRow = NonNullable<Awaited<ReturnType<typeof findCaseForDecision>>>;

export function findLatestCaseRefund(ctx: DbContext, caseId: string) {
  return db(ctx).refundPayment.findFirst({
    where: { caseId },
    orderBy: { attempt: 'desc' },
    select: { id: true, status: true, amountCents: true, attempt: true },
  });
}

// ------------------------------------------------------------------ refunds at Stripe (M3, M4)

const refundPaymentSelect = {
  id: true,
  kind: true,
  status: true,
  caseId: true,
  orderId: true,
  amountCents: true,
  idempotencyKey: true,
  stripeRefundId: true,
  attempt: true,
  pool: true,
  createdAt: true,
  order: {
    select: { number: true, userId: true, stripePaymentIntentId: true, autoRefundReason: true },
  },
} as const;

export function findRefundPayment(ctx: DbContext, id: string) {
  return db(ctx).refundPayment.findUnique({ where: { id }, select: refundPaymentSelect });
}

export function findRefundPaymentByStripeId(ctx: DbContext, stripeRefundId: string) {
  return db(ctx).refundPayment.findUnique({
    where: { stripeRefundId },
    select: refundPaymentSelect,
  });
}

export function findPendingRefundPayments(ctx: DbContext, before: Date, take: number) {
  return db(ctx).refundPayment.findMany({
    where: { status: 'PENDING', createdAt: { lt: before } },
    orderBy: { createdAt: 'asc' },
    take,
    select: { id: true, orderId: true },
  });
}

export function findCaseNotice(ctx: DbContext, caseId: string) {
  return db(ctx).supportCase.findUnique({
    where: { id: caseId },
    select: {
      id: true,
      number: true,
      kind: true,
      pool: true,
      urgent: true,
      customerId: true,
      partnerId: true,
      orderId: true,
      order: { select: { number: true } },
      staff: { select: { holderName: true } },
    },
  });
}

// ------------------------------------------------------------------ the queue and the case page (staff)

export interface DirectoryRow {
  id: string;
  number: bigint;
  kind: string;
  status: string;
  order_id: string;
  order_number: string;
  customer_id: string | null;
  courier_id: string | null;
  reasons: string[];
  paid_with: string;
  photo_count: number;
  urgent: boolean;
  amber_minutes: number;
  due_at: Date | null;
  money_state: string | null;
  sent_at: Date;
  closed_at: Date | null;
  masked: boolean;
  asked_cents: number | null;
  customer_name: string | null;
  courier_name: string | null;
  holder_id: string | null;
  holder_name: string | null;
  held_since: Date | null;
  holder_active_at: Date | null;
  needs_admin: boolean | null;
  customer_replied_at: Date | null;
  refund_cents: number | null;
  asked_at: Date | null;
  version: number;
  pool: string;
}

export function queueRows(
  ctx: DbContext,
  viewerId: string,
  query: SupportQueueQuery,
  tab: string | null,
  limit: number,
  offset: number,
) {
  const kind = query.kind ? QUEUE_KIND_OF[query.kind] : null;
  const q = query.q === '' ? null : query.q;
  const qNumber = q && /^\d{1,12}$/.test(q) ? q : null;
  return db(ctx).$queryRaw<DirectoryRow[]>`
    SELECT d.id, d.number, d.kind, d.status, d.order_id, d.order_number, d.customer_id, d.courier_id, d.reasons,
      d.paid_with, d.photo_count, d.urgent, d.amber_minutes, d.due_at, d.money_state, d.sent_at, d.closed_at, d.masked,
      d.asked_cents, d.customer_name, d.courier_name, d.holder_id, d.holder_name, d.held_since, d.holder_active_at,
      d.needs_admin, d.customer_replied_at, d.refund_cents, d.version, d.pool,
      (SELECT max(m.created_at) FROM case_messages m WHERE m.case_id = d.id AND m.is_question) AS asked_at
    FROM support_case_directory d
    WHERE (${tab}::text IS NULL
        OR (${tab} = 'open' AND (d.status IN ('SENT', 'IN_REVIEW') OR d.money_state = 'failed'))
        OR (${tab} = 'mine' AND d.holder_id = ${viewerId}::uuid AND (d.status IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD') OR d.money_state = 'failed'))
        OR (${tab} = 'waiting' AND d.status = 'NEEDS_INFO')
        OR (${tab} = 'hold' AND d.status = 'ON_HOLD')
        OR (${tab} = 'admin' AND coalesce(d.needs_admin, false) AND d.status IN ('SENT', 'IN_REVIEW'))
        OR (${tab} = 'closed' AND d.status NOT IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD') AND d.money_state IS DISTINCT FROM 'failed'))
      AND (${kind}::text IS NULL OR d.kind = ${kind})
      AND (${query.who} = 'anyone' OR (${query.who} = 'me' AND d.holder_id = ${viewerId}::uuid) OR (${query.who} = 'unassigned' AND d.holder_id IS NULL))
      AND (${query.reason ?? null}::text IS NULL OR ${query.reason ?? null} = ANY (d.reasons))
      AND (${query.paid ?? null}::text IS NULL OR d.paid_with = ${query.paid ?? null})
      AND (${query.from ?? null}::date IS NULL OR app_store_date(d.sent_at) >= ${query.from ?? null}::date)
      AND (${query.to ?? null}::date IS NULL OR app_store_date(d.sent_at) <= ${query.to ?? null}::date)
      AND (NOT ${query.flaggedCourier} OR (d.courier_id IS NOT NULL AND (SELECT upheld_30d FROM app_courier_flags(ARRAY[d.courier_id])) >= 3))
      AND (NOT ${query.flaggedCustomer} OR (d.customer_id IS NOT NULL AND (SELECT requests_30d FROM app_customer_support_flags(ARRAY[d.customer_id])) >= 3))
      AND (${q}::text IS NULL OR d.number::text = ${qNumber} OR d.order_number = ${q}
        OR (NOT d.masked AND (d.customer_name ILIKE '%' || ${q} || '%' OR d.courier_name ILIKE '%' || ${q} || '%'
          OR d.customer_email ILIKE '%' || ${q} || '%' OR d.courier_email ILIKE '%' || ${q} || '%')))
    ORDER BY
      CASE WHEN ${tab} = 'closed' THEN NULL ELSE (d.money_state = 'failed') END DESC NULLS LAST,
      CASE WHEN ${tab} = 'closed' THEN NULL ELSE d.urgent END DESC NULLS LAST,
      CASE WHEN ${tab} = 'closed' THEN NULL ELSE d.due_at END ASC NULLS LAST,
      CASE WHEN ${tab} = 'closed' THEN d.closed_at END DESC NULLS LAST,
      d.sent_at ASC, d.id ASC
    LIMIT ${limit} OFFSET ${offset}`;
}

export function countsOf(ctx: DbContext, viewerId: string) {
  return db(ctx).$queryRaw<
    {
      open: bigint;
      mine: bigint;
      waiting: bigint;
      hold: bigint;
      admin: bigint;
      closed: bigint;
      refund: bigint;
      help: bigint;
      about: bigint;
      from_c: bigint;
    }[]
  >`
    SELECT
      count(*) FILTER (WHERE status IN ('SENT', 'IN_REVIEW') OR money_state = 'failed') AS open,
      count(*) FILTER (WHERE holder_id = ${viewerId}::uuid AND (status IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD') OR money_state = 'failed')) AS mine,
      count(*) FILTER (WHERE status = 'NEEDS_INFO') AS waiting,
      count(*) FILTER (WHERE status = 'ON_HOLD') AS hold,
      count(*) FILTER (WHERE coalesce(needs_admin, false) AND status IN ('SENT', 'IN_REVIEW')) AS admin,
      count(*) FILTER (WHERE status NOT IN ('SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD') AND money_state IS DISTINCT FROM 'failed') AS closed,
      count(*) FILTER (WHERE kind = 'REFUND' AND status IN ('SENT', 'IN_REVIEW')) AS refund,
      count(*) FILTER (WHERE kind = 'ORDER_HELP' AND status IN ('SENT', 'IN_REVIEW')) AS help,
      count(*) FILTER (WHERE kind = 'ABOUT_COURIER' AND status IN ('SENT', 'IN_REVIEW')) AS about,
      count(*) FILTER (WHERE kind = 'FROM_COURIER' AND status IN ('SENT', 'IN_REVIEW')) AS from_c
    FROM support_case_directory`;
}

export function findDirectoryRow(ctx: DbContext, caseId: string) {
  return db(ctx).$queryRaw<DirectoryRow[]>`
    SELECT d.*, (SELECT max(m.created_at) FROM case_messages m WHERE m.case_id = d.id AND m.is_question) AS asked_at
    FROM support_case_directory d WHERE d.id = ${caseId}::uuid`;
}

export function findCaseDetail(ctx: DbContext, caseId: string) {
  return db(ctx).supportCase.findUnique({
    where: { id: caseId },
    select: {
      outcome: true,
      decidedAt: true,
      refundRequest: { select: { requestKind: true, note: true, paidCourier: true, route: true } },
      requestLines: {
        orderBy: { lineNo: 'asc' },
        select: {
          id: true,
          kind: true,
          orderItemId: true,
          count: true,
          problem: true,
          gotInstead: true,
          figureCents: true,
        },
      },
      report: { select: { category: true, description: true } },
      incident: {
        select: {
          kind: true,
          stage: true,
          note: true,
          deliveryId: true,
          createdAt: true,
          delivery: { select: { atRestaurantAt: true, pickedUpAt: true } },
        },
      },
      orderHelp: { select: { kind: true, reason: true, note: true } },
      messages: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          author: true,
          body: true,
          isQuestion: true,
          createdAt: true,
          staff: { select: { staffName: true } },
        },
      },
      notes: {
        orderBy: { createdAt: 'desc' },
        select: { id: true, staffName: true, staffRole: true, body: true, createdAt: true },
      },
      events: {
        // Two steps one write records share an instant; the insert order decides (F15 I10).
        orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
        select: { type: true, actorName: true, actorKind: true, data: true, createdAt: true },
      },
      decision: {
        select: {
          outcome: true,
          totalCents: true,
          route: true,
          reasonCode: true,
          message: true,
          decidedAt: true,
          staff: { select: { staffName: true, staffRole: true } },
        },
      },
      refundPayments: {
        orderBy: { attempt: 'desc' },
        select: { status: true, amountCents: true, attempt: true, failureCode: true },
      },
      order: {
        select: {
          number: true,
          status: true,
          paymentMethod: true,
          paymentStatus: true,
          totalCents: true,
          refundedCents: true,
          creditedCents: true,
          cardBrand: true,
          cardLast4: true,
          deliveredAt: true,
          placedAt: true,
          arrivalFromMinutes: true,
          arrivalToMinutes: true,
          delivery: { select: { handoverHow: true } },
          disputeStatus: true,
          stripePaymentIntentId: true,
          items: { select: { id: true, title: true, quantity: true } },
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              phone: true,
              createdAt: true,
              banned: true,
              isDemo: true,
            },
          },
        },
      },
    },
  });
}

/** Photo keys for real support staff, through the view (the uploads policy is owner-only). */
export function findCasePhotoKeys(ctx: DbContext, caseId: string) {
  return db(ctx).$queryRaw<
    {
      id: string;
      key: string | null;
      upload_status: string | null;
      owner_kind: string;
      added_at: Date;
      deleted_at: Date | null;
    }[]
  >`SELECT id, key, upload_status::text, owner_kind, added_at, deleted_at
    FROM support_photo_directory WHERE case_id = ${caseId}::uuid ORDER BY added_at`;
}

export function findOtherCases(ctx: DbContext, orderId: string, caseId: string) {
  return db(ctx).supportCase.findMany({
    where: { orderId, id: { not: caseId } },
    select: { id: true, number: true, kind: true, status: true },
  });
}

/** The case page's customer panel (U11): her last 90 days of orders and requests. */
export async function findCustomerHistory(
  ctx: DbContext,
  customerId: string,
  caseId: string,
  since90: Date,
) {
  const where = { userId: customerId, status: 'DELIVERED', deliveredAt: { gte: since90 } } as const;
  const count = await db(ctx).order.count({ where });
  const orders = await db(ctx).order.aggregate({
    where,
    _sum: { totalCents: true, refundedCents: true, creditedCents: true },
  });
  const cases = await db(ctx).supportCase.findMany({
    where: {
      customerId,
      filedBy: 'customer',
      kind: { in: ['REFUND', 'ORDER_HELP'] },
      sentAt: { gte: since90 },
      id: { not: caseId },
    },
    orderBy: { sentAt: 'desc' },
    take: 50,
    select: {
      id: true,
      number: true,
      kind: true,
      status: true,
      sentAt: true,
      refundRequest: { select: { requestKind: true } },
      decision: { select: { totalCents: true, route: true } },
    },
  });
  return {
    orders: {
      count,
      paidCents: orders._sum.totalCents ?? 0,
      refundedCents: orders._sum.refundedCents ?? 0,
      creditedCents: orders._sum.creditedCents ?? 0,
    },
    cases,
  };
}

/** The case page's courier panel (A81): his month, from what support and the ledger keep. */
export async function findCourierPanel(ctx: DbContext, partnerId: string, since30: Date) {
  const partner = await db(ctx).deliveryPartner.findUnique({
    where: { id: partnerId },
    select: {
      status: true,
      suspendedAt: true,
      ratingAvg: true,
      ratingCount: true,
      userId: true,
      user: { select: { name: true, banned: true } },
    },
  });
  if (!partner) return null;
  const deliveries30d = await db(ctx).delivery.count({
    where: { endedPartnerId: partnerId, status: 'DELIVERED', deliveredAt: { gte: since30 } },
  });
  const upheld = await db(ctx).supportDecision.findMany({
    where: {
      kind: 'courier-report',
      outcome: 'upheld',
      decidedAt: { gte: since30 },
      supportCase: { partnerId },
    },
    orderBy: { decidedAt: 'desc' },
    select: { decidedAt: true, reportAction: true, supportCase: { select: { reasons: true } } },
  });
  const warnings = await db(ctx).partnerWarning.findMany({
    where: { partnerId, createdAt: { gte: since30 } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  const open = await db(ctx).supportCase.count({
    where: { partnerId, kind: 'ABOUT_COURIER', status: { in: ['SENT', 'IN_REVIEW'] } },
  });
  const reportsFrom = await db(ctx).supportCase.findMany({
    where: { partnerId, kind: 'FROM_COURIER', sentAt: { gte: since30 } },
    orderBy: { sentAt: 'desc' },
    take: 20,
    select: { sentAt: true, reasons: true, status: true },
  });
  return { partner, deliveries30d, upheld, warnings, open, reportsFrom };
}

export function findPartnerCases(ctx: DbContext, partnerId: string) {
  return db(ctx).supportCase.findMany({
    where: { partnerId, kind: { in: ['ABOUT_COURIER', 'FROM_COURIER'] } },
    orderBy: { sentAt: 'desc' },
    take: 200,
    select: {
      id: true,
      number: true,
      kind: true,
      status: true,
      sentAt: true,
      reasons: true,
      decision: {
        select: { outcome: true, reportAction: true, staff: { select: { staffName: true } } },
      },
    },
  });
}

// ------------------------------------------------------------------ background jobs

export function findCaseForEmail(ctx: DbContext, caseId: string) {
  return db(ctx).supportCase.findUnique({
    where: { id: caseId },
    select: {
      id: true,
      kind: true,
      status: true,
      pool: true,
      orderId: true,
      order: { select: { number: true, cardBrand: true, cardLast4: true } },
      customer: {
        select: { email: true, name: true, emailVerified: true, deletedAt: true, banned: true },
      },
      decision: {
        select: { outcome: true, totalCents: true, route: true, reasonCode: true, message: true },
      },
      credit: { select: { value: true, endsAt: true } },
    },
  });
}

/** Support photos never attached after a day, or still unchecked after an hour (G2.1, G5.1). */
export function findOrphanSupportUploads(
  ctx: DbContext,
  unattachedBefore: Date,
  uncheckedBefore: Date,
) {
  return db(ctx).upload.findMany({
    where: {
      purpose: { in: ['REFUND_PHOTO', 'REPORT_PHOTO'] },
      casePhoto: null,
      OR: [
        { createdAt: { lt: unattachedBefore } },
        { status: 'PENDING', createdAt: { lt: uncheckedBefore } },
      ],
    },
    select: { id: true, key: true, bucket: true },
    take: 500,
  });
}

export async function deleteUploadRows(ctx: DbContext, ids: readonly string[]) {
  await db(ctx).upload.deleteMany({ where: { id: { in: [...ids] } } });
}

/** M6.3 catch-up: delivered orders paid with store credit, bigger than the food, no leftover yet. */
export function findMissingLeftovers(ctx: DbContext, take: number) {
  return db(ctx).$queryRaw<{ order_id: string }[]>`
    SELECT r.order_id::text FROM coupon_redemptions r
    JOIN coupons c ON c.id = r.coupon_id AND c.is_store_credit
    JOIN orders o ON o.id = r.order_id AND o.status = 'DELIVERED'
    WHERE r.status = 'REDEEMED' AND c.value > r.discount_cents
      AND NOT EXISTS (SELECT 1 FROM coupons l WHERE l.leftover_of_order_id = r.order_id)
    LIMIT ${take}`;
}

export function findReconcileMismatches(ctx: DbContext) {
  return db(ctx).$queryRaw<{ kind: string; id: string }[]>`
    SELECT 'stuck-refund' AS kind, id::text FROM refund_payments
      WHERE status = 'PENDING' AND created_at < app_now() - interval '1 hour'
    UNION ALL
    SELECT 'credited', o.id::text FROM orders o
      WHERE o.credited_cents <> coalesce((SELECT sum(c.value) FROM coupons c
        WHERE c.source_order_id = o.id AND c.is_store_credit AND c.parent_coupon_id IS NULL AND c.removed_at IS NULL), 0)
        - coalesce((SELECT sum(c.value) FROM coupons c
        WHERE c.source_order_id = o.id AND c.is_store_credit AND c.parent_coupon_id IS NOT NULL AND c.removed_at IS NOT NULL), 0)
    LIMIT 100`;
}

export function findDemoCase(ctx: DbContext, caseId: string) {
  return db(ctx).supportCase.findUnique({
    where: { id: caseId },
    select: {
      id: true,
      kind: true,
      pool: true,
      status: true,
      askedCents: true,
      requestLines: { select: { id: true, kind: true, orderItemId: true, figureCents: true } },
    },
  });
}

// ------------------------------------------------------------------ couriers' reports (partner reads)

export function findOwnPartner(ctx: DbContext, userId: string) {
  return db(ctx).deliveryPartner.findUnique({
    where: { userId },
    select: { id: true, status: true, user: { select: { isDemo: true } } },
  });
}

export function findOwnIncidents(ctx: DbContext, partnerId: string, deliveryId: string | null) {
  return db(ctx).partnerIncident.findMany({
    where: { partnerId, ...(deliveryId && { deliveryId }) },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: {
      caseId: true,
      kind: true,
      note: true,
      createdAt: true,
      orderId: true,
      deliveryId: true,
      supportCase: {
        select: {
          status: true,
          reviewedAt: true,
          photoCount: true,
          decision: { select: { message: true, decidedAt: true } },
          photos: { select: { uploadId: true, deletedAt: true } },
        },
      },
    },
  });
}

export function findOwnWarnings(ctx: DbContext, partnerId: string, since: Date) {
  return db(ctx).partnerWarning.findMany({
    where: { partnerId, visibleAt: { gte: since } },
    orderBy: { visibleAt: 'desc' },
    select: { id: true, category: true, message: true, weekOf: true },
  });
}

/** Order numbers for rows the caller already owns (read as the platform: couriers can't read old orders). */
export async function orderNumbers(ctx: DbContext, orderIds: readonly string[]) {
  const rows = await db(ctx).order.findMany({
    where: { id: { in: [...orderIds] } },
    select: { id: true, number: true },
  });
  return new Map(rows.map((row) => [row.id, row.number]));
}

export function findDeliveryEnd(ctx: DbContext, deliveryId: string) {
  return db(ctx).delivery.findUnique({
    where: { id: deliveryId },
    select: { endedAt: true, endedPartnerId: true, partnerId: true },
  });
}

// ------------------------------------------------------------------ account export and deletion (F2)

export function countOpenRequests(ctx: DbContext, userId: string) {
  return db(ctx).supportCase.count({
    where: {
      customerId: userId,
      kind: { in: ['REFUND', 'ORDER_HELP'] },
      status: { in: ['SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD'] },
    },
  });
}

export async function findSupportExport(ctx: DbContext, userId: string) {
  const cases = await db(ctx).supportCase.findMany({
    where: { customerId: userId, kind: { in: ['REFUND', 'ORDER_HELP'] } },
    orderBy: { sentAt: 'asc' },
    select: {
      kind: true,
      status: true,
      sentAt: true,
      order: { select: { number: true } },
      refundRequest: { select: { requestKind: true, note: true } },
      orderHelp: { select: { kind: true, note: true } },
      requestLines: { select: { problem: true, count: true, figureCents: true } },
      messages: {
        orderBy: { createdAt: 'asc' },
        select: { author: true, body: true, createdAt: true },
      },
      decision: { select: { outcome: true, totalCents: true } },
      photos: { select: { addedAt: true } },
    },
  });
  const reports = await db(ctx).partnerReport.findMany({
    where: { reporterId: userId },
    orderBy: { createdAt: 'asc' },
    select: {
      category: true,
      description: true,
      createdAt: true,
      order: { select: { number: true } },
    },
  });
  return { cases, reports };
}

/** The cases an order's F10 timeline entries point at: number and the refund decision's who and why. */
export function findTimelineCases(ctx: DbContext, caseIds: readonly string[]) {
  return db(ctx).supportCase.findMany({
    where: { id: { in: [...caseIds] } },
    select: {
      id: true,
      number: true,
      decision: {
        select: {
          reasonCode: true,
          message: true,
          byKind: true,
          staff: { select: { staffName: true, staffRole: true } },
        },
      },
    },
  });
}

export async function findOrderSupport(ctx: DbContext, orderId: string) {
  const order = await db(ctx).order.findUnique({
    where: { id: orderId },
    select: {
      status: true,
      creditedCents: true,
      autoRefundReason: true,
      paymentMethod: true,
      paymentStatus: true,
      user: { select: { name: true } },
    },
  });
  if (!order) return null;
  const cases = await db(ctx).supportCase.findMany({
    where: { orderId },
    orderBy: { sentAt: 'asc' },
    select: { id: true, number: true, kind: true, status: true },
  });
  const refunds = await db(ctx).refundPayment.findMany({
    where: { orderId },
    select: { kind: true, status: true, amountCents: true },
  });
  const credits = await db(ctx).coupon.findMany({
    where: { sourceOrderId: orderId, isStoreCredit: true },
    orderBy: { createdAt: 'desc' },
    select: CREDIT_SELECT,
  });
  return { order, cases, refunds, credits };
}

/** M8.3: support's refunds (not failed) and credit on an order, in cents. */
export async function findMoneyBeforeDispute(ctx: DbContext, orderId: string) {
  const refunded = await db(ctx).refundPayment.aggregate({
    where: { orderId, kind: 'case', status: { in: ['PENDING', 'SUCCEEDED'] } },
    _sum: { amountCents: true },
  });
  const order = await db(ctx).order.findUnique({
    where: { id: orderId },
    select: { creditedCents: true },
  });
  return { cents: (refunded._sum.amountCents ?? 0) + (order?.creditedCents ?? 0) };
}
