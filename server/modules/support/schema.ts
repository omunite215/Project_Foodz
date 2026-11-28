import { z } from 'zod';
import { stepUpInput } from '@/server/modules/staff/schema';

/*
 * F10's support (contract §1–§7): cases, refund requests and store credit, reports about and
 * from couriers, the staff queue and its decisions. Every amount is integer cents; every figure
 * comes from the server. Inputs are strict: the session decides who is asking.
 */

// ------------------------------------------------------------------ kinds and states

export const CASE_KINDS = ['REFUND', 'ORDER_HELP', 'ABOUT_COURIER', 'FROM_COURIER'] as const;
export type CaseKind = (typeof CASE_KINDS)[number];

export const CASE_STATUSES = [
  'SENT',
  'IN_REVIEW',
  'NEEDS_INFO',
  'ON_HOLD',
  'APPROVED',
  'PART_APPROVED',
  'REJECTED',
  'UPHELD',
  'DISMISSED',
  'CLOSED',
  'CLOSED_NO_REPLY',
  'WITHDRAWN',
] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const OPEN_STATUSES: readonly CaseStatus[] = ['SENT', 'IN_REVIEW'];
export const CLOSED_STATUSES: readonly CaseStatus[] = [
  'APPROVED',
  'PART_APPROVED',
  'REJECTED',
  'UPHELD',
  'DISMISSED',
  'CLOSED',
  'CLOSED_NO_REPLY',
  'WITHDRAWN',
];

export const DISH_PROBLEMS = ['missing', 'wrong', 'damaged', 'cold', 'other'] as const;
export type DishProblem = (typeof DISH_PROBLEMS)[number];
export const REQUEST_KINDS = ['food', 'late', 'never-arrived'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number] | 'phone';

export const REPORT_CATEGORIES = [
  'LATE',
  'RUDE',
  'UNSAFE_DRIVING',
  'FOOD_TAMPERED',
  'EXTRA_MONEY',
  'OTHER',
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];
/** Q2.1: these are due in 2 open hours, the rest in 8. */
export const SERIOUS_CATEGORIES: readonly ReportCategory[] = [
  'UNSAFE_DRIVING',
  'FOOD_TAMPERED',
  'EXTRA_MONEY',
];

export const CANCEL_ASK_REASONS = ['mistake', 'too-long', 'change', 'other'] as const;
export type CancelAskReason = (typeof CANCEL_ASK_REASONS)[number];

export const INCIDENT_KINDS = [
  'accident',
  'unsafe',
  'vehicle',
  'food-not-ready',
  'food-damaged',
  'items-missing',
  'customer-rude',
  'cash-not-paid',
  'address',
  'refused',
  'address-unsafe',
  'other',
] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];
export const URGENT_INCIDENT_KINDS: readonly IncidentKind[] = ['accident', 'unsafe'];
/** P65.3: these open a case from the problem sheet even without details. */
export const AUTO_CASE_KINDS: readonly string[] = [
  'accident',
  'unsafe',
  'food-damaged',
  'items-missing',
  'cash-not-paid',
];

export const REJECT_REASONS = [
  'photos-show-as-ordered',
  'order-was-complete',
  'already-refunded',
  'not-refundable',
  'other',
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];
export const APPROVE_PRESETS = ['missing', 'cold', 'late'] as const;
export const ADDED_REASONS = ['late', 'courier', 'dish-problem', 'goodwill'] as const;
export const DISMISS_REASONS = [
  'not-supported',
  'not-about-courier',
  'duplicate',
  'other',
] as const;
export const CLOSE_PRESETS = ['noted', 'pay-added', 'spoke-to-customer', 'told-kitchen'] as const;
export const CANT_CANCEL_REASONS = ['almost-finished', 'on-its-way', 'other'] as const;
export const REMOVE_CREDIT_REASONS = [
  'given-by-mistake',
  'replaced-by-card-refund',
  'other',
] as const;

