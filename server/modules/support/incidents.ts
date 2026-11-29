import 'server-only';
import { enforceRateLimit } from '@/server/security/rate-limit';
import { v7 as uuidv7 } from 'uuid';
import { isStaff } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { runAs, runAsSystem } from '@/server/db/context';
import { AppError, demoReadOnly, invalidInput, notFound } from '@/server/errors';
import { presignDownload } from '@/server/storage/s3';
import { newClock, storeClock } from './clock';
import { runSupportEffects } from './effects';
import * as repo from './repo';
import { supportTimings } from './rules';
import {
  AUTO_CASE_KINDS,
  INCIDENT_KINDS,
  type IncidentKind,
  type PartnerNoticeRow,
  type PartnerReportDetail,
  type PartnerReportResult,
  type PartnerReportRow,
  partnerReportInput,
  partnerReportParams,
  partnerReportsQuery,
  type PhotoLink,
  URGENT_INCIDENT_KINDS,
} from './schema';
import {
  INCIDENT_WORDS,
  NOTICE_RULES_WORDS,
  REPORT_STATUS_WORDS,
  WARNING_KIND_WORDS,
  weekOfWords,
} from './text';

/*
 * Couriers' reports (contract §5, P65–P72): sending one from the delivery or the history, his own
 * list and its replies, and Notices from Foodz (warnings without the customer). Staff accounts,
 * customers and suspended partners are refused as F6–F9's partner routes refuse them; the demo
 * partner sees practice rows and sends nothing.
 */

const LINK_SECONDS = 300;
const notApproved = () =>
  new AppError('NOT_APPROVED', 'Your partner account is not approved to deliver.', 403);
const suspended = () =>
  new AppError('PARTNER_SUSPENDED', 'Your partner account is suspended.', 403);
const asKind = (value: string): IncidentKind =>
  INCIDENT_KINDS.find((kind) => kind === value) ?? 'other';

async function partnerSelf(actor: UserActor, write: boolean) {
  if (isStaff(actor.role))
    throw new AppError('NOT_A_CUSTOMER', "Staff accounts can't use the partner app.", 403);
  if (actor.role !== 'partner') throw notApproved();
  const partner = await runAs(actor, (ctx) => repo.findOwnPartner(ctx, actor.userId));
  if (!partner) throw notApproved();
  if (partner.status === 'SUSPENDED') throw suspended();
  if (partner.status !== 'APPROVED') throw notApproved();
  if (write && partner.user.isDemo) throw demoReadOnly("Reports aren't sent in the demo.");
  return { partnerId: partner.id, practice: partner.user.isDemo };
}

/** The payload a new FROM_COURIER case carries: its clock (Q2.1) and reasons. */
export async function incidentPayload(kind: IncidentKind, key: string, now = new Date()) {
  const clock = await storeClock(now);
  const due = newClock({ kind: 'FROM_COURIER', incident: kind }, clock);
  return {
    key,
    paidWith: 'card',
    urgent: due.urgent,
    dueMinutes: due.minutes,
    amberMinutes: due.amberMinutes,
    dueAt: due.dueAt.toISOString(),
    reasons: [kind],
  };
}

export const isAutoCaseKind = (kind: string) => AUTO_CASE_KINDS.includes(kind);

/** The incident kind of a problem step, when it opens a case (P65.3). */
export const autoCaseKindOf = (kind: string): IncidentKind | null =>
  isAutoCaseKind(kind) ? (INCIDENT_KINDS.find((value) => value === kind) ?? null) : null;

/** After an incident was opened: pings, and the urgent banner for accidents and danger. */
export async function announceIncident(
  caseId: string,
  kind: string,
  partnerId: string,
  orderId: string,
  pool: string,
) {
  const urgent = URGENT_INCIDENT_KINDS.some((value) => value === kind);
  await runSupportEffects([
    {
      kind: 'announce',
      ping: {
        caseId,
        kind: 'FROM_COURIER',
        urgent,
        pool,
        orderId,
        partnerId,
        customerVisible: false,
      },
    },
    { kind: 'filed', caseId, caseKind: 'FROM_COURIER', urgent, pool },
  ]);
}

