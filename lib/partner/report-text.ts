import type { IncidentKind, PartnerReportRow } from '@/server/modules/support/schema';

/*
 * The courier's F10 words (design 2.1 to 2.10): the urgent step's status lines, the details
 * step, the history kinds, his reports' chips and the notices. A customer is "the customer" in
 * history, reports and notices; staff are always "Foodz support".
 */

/** Riley's practice reports name no real delivery; the server refuses them as the demo (P72.1). */
export const PRACTICE_DELIVERY_ID = '00000000-0000-7000-8000-000000000000';

export const REPORT_WORDS = {
  /** P68: his own photos open from Your reports. */
  seePhotos: (count: number) => (count === 1 ? 'See your photo' : `See your ${count} photos`),
  photosChecking: 'Your photos are still being checked. Try again in a minute.',
  photosFailed: "We couldn't open your photos. Try again.",
  told: 'Foodz support has been told and will call you.',
  /** P67.2: an urgent report that can't be sent says so; never "sent" without the server. */
  urgentFailed: "We couldn't send this. Call 911 if anyone is hurt, then call Foodz Kitchen on",
  /** P67.3: the screen's line while a held urgent report waits for signal. */
  waitingToSend:
    "Stay safe. Your report is waiting to send. We'll send it as soon as you have signal.",
  savedOffline: "Saved. We'll send it as soon as you're back online.",
  sentLine: 'Sent. Foodz support will look at it.',
  noteRequired: 'Tell Foodz what happened.',
  limit: "You've sent a lot of reports today. Call Foodz Kitchen.",
  demo: "Reports aren't sent in the demo.",
  olderCall: 'To report something older, call Foodz Kitchen.',
  practiceReports: "Practice data. These aren't real reports.",
  practiceNotice: "Practice data. This isn't a real notice.",
  emptyReports:
    'If something goes wrong on a delivery, tap Problem with this delivery. Your reports show up here.',
  intro: "Reports you've sent about your deliveries, and what Foodz did.",
} as const;

/** The history sheet's kinds (design 2.6): no urgent kinds afterwards; cash rows on cash orders. */
export function historyGroups(cash: boolean): { title: string; kinds: IncidentKind[] }[] {
  return [
    { title: 'At the kitchen', kinds: ['food-not-ready', 'food-damaged', 'items-missing'] },
    {
      title: 'The customer',
      kinds: ['customer-rude', ...(cash ? (['cash-not-paid'] as const) : [])],
    },
    { title: 'The trip', kinds: ['address', 'address-unsafe', 'vehicle'] },
    { title: '', kinds: ['other'] },
  ];
}

const HISTORY_LABELS: Partial<Record<IncidentKind, string>> = {
  'food-not-ready': 'Waited too long for the food',
  'food-damaged': 'Food or packaging was damaged',
  'items-missing': 'Items were missing',
  'customer-rude': 'Customer was rude or threatening',
  'cash-not-paid': "Customer didn't pay the cash",
  address: 'Address was wrong or hard to find',
  'address-unsafe': 'Address felt unsafe',
  vehicle: 'My vehicle broke down',
  other: 'Something else',
};
export const historyLabel = (kind: IncidentKind) => HISTORY_LABELS[kind] ?? kind;

/** The chip beside a report (design 2.7); "Being looked at" is named by the story's sentence. */
export function statusChip(status: PartnerReportRow['status']): { label: string; name: string } {
  if (status === 'in-review')
    return { label: 'Being looked at', name: 'Foodz support is looking at it' };
  if (status === 'closed') return { label: 'Closed', name: 'Closed' };
  return { label: 'Sent', name: 'Sent' };
}

/** "1 open · 3 closed" / "No reports yet" for the Profile row (design 2.7). */
export function reportsSummary(rows: readonly Pick<PartnerReportRow, 'status'>[] | null): string {
  if (!rows || rows.length === 0) return 'No reports yet';
  const closed = rows.filter((row) => row.status === 'closed').length;
  const open = rows.length - closed;
  return [open > 0 ? `${open} open` : null, closed > 0 ? `${closed} closed` : null]
    .filter(Boolean)
    .join(' · ');
}

export const noticesSummary = (count: number | null) =>
  !count ? 'No notices' : count === 1 ? '1 notice' : `${count} notices`;

/** "Fri, Nov 20 · Order S3007". */
export function reportLine(at: string, orderNumber: string, timeZone: string): string {
  const day = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone,
  }).format(new Date(at));
  return `${day} · Order ${orderNumber}`;
}

/** "Foodz support · Fri, Nov 20, 9:10 pm". */
export function replyLine(at: string, timeZone: string): string {
  const when = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  })
    .format(new Date(at))
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
  return `Foodz support · ${when}`;
}

/**
 * Support's notices in one line while he holds an order (acceptance U5), so the counter card and
 * the code keep their place: "An update from Foodz support." / "3 updates from Foodz support."
 */
export const supportNoticesLine = (count: number) =>
  count === 1 ? 'An update from Foodz support.' : `${count} updates from Foodz support.`;