export const SUPPORT_LIMITS = {
  noteMax: 1_000,
  gotInsteadMax: 100,
  messageMax: 500,
  cancelNoteMax: 300,
  reportMin: 10,
  reportMax: 1_000,
  incidentNoteMax: 500,
  warningMax: 300,
  staffTextMax: 500,
  photosPerSend: 3,
  photosPerCase: 9,
  /** U9: SUPPORT approves up to $100.00 a case. */
  supportCapCents: 10_000,
  /** A82.4: money actions per staff member per hour. */
  moneyAlertAt: 21,
  moneyStopAt: 61,
  /** A71.3: a holder untouched this long is idle. */
  idleMinutes: 60,
  pageSize: 50,
} as const;

// ------------------------------------------------------------------ text

/** Q8.1: CRLF to LF, control characters other than LF removed, trimmed; "" is no text. */
export function cleanSupportText(value: string): string | undefined {
  const lines = value.replaceAll('\r\n', '\n');
  // oxlint-disable-next-line no-control-regex -- removing control characters is the point
  const cleaned = lines.replaceAll(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ');
  const trimmed = cleaned.trim();
  return trimmed === '' ? undefined : trimmed;
}

export const plainText = (max: number) =>
  z
    .string()
    .max(max * 4)
    .transform((value) => cleanSupportText(value))
    .pipe(z.string().max(max).optional());

const requiredText = (min: number, max: number, message: string) =>
  z
    .string()
    .max(max * 4)
    .transform((value) => cleanSupportText(value) ?? '')
    .pipe(z.string().min(min, message).max(max));

export const SUPPORT_FIELD_ERRORS = {
  otherNote: (dish: string) => `Tell us what was wrong with ${dish}.`,
  report: 'Tell us what happened (at least 10 characters).',
  demo: 'Notes and photos are turned off in the demo.',
  question: 'Write a question of at least 10 characters.',
  rejectOther: 'Write a message of 10 to 500 characters.',
  rejectReason: 'Choose a reason the customer will see.',
  warning: 'Write a message for the courier.',
  closeMessage: 'Write a message for the courier.',
  creditNote: 'Add a staff note about why.',
  staffNote: 'Add a staff note.',
  other: 'Enter an amount up to the figure.',
} as const;

// ------------------------------------------------------------------ customer inputs (§4.4)

const key = z.uuid();
const uploads = z.array(z.uuid()).max(3).default([]);
const dish = z
  .object({
    orderItemId: z.uuid(),
    count: z.int().min(1).max(20),
    problem: z.enum(DISH_PROBLEMS),
    gotInstead: plainText(100).optional(),
  })
  .strict();

export const helpQuoteInput = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('food'), orderId: z.uuid(), dishes: z.array(dish).min(1).max(25) })
    .strict(),
  z.object({ kind: z.literal('late'), orderId: z.uuid() }).strict(),
  z
    .object({
      kind: z.literal('never-arrived'),
      orderId: z.uuid(),
      paidCourier: z.boolean().optional(),
    })
    .strict(),
]);
export type HelpQuoteInput = z.input<typeof helpQuoteInput>;

const filing = { idempotencyKey: key, note: plainText(1_000).optional(), uploadIds: uploads };
export const requestHelpInput = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('food'),
        orderId: z.uuid(),
        dishes: z.array(dish).min(1).max(25),
        ...filing,
      })
      .strict(),
    z.object({ kind: z.literal('late'), orderId: z.uuid(), ...filing }).strict(),
    z
      .object({
        kind: z.literal('never-arrived'),
        orderId: z.uuid(),
        paidCourier: z.boolean().optional(),
        idempotencyKey: key,
        note: plainText(1_000).optional(),
      })
      .strict(),
  ])
  .superRefine((value, ctx) => {
    if (value.kind !== 'food') return;
    const ids = value.dishes.map((line) => line.orderItemId);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', path: ['dishes'], message: 'Each dish once.' });
    }
    value.dishes.forEach((line, index) => {
      if (line.gotInstead !== undefined && line.problem !== 'wrong') {
        ctx.addIssue({
          code: 'custom',
          path: ['dishes', index, 'gotInstead'],
          message: 'Only for a wrong dish.',
        });
      }
    });
  });
export type RequestHelpInput = z.input<typeof requestHelpInput>;

export const helpMessageInput = z
  .object({
    caseId: z.uuid(),
    idempotencyKey: key,
    text: plainText(500).optional(),
    uploadIds: uploads,
  })
  .strict()
  .refine((value) => value.text !== undefined || value.uploadIds.length > 0, {
    message: 'Write a message or add a photo.',
    path: ['text'],
  });