/** P65.3, P66: "Send" on the details step, or a report from the history. */
export async function fileIncident(
  actor: UserActor,
  body: unknown,
  now = new Date(),
): Promise<PartnerReportResult> {
  const self = await partnerSelf(actor, true);
  const parsed = partnerReportInput.parse(body);
  // P67.2: the details of an accident or safety report never meet the daily report limit.
  await enforceRateLimit(
    URGENT_INCIDENT_KINDS.some((value) => value === parsed.kind)
      ? 'partner.report-urgent'
      : 'partner.report',
    `user:${actor.userId}`,
  );
  const payload = await incidentPayload(parsed.kind, parsed.idempotencyKey, now);
  let outcome: repo.Outcome;
  try {
    outcome = await runAs(actor, (ctx) =>
      repo.fileIncident(ctx, {
        deliveryId: parsed.deliveryId,
        key: parsed.idempotencyKey,
        kind: parsed.kind,
        note: parsed.note ?? null,
        uploadIds: parsed.uploadIds,
        windowDays: supportTimings().courierWindowDays,
        payload,
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.message.includes('bad-uploads')) {
      throw invalidInput('Check the photos.', {
        uploadIds: ['These photos can no longer be attached. Add them again.'],
      });
    }
    throw error;
  }
  const caseId = repo.outcomeText(outcome.caseId);
  switch (outcome.outcome) {
    case 'filed':
    case 'details-added':
    case 'replayed':
      break;
    case 'window-closed':
      throw new AppError(
        'HELP_WINDOW_CLOSED',
        'To report something older, call Foodz Kitchen.',
        409,
        {
          details: {
            kind: 'partner-report',
            closedAt: repo.outcomeText(outcome.closedAt),
            words: 'To report something older, call Foodz Kitchen.',
          },
        },
      );
    case 'not-offered':
      throw invalidInput("This kind of report doesn't fit this delivery.", {
        kind: ["This kind of report doesn't fit this delivery."],
      });
    default:
      // B2: one sentence for a delivery that isn't his or doesn't exist.
      throw notFound('That delivery');
  }
  const urgent = outcome.urgent === true;
  if (outcome.outcome !== 'replayed') {
    const facts = await runAsSystem('incident ping', (ctx) => repo.findCaseNotice(ctx, caseId));
    if (facts)
      await announceIncident(caseId, parsed.kind, self.partnerId, facts.orderId, facts.pool);
  }
  const status = await runAs(actor, (ctx) => repo.findCaseOwner(ctx, caseId));
  return {
    id: caseId,
    urgent,
    told: urgent,
    status:
      status?.status === 'CLOSED'
        ? 'closed'
        : status?.status === 'IN_REVIEW'
          ? 'in-review'
          : 'sent',
    replayed: outcome.outcome === 'replayed',
  };
}

const PRACTICE_ROWS = (now: Date): PartnerReportRow[] => [
  {
    id: '00000000-0000-7000-8000-000000000101',
    kind: 'food-not-ready',
    kindWords: INCIDENT_WORDS['food-not-ready'],
    at: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
    orderNumber: 'D-204',
    status: 'closed',
    statusWords: REPORT_STATUS_WORDS.closed,
    note: 'Waited 20 minutes at the counter.',
    photoCount: 0,
    reply: {
      text: "Thanks, Riley. We've added $3.00 for the wait.",
      at: new Date(now.getTime() - 86_400_000).toISOString(),
    },
    practice: true,
  },
  {
    id: '00000000-0000-7000-8000-000000000102',
    kind: 'address',
    kindWords: INCIDENT_WORDS.address,
    at: new Date(now.getTime() - 3_600_000).toISOString(),
    orderNumber: 'D-207',
    status: 'sent',
    statusWords: REPORT_STATUS_WORDS.sent,
    note: null,
    photoCount: 0,
    reply: null,
    practice: true,
  },
];

function rowOf(
  incident: Awaited<ReturnType<typeof repo.findOwnIncidents>>[number],
  numbers: Map<string, string>,
): PartnerReportRow {
  const caseStatus = incident.supportCase.status;
  const status =
    caseStatus === 'CLOSED' ? 'closed' : incident.supportCase.reviewedAt ? 'in-review' : 'sent';
  const decision = incident.supportCase.decision;
  return {
    id: incident.caseId,
    kind: asKind(incident.kind),
    kindWords: INCIDENT_WORDS[asKind(incident.kind)],
    at: incident.createdAt.toISOString(),
    orderNumber: numbers.get(incident.orderId) ?? '',
    status,
    statusWords: REPORT_STATUS_WORDS[status],
    note: incident.note,
    photoCount: incident.supportCase.photoCount,
    reply: decision?.message
      ? { text: decision.message, at: decision.decidedAt.toISOString() }
      : null,
    practice: false,
  };
}

/** P68.1: his own reports, newest first (another partner's never: row-level security). */
export async function listMyReports(
  actor: UserActor,
  query: unknown,
  now = new Date(),
): Promise<{ rows: PartnerReportRow[] }> {
  const self = await partnerSelf(actor, false);
  const { deliveryId } = partnerReportsQuery.parse(query ?? {});
  if (self.practice) return { rows: PRACTICE_ROWS(now) };
  const incidents = await runAs(actor, (ctx) =>
    repo.findOwnIncidents(ctx, self.partnerId, deliveryId ?? null),
  );
  const numbers = await runAsSystem('report order numbers', (ctx) =>
    repo.orderNumbers(
      ctx,
      incidents.map((incident) => incident.orderId),
    ),
  );
  return { rows: incidents.map((incident) => rowOf(incident, numbers)) };
}

/** One of his reports, with his own photos through 5-minute links (lead decision). */
export async function getMyReport(
  actor: UserActor,
  params: unknown,
  now = new Date(),
): Promise<PartnerReportDetail> {
  const self = await partnerSelf(actor, false);
  const { reportId } = partnerReportParams.parse(params);
  if (self.practice) {
    const row = PRACTICE_ROWS(now).find((candidate) => candidate.id === reportId);
    if (!row) throw notFound('That report');
    return { ...row, photos: [] };
  }
  const incidents = await runAs(actor, (ctx) => repo.findOwnIncidents(ctx, self.partnerId, null));
  const incident = incidents.find((candidate) => candidate.caseId === reportId);
  if (!incident) throw notFound('That report');
  const numbers = await runAsSystem('report order numbers', (ctx) =>
    repo.orderNumbers(ctx, [incident.orderId]),
  );
  const uploadIds = incident.supportCase.photos.flatMap((photo) =>
    photo.uploadId && !photo.deletedAt ? [photo.uploadId] : [],
  );
  const uploads =
    uploadIds.length > 0 ? await runAs(actor, (ctx) => repo.findOwnUploads(ctx, uploadIds)) : [];
  const photos: PhotoLink[] = await Promise.all(
    incident.supportCase.photos.flatMap((photo) => {
      const upload = uploads.find((candidate) => candidate.id === photo.uploadId);
      if (!photo.uploadId) return [];
      const uploadId = photo.uploadId;
      return [
        (async (): Promise<PhotoLink> =>
          upload?.status === 'READY' && !photo.deletedAt
            ? {
                uploadId,
                status: 'ready',
                url: await presignDownload('PRIVATE', upload.key, LINK_SECONDS),
                expiresAt: new Date(Date.now() + LINK_SECONDS * 1000).toISOString(),
              }
            : {
                uploadId,
                status: photo.deletedAt ? 'deleted' : 'checking',
                url: null,
                expiresAt: null,
              })(),
      ];
    }),
  );
  return { ...rowOf(incident, numbers), photos };
}

/** P69: Notices from Foodz for 12 months: the kind, staff's message and the week. */
export async function listMyNotices(
  actor: UserActor,
  now = new Date(),
): Promise<{ rows: PartnerNoticeRow[]; rulesWords: string[] }> {
  const self = await partnerSelf(actor, false);
  if (self.practice) {
    return {
      rows: [
        {
          id: '00000000-0000-7000-8000-000000000201',
          weekOfWords: 'week of Nov 16',
          kindWords: WARNING_KIND_WORDS.UNSAFE_DRIVING,
          message: 'Practice data: keep to the road and the traffic rules.',
          practice: true,
        },
      ],
      rulesWords: NOTICE_RULES_WORDS,
    };
  }
  const since = new Date(now.getTime() - 365 * 86_400_000);
  const warnings = await runAs(actor, (ctx) => repo.findOwnWarnings(ctx, self.partnerId, since));
  return {
    rows: warnings.map((warning) => ({
      id: warning.id,
      weekOfWords: weekOfWords(warning.weekOf),
      kindWords: WARNING_KIND_WORDS[warning.category],
      message: warning.message,
      practice: false,
    })),
    rulesWords: NOTICE_RULES_WORDS,
  };
}

/** F9's delivery sheet (P66): his reports on one delivery and until when he may send one. */
export async function reportsForDelivery(actor: UserActor, deliveryId: string, now = new Date()) {
  const { rows } = await listMyReports(actor, { deliveryId }, now);
  const end = await runAsSystem('report window', (ctx) => repo.findDeliveryEnd(ctx, deliveryId));
  const windowEnds = end?.endedAt
    ? new Date(end.endedAt.getTime() + supportTimings().courierWindowDays * 86_400_000)
    : null;
  return {
    reports: rows.map((row) => ({ id: row.id, kind: row.kind, status: row.status })),
    reportWindowEndsAt: windowEnds?.toISOString() ?? null,
  };
}

export const newIncidentKey = () => uuidv7();
