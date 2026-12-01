import 'server-only';
import { formatPrice } from '@/lib/format';
import type { Permission } from '@/server/auth/roles';
import { requirePermission, type UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import { notFound } from '@/server/errors';
import { presignDownload } from '@/server/storage/s3';
import { type StoreClock, storeClock } from './clock';
import * as repo from './repo';
import {
  courierFlagged,
  customerFlags,
  dueState,
  holderIdle,
  paidCentsOf,
  refundableNow,
} from './rules';
import {
  CASE_KINDS,
  CASE_STATUSES,
  type CaseKind,
  type CaseStatus,
  type DueView,
  type QueueFlag,
  type QueueRow,
  type QueueTab,
  SUPPORT_LIMITS,
  type SupportBadge,
  type SupportQueuePage,
  supportQueueInput,
  caseIdInput,
  partnerReportsStaffInput,
} from './schema';
import {
  CASE_STATUS_WORDS,
  STAFF_CATEGORY_WORDS,
  INCIDENT_WORDS,
  REJECT_WORDS,
  accountAgeWords,
  caseEventWords,
  caseOutcomeWords,
  dayWords,
  decidedByWords,
  flagLeadWords,
  flagOutcomeWords,
  kitchenTimesWords,
  requestLineWords,
  upheldActionWords,
  askedWords,
  codeLast4,
  dueWords,
  expiresOnWords,
  reasonsWords,
  urgentWords,
} from './text';
import { STAFF_STATUS_WORDS } from '@/server/modules/board/text';
import { shortName } from '@/server/modules/delivery/text';

/*
 * Staff reads for F10 (contract §7.1, §7.2): the queue in due order, the sidebar count and the
 * urgent banner, the case page, short photo links and a partner's reports. Real staff read real
 * cases; the demo admin reads demo cases in full and real ones masked (A83).
 */

const READ_CASE: Permission = { support: ['read-case'] };
const PHOTO_SECONDS = 300;
const n = (value: bigint | undefined) => Number(value ?? 0n);

const asKind = (value: string): CaseKind => CASE_KINDS.find((kind) => kind === value) ?? 'REFUND';
const asStatus = (value: string): CaseStatus =>
  CASE_STATUSES.find((status) => status === value) ?? 'SENT';
const DAY_MS = 86_400_000;
const statusWordsOf = (status: string) =>
  Object.entries(CASE_STATUS_WORDS).find(([key]) => key === status)?.[1] ?? status;
const incidentWordsOf = (kind: string) =>
  Object.entries(INCIDENT_WORDS).find(([key]) => key === kind)?.[1] ?? kind;
const utc = (value: Date | null) => value;

function dueOf(
  row: Pick<
    repo.DirectoryRow,
    'status' | 'due_at' | 'amber_minutes' | 'closed_at' | 'asked_at' | 'urgent'
  >,
  clock: StoreClock,
): DueView {
  const state = dueState(
    {
      status: asStatus(row.status),
      dueAt: utc(row.due_at),
      amberMinutes: row.amber_minutes,
      closedAt: row.closed_at,
      urgent: row.urgent,
    },
    clock.now,
    clock.ranges,
    clock.isOpen,
  );
  const words = dueWords(state, {
    opensWords: clock.opensWords,
    askedAt: row.asked_at,
    closedAt: row.closed_at,
    now: clock.now,
    timeZone: clock.timeZone,
  });
  return { tone: state.tone, ...words, at: row.due_at?.toISOString() ?? null };
}

async function flagsFor(ctx: DbContext, rows: readonly repo.DirectoryRow[], viewerIsDemo: boolean) {
  const customers = [
    ...new Set(rows.flatMap((row) => (row.customer_id && !row.masked ? [row.customer_id] : []))),
  ];
  const couriers = [
    ...new Set(rows.flatMap((row) => (row.courier_id && !row.masked ? [row.courier_id] : []))),
  ];
  if (viewerIsDemo)
    return { customers: new Map<string, QueueFlag[]>(), couriers: new Set<string>() };
  const customerStats = customers.length > 0 ? await repo.customerFlagStats(ctx, customers) : [];
  const courierStats = couriers.length > 0 ? await repo.courierFlagStats(ctx, couriers) : [];
  const banned = customers.length > 0 ? await repo.bannedCustomers(ctx, customers) : new Set();
  return {
    customers: new Map(
      customerStats.map((stat): [string, QueueFlag[]] => [
        stat.user_id,
        [
          ...customerFlags({
            requests30d: stat.requests_30d,
            neverArrived90d: stat.never_arrived_90d,
            paid90dCents: Number(stat.paid_90d_cents),
            back90dCents: Number(stat.back_90d_cents),
          }),
          ...(banned.has(stat.user_id) ? (['account-banned'] as const) : []),
        ],
      ]),
    ),
    couriers: new Set(
      courierStats.filter((stat) => courierFlagged(stat.upheld_30d)).map((stat) => stat.partner_id),
    ),
  };
}

function toRow(
  row: repo.DirectoryRow,
  clock: StoreClock,
  flags: Awaited<ReturnType<typeof flagsFor>>,
): QueueRow {
  const kind = asKind(row.kind);
  const courierName = row.courier_name;
  // A83.1 (gate S3): a real case shows the demo admin its kind, status, due and order number only.
  const masked = row.masked;
  // Who filed it, short (design 0): the courier for his own reports, else the customer, even
  // when the case is about a courier (the title names him).
  const fromWords =
    kind === 'FROM_COURIER'
      ? courierName
        ? shortName(courierName)
        : 'Courier'
      : row.customer_name
        ? shortName(row.customer_name)
        : 'Deleted customer';
  return {
    caseId: row.id,
    number: Number(row.number),
    kind,
    status: asStatus(row.status),
    reasonsWords: masked
      ? reasonsWords(kind, [], null)
      : reasonsWords(kind, row.reasons, courierName),
    urgent: masked ? false : row.urgent,
    due: dueOf(row, clock),
    orderId: row.order_id,
    orderNumber: row.order_number,
    fromWords,
    askedWords: masked ? null : askedWords(row.asked_cents, row.paid_with),
    photoCount: masked ? 0 : row.photo_count,
    flags: masked
      ? []
      : [
          ...(row.customer_id ? (flags.customers.get(row.customer_id) ?? []) : []),
          ...(row.courier_id && flags.couriers.has(row.courier_id)
            ? (['courier-flagged'] as const)
            : []),
        ],
    holder: row.holder_name
      ? {
          name: row.holder_name,
          since: row.held_since?.toISOString() ?? null,
          idle: holderIdle(row.holder_active_at, clock.now),
        }
      : null,
    needsAdmin: Boolean(row.needs_admin),
    customerReplied: row.customer_replied_at !== null && row.status !== 'NEEDS_INFO',
    refundFailed:
      !masked && row.money_state === 'failed' && row.refund_cents !== null
        ? { cents: row.refund_cents }
        : null,
    sentAt: row.sent_at.toISOString(),
    masked: row.masked,
  };
}

/** A70: the queue, sorted on the server, 50 a page. */
export async function getSupportQueue(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<SupportQueuePage> {
  const query = supportQueueInput.parse(input);
  const viewer = await requirePermission(READ_CASE, { write: false });
  const tab: QueueTab = query.tab === 'admin' && viewer.role !== 'admin' ? 'open' : query.tab;
  const clock = await storeClock(now);
  const pageSize = SUPPORT_LIMITS.pageSize;
  const loaded = await runAs(actor, async (ctx) => {
    const rows = await repo.queueRows(
      ctx,
      actor.userId,
      query,
      tab,
      pageSize + 1,
      (query.page - 1) * pageSize,
    );
    const counts = (await repo.countsOf(ctx, actor.userId))[0];
    const flags = await flagsFor(ctx, rows, viewer.isDemo);
    const totalRows = await repo.queueRows(ctx, actor.userId, query, tab, 10_000, 0);
    const flaggedCouriers = viewer.isDemo
      ? 0
      : (
          await flagsFor(
            ctx,
            totalRows.filter((row) => row.kind === 'ABOUT_COURIER'),
            false,
          )
        ).couriers.size;
    return { rows, counts, flags, total: totalRows.length, flaggedCouriers };
  });
  return {
    asOf: now.toISOString(),
    query: { ...query, tab },
    rows: loaded.rows.slice(0, pageSize).map((row) => toRow(row, clock, loaded.flags)),
    total: loaded.total,
    page: query.page,
    pageCount: Math.max(1, Math.ceil(loaded.total / pageSize)),
    pageSize,
    counts: {
      open: n(loaded.counts?.open),
      mine: n(loaded.counts?.mine),
      waiting: n(loaded.counts?.waiting),
      hold: n(loaded.counts?.hold),
      admin: viewer.role === 'admin' ? n(loaded.counts?.admin) : 0,
      closed: n(loaded.counts?.closed),
    },
    kindCounts: {
      refund: n(loaded.counts?.refund),
      'order-help': n(loaded.counts?.help),
      about: n(loaded.counts?.about),
      from: n(loaded.counts?.from_c),
    },
    flaggedCouriers: loaded.flaggedCouriers,
  };
}

/** A70.1, A70.6: the sidebar count and the urgent cases nobody has taken yet. */
export async function getSupportBadge(actor: UserActor, now = new Date()): Promise<SupportBadge> {
  const viewer = await requirePermission(READ_CASE, { write: false });
  const rows = await runAs(actor, (ctx) =>
    repo.queueRows(ctx, actor.userId, supportQueueInput.parse({}), 'open', 500, 0),
  );
  void now;
  const counted = rows.filter(
    (row) =>
      ['SENT', 'IN_REVIEW'].includes(row.status) &&
      (row.holder_id === null || row.holder_id === actor.userId) &&
      (viewer.role === 'admin' || !row.needs_admin),
  );
  return {
    count: counted.length,
    // The demo admin's banner keeps to demo cases (3.2, Q4.2): a real one would only be masked.
    urgent: rows
      .filter(
        (row) =>
          row.urgent &&
          !row.masked &&
          row.holder_id === null &&
          ['SENT', 'IN_REVIEW'].includes(row.status),
      )
      .map((row) => ({
        caseId: row.id,
        number: Number(row.number),
        words: urgentWords(
          asKind(row.kind),
          row.reasons,
          asKind(row.kind) === 'FROM_COURIER' ? row.courier_name : row.customer_name,
          row.order_number,
        ),
        at: row.sent_at.toISOString(),
      })),
  };
}

// ------------------------------------------------------------------ the case page (A72)

export async function getCase(actor: UserActor, input: unknown, now = new Date()) {
  const { caseId } = caseIdInput.parse(input);
  const viewer = await requirePermission(READ_CASE, { write: false });
  const clock = await storeClock(now);
  const loaded = await runAs(actor, async (ctx) => {
    const [directory] = await repo.findDirectoryRow(ctx, caseId);
    if (!directory) return null;
    if (directory.masked) {
      return {
        directory,
        detail: null,
        photos: [],
        credits: [],
        others: [],
        history: null,
        stats: null,
        courier: null,
      };
    }
    const detail = await repo.findCaseDetail(ctx, caseId);
    const photos = await repo.findCasePhotoKeys(ctx, caseId);
    const credits = directory.customer_id
      ? await repo.findOwnCredits(ctx, directory.customer_id)
      : [];
    const others = await repo.findOtherCases(ctx, directory.order_id, caseId);
    // U11 and A81: the customer's last 90 days and the courier's month, for the side panels.
    const history = directory.customer_id
      ? await repo.findCustomerHistory(
          ctx,
          directory.customer_id,
          caseId,
          new Date(now.getTime() - 90 * DAY_MS),
        )
      : null;
    const stats = directory.customer_id
      ? ((await repo.customerFlagStats(ctx, [directory.customer_id]))[0] ?? null)
      : null;
    const courier = directory.courier_id
      ? await repo.findCourierPanel(
          ctx,
          directory.courier_id,
          new Date(now.getTime() - 30 * DAY_MS),
        )
      : null;
    // M2.1: what is left to give back, from the order's own figures (the dialogs read Stripe).
    const ours = await repo.oursRefundedCents(ctx, directory.order_id);
    const succeeded = await repo.succeededRefundedCents(ctx, directory.order_id);
    return {
      directory,
      detail,
      photos,
      credits,
      others,
      history,
      stats,
      courier,
      ours,
      succeeded,
    };
  });
  if (!loaded) throw notFound('That case');
  const { directory, detail } = loaded;
  const kind = asKind(directory.kind);
  const base = {
    caseId,
    number: Number(directory.number),
    kind,
    status: asStatus(directory.status),
    urgent: directory.masked ? false : directory.urgent,
    due: dueOf(directory, clock),
    holder: directory.holder_name
      ? {
          id: directory.holder_id,
          name: directory.holder_name,
          since: directory.held_since?.toISOString() ?? null,
          idle: holderIdle(directory.holder_active_at, clock.now),
        }
      : null,
    needsAdmin: Boolean(directory.needs_admin),
    orderId: directory.order_id,
    orderNumber: directory.order_number,
    masked: directory.masked,
    version: directory.version,
  };
  const readOnly = viewer.isDemo;
  if (!detail) {
    return {
      ...base,
      hidden: 'Hidden for demo staff',
      titleWords: `Case ${base.number}`,
      actions: { readOnly: true },
    };
  }
  const photos = await Promise.all(
    loaded.photos.map(async (photo) => ({
      photoId: photo.id,
      at: photo.added_at.toISOString(),
      from: photo.owner_kind === 'partner' ? 'courier' : 'customer',
      status: photo.deleted_at
        ? 'deleted'
        : photo.upload_status === 'READY'
          ? 'ready'
          : photo.upload_status === 'REJECTED'
            ? 'refused'
            : 'checking',
      url:
        !viewer.isDemo && photo.key && photo.upload_status === 'READY' && !photo.deleted_at
          ? await presignDownload('PRIVATE', photo.key, PHOTO_SECONDS)
          : null,
      expiresAt:
        photo.upload_status === 'READY'
          ? new Date(now.getTime() + PHOTO_SECONDS * 1000).toISOString()
          : null,
    })),
  );
  const open = ['SENT', 'IN_REVIEW'].includes(directory.status);
  const lastRefund = detail.refundPayments[0] ?? null;
  const isAdmin = viewer.role === 'admin';
  return {
    ...base,
    titleWords: `Case ${base.number}`,
    outcome: detail.outcome,
    request: detail.refundRequest
      ? {
          kind: detail.refundRequest.requestKind,
          note: detail.refundRequest.note,
          paidCourier: detail.refundRequest.paidCourier,
          lines: detail.requestLines.map((line) => ({
            lineId: line.id,
            words: requestLineWords({
              title: detail.order.items.find((item) => item.id === line.orderItemId)?.title ?? null,
              problem: line.problem,
              gotInstead: line.gotInstead,
            }),
            figureCents: line.figureCents,
          })),
        }
      : null,
    report: detail.report
      ? {
          category: detail.report.category,
          categoryWords: STAFF_CATEGORY_WORDS[detail.report.category],
          description: detail.report.description,
        }
      : null,
    incident: detail.incident
      ? {
          kind: detail.incident.kind,
          kindWords:
            Object.entries(INCIDENT_WORDS).find(([key]) => key === detail.incident?.kind)?.[1] ??
            detail.incident.kind,
          stage: detail.incident.stage,
          note: detail.incident.note,
          kitchenWords: kitchenTimesWords(
            {
              arrivedAt: detail.incident.delivery?.atRestaurantAt ?? null,
              pickedUpAt: detail.incident.delivery?.pickedUpAt ?? null,
              reportedAt: detail.incident.createdAt,
            },
            clock.timeZone,
          ),
        }
      : null,
    // A75.1: the order's status now, live with the case.
    // A72.1: the promised window, when it was delivered and how; who handed it over comes from
    // the order's timeline on the case page.
    times: {
      promised:
        detail.order.placedAt &&
        detail.order.arrivalFromMinutes !== null &&
        detail.order.arrivalToMinutes !== null
          ? {
              from: new Date(
                detail.order.placedAt.getTime() + detail.order.arrivalFromMinutes * 60_000,
              ).toISOString(),
              to: new Date(
                detail.order.placedAt.getTime() + detail.order.arrivalToMinutes * 60_000,
              ).toISOString(),
            }
          : null,
      deliveredAt: detail.order.deliveredAt?.toISOString() ?? null,
      handover: detail.order.delivery?.handoverHow ?? null,
    },
    orderHelp: detail.orderHelp
      ? {
          ...detail.orderHelp,
          orderStatusWords: STAFF_STATUS_WORDS[detail.order.status],
        }
      : null,
    photos,
    money: {
      paidWith: directory.paid_with,
      method: detail.order.paymentMethod === 'CASH' ? ('cash' as const) : ('card' as const),
      ...moneyLeft(detail.order, loaded.ours, loaded.succeeded),
      cardLabel:
        detail.order.cardBrand && detail.order.cardLast4
          ? `${detail.order.cardBrand} •••• ${detail.order.cardLast4}`
          : null,
      paymentStatus: detail.order.paymentStatus,
      totalCents: detail.order.totalCents,
      refundedCents: detail.order.refundedCents,
      creditedCents: detail.order.creditedCents,
      refund: lastRefund
        ? {
            state: lastRefund.status.toLowerCase(),
            cents: lastRefund.amountCents,
            attempts: lastRefund.attempt,
            failureWords:
              lastRefund.status === 'FAILED' ? "Stripe couldn't refund this card." : null,
          }
        : null,
      decision: detail.decision
        ? {
            outcome: detail.decision.outcome,
            totalCents: detail.decision.totalCents,
            route: detail.decision.route,
            reasonCode: detail.decision.reasonCode,
            message: detail.decision.message,
            totalWords: formatPrice(detail.decision.totalCents),
            // 3.8: "Morgan Diaz (Support) · 6:52 am".
            byWords: decidedByWords(
              detail.decision.staff,
              detail.decision.decidedAt,
              clock.timeZone,
            ),
          }
        : null,
      disputeWords:
        detail.order.disputeStatus === 'OPEN' || detail.order.disputeStatus === 'LOST'
          ? 'This payment is disputed.'
          : null,
    },
    customer: {
      userId: detail.order.user.id,
      // F11 4.2 (X6.1): the case header's "Account banned" tag.
      banned: detail.order.user.banned === true,
      name: detail.order.user.name,
      email: detail.order.user.email,
      phone: detail.order.user.phone,
      joinedAt: detail.order.user.createdAt.toISOString(),
      ...customerFigures(loaded.history, loaded.stats, detail.order.user.createdAt, now, {
        thisCase:
          kind === 'REFUND'
            ? {
                sentAt: directory.sent_at,
                neverArrived: detail.refundRequest?.requestKind === 'never-arrived',
              }
            : null,
        timeZone: clock.timeZone,
      }),
      credits: loaded.credits.map((credit) => creditView(credit, now, clock.timeZone)),
    },
    courier: courierPanel(loaded.courier, directory.courier_id),
    otherCases: loaded.others.map((other) => ({
      caseId: other.id,
      number: Number(other.number),
      kind: other.kind,
      status: other.status,
      statusWords: statusWordsOf(other.status),
    })),
    messages: detail.messages.map((message) => ({
      id: message.id,
      from:
        message.author === 'customer'
          ? 'customer'
          : message.author === 'system'
            ? 'system'
            : 'staff',
      byName: message.staff?.staffName ?? null,
      at: message.createdAt.toISOString(),
      text: message.body,
      isQuestion: message.isQuestion,
    })),
    notes: detail.notes.map((note) => ({
      id: note.id,
      byName: note.staffName,
      byRole: note.staffRole,
      at: note.createdAt.toISOString(),
      text: note.body,
    })),
    history: detail.events.map((event) => ({
      at: event.createdAt.toISOString(),
      type: event.type,
      byName: event.actorName,
      by: event.actorKind,
      words: caseEventWords(event.type, event.data),
    })),
    actions: {
      take: !readOnly && open && directory.holder_id !== actor.userId,
      release: !readOnly && open && directory.holder_id === actor.userId,
      assign: !readOnly && isAdmin && open,
      decide: !readOnly && open && kind === 'REFUND',
      ask: !readOnly && open && kind === 'REFUND',
      reply:
        !readOnly &&
        (kind === 'REFUND' || kind === 'ORDER_HELP') &&
        ['SENT', 'IN_REVIEW', 'NEEDS_INFO'].includes(directory.status),
      note: !readOnly,
      askAdmin: !readOnly && !isAdmin && open && (kind === 'REFUND' || kind === 'FROM_COURIER'),
      retry: !readOnly && directory.money_state === 'failed',
      creditInstead: !readOnly && directory.money_state === 'failed',
      cancelOrder:
        !readOnly && open && kind === 'ORDER_HELP' && detail.orderHelp?.kind === 'cancel',
      cantCancel: !readOnly && open && kind === 'ORDER_HELP' && detail.orderHelp?.kind === 'cancel',
      replyAndClose: !readOnly && open && kind === 'ORDER_HELP',
      decideReport: !readOnly && open && kind === 'ABOUT_COURIER',
      closeReport: !readOnly && open && kind === 'FROM_COURIER',
      addPay:
        !readOnly && open && kind === 'FROM_COURIER' ? (isAdmin ? 'yes' : 'needs-admin') : false,
      readOnly,
      ownCase: directory.customer_id === actor.userId,
      // F11 A92: a ban from the case (the courier's through the report decision).
      banCustomer: !readOnly && open && kind === 'FROM_COURIER',
      banCourier: !readOnly && open && kind === 'ABOUT_COURIER',
    },
  };
}

/** M2.1 for the case page: paid (nothing yet for undelivered cash) and refundable now. */
function moneyLeft(
  order: Pick<
    NonNullable<Awaited<ReturnType<typeof repo.findCaseDetail>>>['order'],
    | 'paymentMethod'
    | 'paymentStatus'
    | 'status'
    | 'totalCents'
    | 'refundedCents'
    | 'creditedCents'
    | 'stripePaymentIntentId'
    | 'user'
  >,
  ours: number,
  succeeded: number,
) {
  const paidCents = paidCentsOf(
    {
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      status: order.status,
      totalCents: order.totalCents,
      hasPaymentIntent: order.stripePaymentIntentId !== null,
      demo: order.user.isDemo,
    },
    order.totalCents,
  );
  return {
    paidCents,
    refundableNowCents: refundableNow({
      paidCents,
      externalRefundedCents: Math.max(0, order.refundedCents - succeeded),
      oursCents: ours,
      creditedCents: order.creditedCents,
    }),
  };
}

/** A store credit as staff see it: last 4 of the code only, its amount, source and state. */
function creditView(credit: repo.CreditRow, now: Date, timeZone: string) {
  return {
    couponId: credit.id,
    last4: codeLast4(credit.code),
    cents: credit.value,
    sourceOrderNumber: credit.sourceOrder?.number ?? null,
    expiresOnWords: credit.endsAt ? expiresOnWords(credit.endsAt, timeZone) : null,
    state: credit.removedAt
      ? ('removed' as const)
      : credit.usedCount > 0
        ? ('used' as const)
        : credit.redemptions.some((redemption) => redemption.status === 'RESERVED')
          ? ('held' as const)
          : credit.endsAt && credit.endsAt.getTime() <= now.getTime()
            ? ('expired' as const)
            : ('available' as const),
  };
}

type CustomerHistory = Awaited<ReturnType<typeof repo.findCustomerHistory>>;
type CustomerStatRow = Awaited<ReturnType<typeof repo.customerFlagStats>>[number];

/** U11: the customer panel's 90-day figures, her flags with the requests behind them, and her earlier requests. */
function customerFigures(
  history: CustomerHistory | null,
  stats: CustomerStatRow | null,
  joinedAt: Date,
  now: Date,
  {
    thisCase,
    timeZone,
  }: { thisCase: { sentAt: Date; neverArrived: boolean } | null; timeZone: string },
) {
  const thisIsARequest = thisCase !== null;
  const since30 = now.getTime() - 30 * DAY_MS;
  const requests = (history?.cases ?? []).filter((row) => row.kind === 'REFUND');
  const flags = stats
    ? customerFlags({
        requests30d: stats.requests_30d,
        neverArrived90d: stats.never_arrived_90d,
        paid90dCents: Number(stats.paid_90d_cents),
        back90dCents: Number(stats.back_90d_cents),
      })
    : [];
  // Each flag's requests, oldest first, with this one last: "Nov 2 (approved, $13.90 credit),
  // Nov 9 (not approved), Nov 20 (this one)" (U11, design 3.13).
  const flagCases = (flag: string) => {
    const rows =
      flag === 'frequent-requests'
        ? requests.filter((row) => row.sentAt.getTime() >= since30)
        : flag === 'never-arrived-repeat'
          ? requests.filter((row) => row.refundRequest?.requestKind === 'never-arrived')
          : [];
    const withThis =
      thisCase &&
      (flag === 'frequent-requests' || (flag === 'never-arrived-repeat' && thisCase.neverArrived));
    const listed: { caseId: string | null; at: Date; outcome: string }[] = rows.map((row) => ({
      caseId: row.id,
      at: row.sentAt,
      outcome: flagOutcomeWords(row.status, row.decision),
    }));
    if (withThis && rows.length > 0) {
      listed.push({ caseId: null, at: thisCase.sentAt, outcome: 'this one' });
    }
    return listed
      .toSorted((a, b) => a.at.getTime() - b.at.getTime())
      .map((row) => ({
        caseId: row.caseId,
        day: dayWords(row.at, timeZone),
        outcome: row.outcome,
      }));
  };
  return {
    accountAge: accountAgeWords(joinedAt, now),
    orders90d: history?.orders.count ?? 0,
    paid90dCents: history?.orders.paidCents ?? 0,
    requests30d: stats?.requests_30d ?? 0,
    requests90d: requests.length + (thisIsARequest ? 1 : 0),
    refunded90dCents: history?.orders.refundedCents ?? 0,
    credited90dCents: history?.orders.creditedCents ?? 0,
    flags: flags.map((flag) => {
      const cases = flagCases(flag);
      return {
        kind: flag,
        words: flagLeadWords(flag, {
          count: cases.length,
          backCents: Number(stats?.back_90d_cents ?? 0),
          paidCents: Number(stats?.paid_90d_cents ?? 0),
        }),
        cases,
      };
    }),
    earlier: (history?.cases ?? []).map((row) => ({
      caseId: row.id,
      number: Number(row.number),
      kind: row.kind,
      at: row.sentAt.toISOString(),
      outcomeWords: caseOutcomeWords(row.status, row.decision),
    })),
  };
}

/** A81: the courier panel on a case about or from a courier. */
function courierPanel(
  panel: Awaited<ReturnType<typeof repo.findCourierPanel>>,
  partnerId: string | null,
) {
  if (!panel || !partnerId) return null;
  return {
    partnerId,
    // F11: "Open account" and the ban line on the panel.
    userId: panel.partner.userId,
    banned: panel.partner.user.banned === true,
    name: panel.partner.user.name,
    rating: panel.partner.ratingCount > 0 ? Math.round(panel.partner.ratingAvg * 10) / 10 : null,
    deliveries30d: panel.deliveries30d,
    upheld30d: panel.upheld.map((row) => {
      const category = row.supportCase.reasons[0] ?? 'OTHER';
      return {
        at: row.decidedAt.toISOString(),
        category,
        categoryWords:
          Object.entries(STAFF_CATEGORY_WORDS).find(([key]) => key === category)?.[1] ??
          'Something else',
        actionWords: upheldActionWords(row.reportAction),
      };
    }),
    warnings30d: panel.warnings.map((row) => ({ at: row.createdAt.toISOString() })),
    open: panel.open,
    suspended: panel.partner.status === 'SUSPENDED' || panel.partner.suspendedAt !== null,
    flagged: courierFlagged(panel.upheld.length),
    reportsFrom: panel.reportsFrom.map((row) => ({
      at: row.sentAt.toISOString(),
      kind: row.reasons[0] ?? 'other',
      kindWords: incidentWordsOf(row.reasons[0] ?? 'other'),
      status: row.status,
      statusWords: statusWordsOf(row.status),
    })),
  };
}

/** G3.1: fresh 5-minute links for a case's photos, for real SUPPORT and ADMIN only. */
export async function getCasePhotoLinks(actor: UserActor, input: unknown, now = new Date()) {
  const { caseId } = caseIdInput.parse(input);
  const viewer = await requirePermission(READ_CASE, { write: false });
  if (viewer.isDemo) return { photos: [] };
  const rows = await runAs(actor, (ctx) => repo.findCasePhotoKeys(ctx, caseId));
  return {
    photos: await Promise.all(
      rows.map(async (row) => ({
        photoId: row.id,
        url:
          row.key && row.upload_status === 'READY' && !row.deleted_at
            ? await presignDownload('PRIVATE', row.key, PHOTO_SECONDS)
            : null,
        expiresAt: new Date(now.getTime() + PHOTO_SECONDS * 1000).toISOString(),
      })),
    ),
  };
}

/** A81.2: the reports about a courier and his own reports, for his partner page. */
export async function getPartnerReports(actor: UserActor, input: unknown) {
  const { partnerId } = partnerReportsStaffInput.parse(input);
  await requirePermission(READ_CASE, { write: false });
  return runAs(actor, async (ctx) => {
    const cases = await repo.findPartnerCases(ctx, partnerId);
    const flagged = (await repo.courierFlagStats(ctx, [partnerId]))[0]?.upheld_30d ?? 0;
    return {
      partnerId,
      upheld30d: flagged,
      flagged: courierFlagged(flagged),
      about: cases
        .filter((row) => row.kind === 'ABOUT_COURIER')
        .map((row) => ({
          caseId: row.id,
          number: Number(row.number),
          at: row.sentAt.toISOString(),
          category: row.reasons[0] ?? 'OTHER',
          outcome: row.decision?.outcome ?? null,
          action: row.decision?.reportAction ?? null,
          byName: row.decision?.staff?.staffName ?? null,
        })),
      from: cases
        .filter((row) => row.kind === 'FROM_COURIER')
        .map((row) => ({
          caseId: row.id,
          number: Number(row.number),
          at: row.sentAt.toISOString(),
          kind: row.reasons[0] ?? 'other',
          status: row.status,
        })),
    };
  });
}

export interface TimelineCase {
  number: number;
  /** A rejection's reason words (or the staff's own message for "other"). */
  reason: string | null;
  /** Who decided: a staff name and role, or "Foodz demo support". */
  decidedBy: { name: string; role: string } | null;
}

/**
 * F10 (Q7.2): what the staff timeline names for the cases its entries point at. The caller's
 * own reading rights apply: a case it can't read is left out.
 */
export async function timelineCases(
  actor: UserActor,
  caseIds: readonly string[],
): Promise<Map<string, TimelineCase>> {
  if (caseIds.length === 0) return new Map();
  const rows = await runAs(actor, (ctx) => repo.findTimelineCases(ctx, [...new Set(caseIds)]));
  return new Map(
    rows.map((row) => {
      const code = row.decision?.reasonCode ?? null;
      const reason =
        code === 'other'
          ? (row.decision?.message ?? null)
          : code
            ? (Object.entries(REJECT_WORDS).find(([key]) => key === code)?.[1] ?? null)
            : null;
      const staff = row.decision?.staff;
      const decidedBy = staff
        ? { name: staff.staffName, role: staff.staffRole }
        : row.decision?.byKind === 'demo-bot'
          ? { name: 'Foodz demo support', role: 'support' }
          : null;
      return [row.id, { number: Number(row.number), reason, decidedBy }];
    }),
  );
}

/** F5's order detail, Support section (A76, A77.2, A78.1): cases, credit and what may be done. */
export async function getOrderSupport(actor: UserActor, orderId: string, now = new Date()) {
  const rows = await runAs(actor, (ctx) => repo.findOrderSupport(ctx, orderId));
  if (!rows) return null;
  const clock = await storeClock(now);
  const open = rows.cases.find(
    (row) =>
      row.kind === 'REFUND' && ['SENT', 'IN_REVIEW', 'NEEDS_INFO', 'ON_HOLD'].includes(row.status),
  );
  const retrying = rows.refunds.some(
    (row) => row.kind === 'auto-retry' && row.status === 'PENDING',
  );
  return {
    cases: rows.cases.map((row) => ({
      caseId: row.id,
      number: Number(row.number),
      kind: row.kind,
      status: row.status,
    })),
    creditedCents: rows.order.creditedCents,
    // A78.2: the credits issued on this order, for ADMIN's "Remove credit" (last 4 only).
    customerName: rows.order.user.name,
    credits: rows.credits.map((credit) => creditView(credit, clock.now, clock.timeZone)),
    fromRequestsCents: rows.refunds
      .filter((row) => row.kind === 'case' && row.status === 'SUCCEEDED')
      .reduce((sum, row) => sum + row.amountCents, 0),
    actions: {
      refundPart: rows.order.status === 'DELIVERED' && !open,
      refundPartWhyNot: open ? 'The customer already has a request open. Decide it instead.' : null,
      openCaseId: open?.id ?? null,
      retryAutoRefund:
        rows.order.autoRefundReason !== null &&
        rows.order.paymentMethod === 'CARD' &&
        rows.order.paymentStatus !== 'REFUNDED' &&
        !retrying,
    },
  };
}