export const withdrawHelpInput = z
  .object({ caseId: z.uuid(), expectedVersion: z.int().min(0) })
  .strict();
export const reportCourierInput = z
  .object({
    orderId: z.uuid(),
    idempotencyKey: key,
    category: z.enum(REPORT_CATEGORIES),
    description: requiredText(10, 1_000, SUPPORT_FIELD_ERRORS.report),
    uploadIds: uploads,
  })
  .strict();
export const askToCancelInput = z
  .object({
    orderId: z.uuid(),
    idempotencyKey: key,
    reason: z.enum(CANCEL_ASK_REASONS),
    note: plainText(300).optional(),
  })
  .strict();
export const sayLateInput = z
  .object({ orderId: z.uuid(), idempotencyKey: key, note: plainText(300).optional() })
  .strict();
export const orderHelpInput = z.object({ orderId: z.uuid() }).strict();
export const listCreditsInput = z.object({}).strict();
export const deletionWarningsInput = z.object({}).strict();

/** S8.8: what deleting the account would remove, for the account page's delete dialog. */
export interface DeletionWarnings {
  creditCents: number;
  openRequests: number;
  /** "You have $33.67 of store credit and an open request. Deleting your account removes them." */
  words: string | null;
}

// ------------------------------------------------------------------ partner inputs (§5.3)

export const partnerReportInput = z
  .object({
    deliveryId: z.uuid(),
    kind: z.enum(INCIDENT_KINDS),
    note: plainText(500).optional(),
    uploadIds: uploads,
    idempotencyKey: key,
  })
  .strict();
export const partnerReportsQuery = z.object({ deliveryId: z.uuid().optional() }).strict();
export const partnerReportParams = z.object({ reportId: z.uuid() }).strict();

// ------------------------------------------------------------------ staff inputs (§7.3)

const caseRef = {
  caseId: z.uuid(),
  caseVersion: z.int().min(0),
  takeOver: z.boolean().default(false),
};
export const caseIdInput = z.object({ caseId: z.uuid() }).strict();
export const takeCaseInput = z.object(caseRef).strict();
export const releaseCaseInput = z
  .object({ caseId: z.uuid(), caseVersion: z.int().min(0) })
  .strict();
export const assignCaseInput = z.object({ ...caseRef, assigneeId: z.uuid() }).strict();
export const askAdminInput = z.object({ caseId: z.uuid(), caseVersion: z.int().min(0) }).strict();
export const askCustomerInput = z
  .object({
    ...caseRef,
    question: requiredText(10, 500, SUPPORT_FIELD_ERRORS.question),
    askForPhoto: z.boolean().default(false),
  })
  .strict();
export const replyCaseInput = z
  .object({ ...caseRef, text: requiredText(1, 500, 'Write a message.') })
  .strict();
export const addCaseNoteInput = z
  .object({ caseId: z.uuid(), text: requiredText(1, 500, 'Write a note.') })
  .strict();

const lineChoice = z
  .object({
    lineId: z.uuid(),
    choice: z.enum(['all', 'half', 'none', 'other']),
    otherCents: z.int().min(0).optional(),
  })
  .strict();
const addedLine = z
  .object({
    kind: z.enum(['delivery-fee', 'tip', 'dish']),
    orderItemId: z.uuid().optional(),
    cents: z.int().min(1),
    reason: z.enum(ADDED_REASONS),
  })
  .strict();
const customerMessage = z
  .object({ preset: z.enum(APPROVE_PRESETS).optional(), text: plainText(500).optional() })
  .strict();
const creditInstead = z
  .object({ note: requiredText(1, 500, SUPPORT_FIELD_ERRORS.creditNote) })
  .strict();

