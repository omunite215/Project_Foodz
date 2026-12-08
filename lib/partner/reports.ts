import { z } from 'zod';
import {
  INCIDENT_KINDS,
  type IncidentKind,
  type PartnerNoticeRow,
  type PartnerReportDetail,
  type PartnerReportRow,
} from '@/server/modules/support/schema';

/*
 * The partner app's F10 calls (contract §5.3): send a report about one of his deliveries, read
 * his reports, one report with its photo links, and his notices. Same-origin, never cached.
 */

export type ReportOutcome =
  | { kind: 'sent'; urgent: boolean }
  | { kind: 'offline' }
  | { kind: 'limit' }
  | { kind: 'demo' }
  | { kind: 'closed' }
  | { kind: 'failed'; message: string };

async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
  try {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(method === 'POST'
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }
        : {}),
    });
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    return { status: response.status, body: parsed };
  } catch {
    return null;
  }
}

const field = (body: unknown, key: string): unknown =>
  typeof body === 'object' && body !== null ? Reflect.get(body, key) : undefined;
const errorOf = (body: unknown) => {
  const code = field(body, 'code');
  const message = field(body, 'message');
  return {
    code: typeof code === 'string' ? code : '',
    message: typeof message === 'string' ? message : '',
  };
};

export async function sendReport(input: {
  deliveryId: string;
  kind: IncidentKind;
  note?: string;
  uploadIds: string[];
  idempotencyKey: string;
}): Promise<ReportOutcome> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { kind: 'offline' };
  const answer = await call('POST', '/api/v1/partner/reports', input);
  if (!answer || answer.status >= 500) return { kind: 'offline' };
  if (answer.status === 200 || answer.status === 201) {
    return { kind: 'sent', urgent: field(answer.body, 'urgent') === true };
  }
  if (answer.status === 429) return { kind: 'limit' };
  const error = errorOf(answer.body);
  if (error.code === 'DEMO_READ_ONLY' || error.code === 'DEMO') return { kind: 'demo' };
  if (error.code === 'HELP_WINDOW_CLOSED') return { kind: 'closed' };
  return { kind: 'failed', message: error.message || 'Something went wrong. Please try again.' };
}

const reportRow = z.object({
  id: z.string(),
  kind: z.enum(INCIDENT_KINDS),
  kindWords: z.string(),
  at: z.string(),
  orderNumber: z.string(),
  status: z.enum(['sent', 'in-review', 'closed']),
  statusWords: z.string(),
  note: z.string().nullable(),
  photoCount: z.number(),
  reply: z.object({ text: z.string(), at: z.string() }).nullable(),
  practice: z.boolean(),
});
const noticeRow = z.object({
  id: z.string(),
  weekOfWords: z.string(),
  kindWords: z.string(),
  message: z.string(),
  practice: z.boolean(),
});
const reportsAnswer = z.object({ rows: z.array(reportRow) });
const reportDetail = reportRow.extend({
  photos: z.array(
    z.object({
      uploadId: z.string(),
      status: z.enum(['checking', 'ready', 'refused', 'deleted']),
      url: z.string().nullable(),
      expiresAt: z.string().nullable(),
    }),
  ),
});
const noticesAnswer = z.object({ rows: z.array(noticeRow) });

async function read<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const answer = await call('GET', path);
  if (!answer || answer.status !== 200) return null;
  const parsed = schema.safeParse(answer.body);
  return parsed.success ? parsed.data : null;
}

export const listReports = (deliveryId?: string): Promise<{ rows: PartnerReportRow[] } | null> =>
  read(
    deliveryId
      ? `/api/v1/partner/reports?deliveryId=${encodeURIComponent(deliveryId)}`
      : '/api/v1/partner/reports',
    reportsAnswer,
  );
export const listNotices = (): Promise<{ rows: PartnerNoticeRow[] } | null> =>
  read('/api/v1/partner/notices', noticesAnswer);

/** One of his reports with fresh 5-minute links to his own photos (P68); null if unreadable. */
export const getReport = (reportId: string): Promise<PartnerReportDetail | null> =>
  read(`/api/v1/partner/reports/${encodeURIComponent(reportId)}`, reportDetail);