export const decideRefundInput = z
  .object({
    ...caseRef,
    idempotencyKey: z.uuid(),
    expectedRefundableCents: z.int().min(0),
    mode: z.enum(['decide', 'nothing-owed']).default('decide'),
    lines: z.array(lineChoice).max(25).default([]),
    added: z.array(addedLine).max(26).default([]),
    creditInstead: creditInstead.optional(),
    message: customerMessage.optional(),
    rejectReason: z.enum(REJECT_REASONS).optional(),
    rejectMessage: plainText(500).optional(),
    staffNote: plainText(500).optional(),
    stepUp: stepUpInput.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    value.lines.forEach((line, index) => {
      if (line.choice === 'other' && line.otherCents === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['lines', index, 'otherCents'],
          message: SUPPORT_FIELD_ERRORS.other,
        });
      }
    });
    if (value.rejectReason === 'other' && (value.rejectMessage?.length ?? 0) < 10) {
      ctx.addIssue({
        code: 'custom',
        path: ['rejectMessage'],
        message: SUPPORT_FIELD_ERRORS.rejectOther,
      });
    }
  });
export type DecideRefundInput = z.input<typeof decideRefundInput>;

export const refundFromOrderInput = z
  .object({
    orderId: z.uuid(),
    idempotencyKey: z.uuid(),
    expectedRefundableCents: z.int().min(0),
    lines: z
      .array(
        z
          .object({
            orderItemId: z.uuid(),
            count: z.int().min(1).max(20),
            problem: z.enum(DISH_PROBLEMS),
            choice: z.enum(['all', 'half', 'other']),
            otherCents: z.int().min(0).optional(),
          })
          .strict(),
      )
      .max(25)
      .default([]),
    added: z.array(addedLine).max(26).default([]),
    message: customerMessage.optional(),
    staffNote: requiredText(1, 500, SUPPORT_FIELD_ERRORS.staffNote),
    creditInstead: creditInstead.optional(),
    stepUp: stepUpInput.optional(),
  })
  .strict();
export type RefundFromOrderInput = z.input<typeof refundFromOrderInput>;

export const retryRefundInput = z
  .object({ caseId: z.uuid(), caseVersion: z.int().min(0), stepUp: stepUpInput.optional() })
  .strict();
export const creditInsteadInput = z
  .object({
    caseId: z.uuid(),
    caseVersion: z.int().min(0),
    note: plainText(500).optional(),
    stepUp: stepUpInput.optional(),
  })
  .strict();
export const retryAutoRefundInput = z
  .object({ orderId: z.uuid(), orderVersion: z.int().min(0), stepUp: stepUpInput.optional() })
  .strict();
export const removeCreditInput = z
  .object({
    couponId: z.uuid(),
    reason: z.enum(REMOVE_CREDIT_REASONS),
    message: plainText(500).optional(),
    stepUp: stepUpInput.optional(),
  })
  .strict()
  .refine((value) => value.reason !== 'other' || (value.message?.length ?? 0) >= 10, {
    path: ['message'],
    message: SUPPORT_FIELD_ERRORS.rejectOther,
  });
export const decideCourierReportInput = z
  .object({
    ...caseRef,
    idempotencyKey: z.uuid(),
    decision: z.enum(['dismiss', 'uphold']),
    dismissReason: z.enum(DISMISS_REASONS).optional(),
    action: z.enum(['warn', 'suspend', 'ban', 'none']).optional(),
    warning: plainText(300).optional(),
    suspend: z
      .object({
        partnerVersion: z.int().min(0),
        reason: requiredText(1, 300, 'Write the reason for the courier.'),
      })
      .strict()
      .optional(),
    /**
     * F11 A92.1: the ban dialog's answer, checked in full by the users module's `banUserInput`
     * (the case's idempotency key covers both).
     */
    ban: z
      .object({
        accountVersion: z.int().min(0),
        previewToken: z.string().regex(/^[0-9a-f]{64}$/),
        reason: plainText(500).optional(),
        staffNote: plainText(500).optional(),
        duration: z.unknown(),
        orderChoices: z.array(z.unknown()).max(20).default([]),
        startAfterDelivery: z.boolean().optional(),
        seen: z.array(z.unknown()).max(30).default([]),
      })
      .strict()
      .optional(),
    staffNote: plainText(500).optional(),
    stepUp: stepUpInput.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.action === 'ban' && !value.ban) {
      ctx.addIssue({ code: 'custom', path: ['ban'], message: 'Choose how long the ban lasts.' });
    }
    if (value.decision === 'dismiss' && !value.dismissReason) {
      ctx.addIssue({ code: 'custom', path: ['dismissReason'], message: 'Choose a reason.' });
    }
    if (value.decision === 'uphold' && !value.action) {
      ctx.addIssue({ code: 'custom', path: ['action'], message: 'Choose what happens next.' });
    }
    if (value.action === 'warn' && !value.warning) {
      ctx.addIssue({ code: 'custom', path: ['warning'], message: SUPPORT_FIELD_ERRORS.warning });
    }
    if (value.action === 'suspend' && !value.suspend) {
      ctx.addIssue({
        code: 'custom',
        path: ['suspend'],
        message: 'Write the reason for the courier.',
      });
    }
  });
export type DecideCourierReportInput = z.input<typeof decideCourierReportInput>;
export const closeIncidentInput = z
  .object({
    ...caseRef,
    idempotencyKey: z.uuid(),
    preset: z.enum(CLOSE_PRESETS).optional(),
    text: plainText(300).optional(),
    pay: z
      .object({
        amount: z.union([z.string().max(20), z.int().min(1)]),
        reason: z.enum(['cancelled-order-pay', 'correction', 'other', 'bonus']),
        expectedLedgerVersion: z.int().min(0),
        idempotencyKey: z.uuid(),
      })
      .strict()
      .optional(),
    staffNote: plainText(500).optional(),
    stepUp: stepUpInput.optional(),
  })
  .strict()
  .refine((value) => value.preset !== undefined || value.text !== undefined, {
    path: ['text'],
    message: SUPPORT_FIELD_ERRORS.closeMessage,
  });
export type CloseIncidentInput = z.input<typeof closeIncidentInput>;
export const answerOrderHelpInput = z
  .object({
    ...caseRef,
    answer: z.enum(['cant-cancel', 'reply-and-close']),
    reason: z.enum(CANT_CANCEL_REASONS).optional(),
    text: plainText(500).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.answer === 'cant-cancel' && !value.reason) {
      ctx.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'Choose a reason the customer will see.',
      });
    }
    if ((value.answer === 'reply-and-close' || value.reason === 'other') && !value.text) {
      ctx.addIssue({ code: 'custom', path: ['text'], message: 'Write a message.' });
    }
  });
export const openRefundDialogInput = z.union([
  z.object({ caseId: z.uuid() }).strict(),
  z.object({ orderId: z.uuid() }).strict(),
]);
export const partnerReportsStaffInput = z.object({ partnerId: z.uuid() }).strict();

export const QUEUE_TABS = ['open', 'mine', 'waiting', 'hold', 'admin', 'closed'] as const;
export type QueueTab = (typeof QUEUE_TABS)[number];
export const QUEUE_KINDS = ['refund', 'order-help', 'about', 'from'] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];
export const QUEUE_KIND_OF: Record<QueueKind, CaseKind> = {
  refund: 'REFUND',
  'order-help': 'ORDER_HELP',
  about: 'ABOUT_COURIER',
  from: 'FROM_COURIER',
};
const isoDate = z.iso.date();
export const supportQueueInput = z
  .object({
    tab: z.enum(QUEUE_TABS).catch('open'),
    kind: z.enum(QUEUE_KINDS).optional().catch(undefined),
    who: z.enum(['me', 'unassigned', 'anyone']).catch('anyone'),
    reason: z.string().max(40).optional().catch(undefined),
    paid: z.enum(['cash', 'card']).optional().catch(undefined),
    flaggedCustomer: z.boolean().catch(false),
    flaggedCourier: z.boolean().catch(false),
    from: isoDate.optional().catch(undefined),
    to: isoDate.optional().catch(undefined),
    q: z
      .string()
      .catch('')
      .transform((value) => value.trim().slice(0, 80)),
    page: z.int().min(1).max(10_000).catch(1),
  })
  .strict();
export type SupportQueueQuery = z.output<typeof supportQueueInput>;

// ------------------------------------------------------------------ DTOs

export interface PhotoLink {
  uploadId: string;
  status: 'checking' | 'ready' | 'refused' | 'deleted';
  url: string | null;
  expiresAt: string | null;
}

export interface DueView {
  tone: 'ok' | 'soon' | 'late' | 'paused' | 'waiting' | 'hold' | 'closed';
  words: string;
  spokenWords: string;
  at: string | null;
}

export type RequestState =
  | 'sent'
  | 'inReview'
  | 'needsInfo'
  | 'onHold'
  | 'approvedCard'
  | 'refunded'
  | 'refundDelayed'
  | 'approvedCredit'
  | 'creditInstead'
  | 'partlyApproved'
  | 'notApproved'
  | 'lookedInto'
  | 'withdrawn'
  | 'closedNoReply'
  | 'closedDisputeLost';

export interface RequestCardDTO {
  caseId: string;
  state: RequestState;
  sentAt: string;
  version: number;
  kind: RequestKind;
  headingWords: string;
  lineWords: string;
  asked: { lineId: string; words: string; figureWords: string }[];
  note: string | null;
  photos: PhotoLink[];
  messages: {
    id: string;
    from: 'you' | 'support';
    at: string;
    text: string | null;
    photos: PhotoLink[];
    isQuestion: boolean;
    askedForPhoto: boolean;
  }[];
  outcome: {
    lines: { words: string; approvedWords: string }[];
    totalWords: string;
    whereWords: string;
    message: string | null;
    credit: { amountWords: string; expiresWords: string } | null;
    refund: { state: 'refunding' | 'refunded' | 'delayed'; at: string | null } | null;
    reasonWords: string | null;
  } | null;
  actions: { reply: boolean; addMessage: boolean; withdraw: boolean; photosLeft: number };
}

export interface OrderHelpCard {
  caseId: string;
  kind: 'cancel' | 'late';
  state: 'sent' | 'answered' | 'closed';
  sentAt: string;
  headingWords: string;
  lineWords: string;
  reply: { text: string; at: string } | null;
  version: number;
}

export interface CourierReportCard {
  caseId: string;
  state: 'sent' | 'reviewed';
  category: ReportCategory;
  categoryWords: string;
  text: string | null;
  photos: PhotoLink[];
  canAskRefund: boolean;
  words: string;
}

export type HelpOffer =
  | 'food'
  | 'late'
  | 'never-arrived'
  | 'courier'
  | 'cancel'
  | 'late-now'
  | 'cancel-self'
  | 'call';

export interface OrderHelpView {
  asOf: string;
  offers: HelpOffer[];
  lateWords: string | null;
  onTimeWords: string | null;
  window: {
    endsAt: string;
    endsWords: string;
    minutesLeft: number | null;
    closed: boolean;
    closedWords: string | null;
  } | null;
  courierWindow: { endsAt: string | null; closed: boolean } | null;
  kitchenClosed: { opensWords: string; words: string } | null;
  disputed: boolean;
  disputeWords: string | null;
  request: RequestCardDTO | null;
  extraRefunds: { cents: number; at: string; words: string }[];
  courierReport: CourierReportCard | null;
  orderHelp: OrderHelpCard[];
  courierFirstName: string | null;
  dishes: {
    orderItemId: string;
    title: string;
    quantity: number;
    priceWords: string;
    imageUrl: string | null;
  }[];
  paidWith: 'cash' | 'card';
  cardWords: string | null;
  store: { phone: string; phoneDisplay: string };
  demo: boolean;
  version: number;
}

export type OrderSummaryHelp = {
  word: 'requested' | 'moreInfo' | 'refunding' | 'refunded' | 'credit' | 'notApproved' | 'onHold';
  cents: number | null;
} | null;

export interface HelpQuote {
  lines: { orderItemId: string | null; words: string; cents: number }[];
  totalCents: number;
  totalWords: string;
  whereWords: string;
  smallWords: string;
}

export interface MyCredits {
  availableCents: number;
  available: {
    id: string;
    cents: number;
    sourceOrderNumber: string | null;
    parent: { cents: number } | null;
    expiresAt: string;
    expiresOnWords: string;
    hold: { orderNumber: string; freesAt: string | null } | null;
  }[];
  past: {
    id: string;
    cents: number;
    state: 'used' | 'expired' | 'removed';
    orderNumber: string | null;
    at: string;
    removedReasonWords: string | null;
  }[];
}

export interface PartnerReportResult {
  id: string;
  urgent: boolean;
  told: boolean;
  status: 'sent' | 'in-review' | 'closed';
  replayed: boolean;
}
export interface PartnerReportRow {
  id: string;
  kind: IncidentKind;
  kindWords: string;
  at: string;
  orderNumber: string;
  status: 'sent' | 'in-review' | 'closed';
  statusWords: string;
  note: string | null;
  photoCount: number;
  reply: { text: string; at: string } | null;
  practice: boolean;
}
export interface PartnerReportDetail extends PartnerReportRow {
  photos: PhotoLink[];
}
export interface PartnerNoticeRow {
  id: string;
  weekOfWords: string;
  kindWords: string;
  message: string;
  practice: boolean;
}

export type QueueFlag =
  | 'frequent-requests'
  | 'high-refunds'
  | 'never-arrived-repeat'
  | 'courier-flagged'
  // F11: the customer's account is banned.
  | 'account-banned';
export interface QueueRow {
  caseId: string;
  number: number;
  kind: CaseKind;
  status: CaseStatus;
  reasonsWords: string;
  urgent: boolean;
  due: DueView;
  orderId: string;
  orderNumber: string;
  fromWords: string;
  askedWords: string | null;
  photoCount: number;
  flags: QueueFlag[];
  holder: { name: string; since: string | null; idle: boolean } | null;
  needsAdmin: boolean;
  customerReplied: boolean;
  refundFailed: { cents: number } | null;
  sentAt: string;
  masked: boolean;
}
export interface SupportQueuePage {
  asOf: string;
  query: SupportQueueQuery;
  rows: QueueRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  counts: Record<QueueTab, number>;
  kindCounts: Record<QueueKind, number>;
  flaggedCouriers: number;
}
export interface SupportBadge {
  count: number;
  urgent: { caseId: string; number: number; words: string; at: string }[];
}

export interface RefundDialogOpening {
  idempotencyKey: string;
  mode: 'case' | 'order';
  caseId: string | null;
  caseVersion: number | null;
  orderId: string;
  refundableNowCents: number;
  paidCents: number;
  route: 'card' | 'credit' | 'sample' | 'demo';
  whereWords: string;
  creditExpiresOnWords: string | null;
  creditInsteadOffered: boolean;
  lines: {
    lineId: string | null;
    orderItemId: string | null;
    title: string;
    problemWords: string;
    countWords: string;
    figureCents: number;
    halfCents: number;
    perCountCents: number[];
  }[];
  addable: {
    deliveryFeeCents: number;
    tipCents: number;
    dishes: { orderItemId: string; title: string; figureCents: number }[];
  };
  capCents: number | null;
  stepUpRequired: boolean;
  nothingOwed: boolean;
  presets: { key: string; words: string }[];
  rejectReasons: { key: string; words: string }[];
  whyNot: string | null;
}

export interface RefundDecisionResult {
  caseId: string;
  status: CaseStatus;
  totalCents: number;
  route: 'card' | 'credit' | 'credit-instead' | 'sample' | 'none';
  credit: { cents: number; expiresOn: string } | null;
  refund: { state: 'pending' | 'sample' } | null;
  version: number;
  replayed: boolean;
  boardNotice: string;
}

export interface CaseActionResult {
  caseId: string;
  version: number;
  status: CaseStatus;
  replayed: boolean;
  boardNotice: string | null;
  /** F11 A92.1: the ban a report decision started, for the toast's Undo. */
  ban?: { banId: string; state: 'ACTIVE' | 'PENDING'; version: number; undoUntil: string };
}

// ------------------------------------------------------------------ refusal details

export interface SupportRefusalDetails {
  HELP_WINDOW_CLOSED: {
    kind: 'refund' | 'courier' | 'partner-report';
    closedAt: string;
    words: string;
  };
  HELP_NOT_OFFERED: { why: string };
  HELP_ALREADY_REQUESTED: { caseId: string };
  ORDER_DISPUTED: { words: string };
  CASE_CHANGED: {
    caseId: string;
    version: number;
    status: string;
    words: string;
    closeOnly: boolean;
  };
  CASE_HELD: { holderName: string; since: string | null; idle: boolean };
  MONEY_CHANGED: { refundableNowCents: number; words: string };
  LIMIT_SUPPORT_REFUND: { capCents: number; totalCents: number };
  CREDIT_NOT_REMOVABLE: { state: 'held' | 'used' | 'expired' | 'removed' };
}
