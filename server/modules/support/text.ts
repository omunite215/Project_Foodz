import { formatPrice } from '@/lib/format';
import { firstNameOf, shortName } from '@/server/modules/delivery/text';
import type { CardState, DueTone, MoneyRoute } from './rules';
import type {
  CaseKind,
  DishProblem,
  IncidentKind,
  OrderSummaryHelp,
  QueueFlag,
  RejectReason,
  ReportCategory,
} from './schema';

/*
 * Every word F10's screens take from the server (contract §4–§7, design copy). Pure functions
 * only. Customers read "Foodz support" and never a staff name; couriers never read a customer's.
 */

// ------------------------------------------------------------------ dates and times

/** "7:46 pm". */
export function clockWords(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${get('hour')}:${get('minute')} ${get('dayPeriod').toLowerCase()}`;
}

/** "Nov 20, 2027". */
export const dateWords = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(at);

/** "Nov 21". */
export const dayWords = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(at);

const storeDay = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);

/** The store date a credit expires on: the day before its exclusive end. */
export const expiresOnWords = (endsAt: Date, timeZone: string) =>
  dateWords(new Date(endsAt.getTime() - 1), timeZone);

/** "45 min", "1 h 40 min", "1 h 05 min" (F9 0). */
export function durationWords(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${String(minutes % 60).padStart(2, '0')} min`;
}

export function durationSpoken(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const h = hours > 0 ? `${hours} hour${hours === 1 ? '' : 's'}` : '';
  const m = rest > 0 || hours === 0 ? `${rest} minute${rest === 1 ? '' : 's'}` : '';
  return [h, m].filter(Boolean).join(' ');
}

// ------------------------------------------------------------------ due timers (design 0)

export function dueWords(
  state: { tone: DueTone; minutes: number },
  facts: {
    opensWords: string | null;
    askedAt: Date | null;
    closedAt: Date | null;
    now: Date;
    timeZone: string;
  },
): { words: string; spokenWords: string } {
  switch (state.tone) {
    case 'late':
      if (state.minutes < 1) return { words: 'Due now', spokenWords: 'Due now' };
      return {
        words: `Overdue ${durationWords(state.minutes)}`,
        spokenWords: `Overdue by ${durationSpoken(state.minutes)}`,
      };
    case 'soon':
      return {
        words: `Due soon · ${durationWords(state.minutes)}`,
        spokenWords: `Due soon, in ${durationSpoken(state.minutes)}`,
      };
    case 'paused':
      return {
        words: `Paused · opens ${facts.opensWords ?? 'soon'}`,
        spokenWords: `Paused until the kitchen opens${facts.opensWords ? ` at ${facts.opensWords}` : ''}`,
      };
    case 'waiting': {
      const ago = facts.askedAt
        ? Math.max(1, Math.floor((facts.now.getTime() - facts.askedAt.getTime()) / 60_000))
        : 0;
      const agoWords = ago >= 60 ? `${Math.floor(ago / 60)} h` : `${ago} min`;
      return {
        words: `Waiting · asked ${agoWords} ago`,
        spokenWords: `Waiting for the customer, asked ${durationSpoken(ago >= 60 ? Math.floor(ago / 60) * 60 : ago)} ago`,
      };
    }
    case 'hold':
      return { words: 'On hold · dispute', spokenWords: 'On hold, payment disputed' };
    case 'closed': {
      const at = facts.closedAt;
      const words = at
        ? `Closed ${dayWords(at, facts.timeZone)}, ${clockWords(at, facts.timeZone)}`
        : 'Closed';
      return { words, spokenWords: words };
    }
    case 'ok':
    default:
      return {
        words: `Due in ${durationWords(state.minutes)}`,
        spokenWords: `Due in ${durationSpoken(state.minutes)}`,
      };
  }
}

// ------------------------------------------------------------------ the request (S2)

export const PROBLEM_WORDS: Record<DishProblem, string> = {
  missing: 'missing',
  wrong: 'wrong dish',
  damaged: 'damaged',
  cold: 'cold',
  other: 'something else',
};

export const PROBLEM_LABELS: Record<DishProblem, string> = {
  missing: 'Missing',
  wrong: 'Wrong dish',
  damaged: 'Damaged or spilled',
  cold: 'Cold',
  other: 'Something else',
};

/** "Gimbap · 1 missing" (a count only when more than one was ordered), "Pad Thai · cold". */
export function dishLineWords(
  title: string,
  problem: DishProblem,
  count: number,
  quantity: number,
): string {
  return quantity > 1
    ? `${title} · ${count} ${PROBLEM_WORDS[problem]}`
    : `${title} · ${PROBLEM_WORDS[problem]}`;
}

export const LATE_LINE = 'Late delivery';
export const NEVER_ARRIVED_LINE = 'Never arrived';

/**
 * A request line as staff read it (design 3.8): "Kimchi · missing", "Gimbap · wrong dish (got
 * Bibimbap)", "Never arrived", "Late delivery". Never the stored code.
 */
export function requestLineWords(line: {
  title: string | null;
  problem: string;
  gotInstead: string | null;
}): string {
  if (line.problem === 'never-arrived') return NEVER_ARRIVED_LINE;
  if (line.problem === 'late') return LATE_LINE;
  const problem = lookup(PROBLEM_WORDS, line.problem) ?? 'something else';
  const got = line.gotInstead ? ` (got ${line.gotInstead})` : '';
  return `${line.title ?? 'A dish'} · ${problem}${got}`;
}

/** S4.6: where the money goes, said before sending. */
export function whereWords(route: MoneyRoute, cardWords: string | null): string {
  if (route === 'card') return `back to ${cardWords ?? 'your card'}`;
  if (route === 'sample') return 'back to your card';
  return 'as Foodz credit';
}

export function quoteTotalWords(
  kind: 'food' | 'late' | 'never-arrived',
  cents: number,
  route: MoneyRoute,
  cardWords: string | null,
  paidCourier: boolean | undefined,
): string {
  if (kind === 'never-arrived' && route === 'credit' && paidCourier === false) {
    return "You don't owe anything for food you didn't get. We'll look into it.";
  }
  if (kind === 'late') return `Up to ${formatPrice(cents)} back (the delivery fee).`;
  if (kind === 'never-arrived') return `Up to ${formatPrice(cents)} back`;
  return route === 'card' || route === 'sample'
    ? `Up to ${formatPrice(cents)} ${whereWords(route, cardWords)}`
    : `Up to ${formatPrice(cents)} back as Foodz credit`;
}

/**
 * The line under the total (1.9): the route is said once, in the total, so a cash order adds only
 * "Cash orders are refunded as Foodz credit." and a card food request adds nothing. Late and
 * never-arrived totals don't name the card, so the line does.
 */
export function quoteWhereWords(
  kind: 'food' | 'late' | 'never-arrived',
  route: MoneyRoute,
  cardWords: string | null,
): string {
  const credit = route === 'credit' || route === 'demo';
  if (kind === 'food') return credit ? CASH_CREDIT_WORDS : '';
  // 1.11: "It would come back as Foodz credit." / "It would go back to Visa •••• 4242."
  if (credit) return 'It would come back as Foodz credit.';
  return `It would go back to ${route === 'card' ? (cardWords ?? 'your card') : 'your card'}.`;
}

/** 1.11: what the never-arrived total covers, under it. */
export const NEVER_ARRIVED_SMALL_WORDS = 'This includes the tip and delivery.';

export const QUOTE_SMALL_WORDS =
  "Includes tax. We'll tell you what we can approve, usually within 30 minutes while the kitchen is open.";
export const CASH_CREDIT_WORDS = 'Cash orders are refunded as Foodz credit.';

// ------------------------------------------------------------------ windows (S1)

export function windowWords(
  endsAt: Date,
  deliveredAt: Date,
  now: Date,
  timeZone: string,
  phoneDisplay: string,
): { endsWords: string; minutesLeft: number | null; closedWords: string | null } {
  const left = Math.ceil((endsAt.getTime() - now.getTime()) / 60_000);
  const closed = left <= 0;
  const tomorrow = storeDay(endsAt, timeZone) !== storeDay(now, timeZone);
  const clock = clockWords(endsAt, timeZone);
  const endsWords =
    left > 0 && left < 60
      ? `You can ask for a refund for ${left} more minute${left === 1 ? '' : 's'}.`
      : `You can ask for a refund until ${clock}${tomorrow ? ' tomorrow' : ''} (24 hours after delivery).`;
  return {
    endsWords,
    minutesLeft: left > 0 && left < 60 ? left : null,
    closedWords: closed
      ? `Refund requests for this order closed at ${clock} on ${dayWords(endsAt, timeZone)}. If something's still wrong, call us on ${phoneDisplay}.`
      : null,
  };
}

export function lateWords(
  deliveredAt: Date,
  promisedEnd: Date,
  lateMinutes: number,
  timeZone: string,
): string {
  return `Delivered at ${clockWords(deliveredAt, timeZone)}, ${lateMinutes} minutes after the latest time we promised (${clockWords(promisedEnd, timeZone)}).`;
}

export function onTimeWords(
  deliveredAt: Date,
  promisedFrom: Date | null,
  promisedEnd: Date,
  timeZone: string,
): string {
  const range = promisedFrom
    ? `${clockWords(promisedFrom, timeZone).replace(/ (am|pm)$/, '')}–${clockWords(promisedEnd, timeZone)}`
    : clockWords(promisedEnd, timeZone);
  return `Your order arrived at ${clockWords(deliveredAt, timeZone)}, inside the time we promised (${range}).`;
}

export const DISPUTE_WORDS =
  "Your bank is looking at a dispute about this payment, so we can't refund it here. Your bank will contact you.";
export const KITCHEN_CLOSED_WORDS = "The kitchen is closed now. We'll reply soon after it opens.";

// ------------------------------------------------------------------ the request card (S3.2, S4)

export interface CardWordsFacts {
  state: CardState;
  sentAt: Date;
  timeZone: string;
  totalCents: number;
  askedCents: number;
  cardWords: string | null;
  creditExpires: string | null;
  refundedAt: Date | null;
  withdrawnAt: Date | null;
  question: string | null;
  reason: string | null;
  phoneDisplay: string;
  storeClosesWords: string | null;
}

export function requestCardWords(facts: CardWordsFacts): { heading: string; line: string } {
  const amount = formatPrice(facts.totalCents);
  const card = facts.cardWords ?? 'your card';
  const expires = facts.creditExpires ? ` It expires ${facts.creditExpires}.` : '';
  switch (facts.state) {
    case 'sent':
      return {
        heading: `Request sent · ${clockWords(facts.sentAt, facts.timeZone)}`,
        line: `We usually reply within 30 minutes while the kitchen is open${facts.storeClosesWords ? ` (until ${facts.storeClosesWords})` : ''}.`,
      };
    case 'inReview':
      return { heading: "We're looking at your request", line: 'Foodz support is on it.' };
    case 'needsInfo':
      return { heading: 'We need a little more from you', line: facts.question ?? '' };
    case 'onHold':
      return { heading: 'On hold', line: DISPUTE_WORDS };
    case 'approvedCard':
      return {
        heading: 'Approved',
        line: `We're refunding ${amount} to ${card}. It can take 5 to 10 business days to appear.`,
      };
    case 'refunded':
      return {
        heading: 'Refunded',
        line: `Refunded ${amount} to ${card}${facts.refundedAt ? ` on ${dayWords(facts.refundedAt, facts.timeZone)}` : ''}. It can take 5 to 10 business days to appear.`,
      };
    case 'refundDelayed':
      return {
        heading: 'Approved',
        line: "We couldn't refund your card, so we're sorting out another way to pay you back. We'll update you here.",
      };
    case 'approvedCredit':
      return {
        heading: 'Approved',
        line: `${amount} Foodz credit is in your account. Use it on your next order.${expires}`,
      };
    case 'creditInstead':
      return {
        heading: 'Approved',
        line: `Your card couldn't take the refund, so we've added ${amount} Foodz credit to your account instead.${expires}`,
      };
    case 'partlyApproved':
      return { heading: 'Partly approved', line: `${amount} of ${formatPrice(facts.askedCents)}` };
    case 'notApproved':
      return {
        heading: 'Not approved',
        line: `${facts.reason ?? ''} If you think we got this wrong, call us on ${facts.phoneDisplay}.`.trim(),
      };
    case 'lookedInto':
      return { heading: 'We looked into it', line: "You don't owe anything for this order." };
    case 'withdrawn':
      return {
        heading: 'Withdrawn',
        line: facts.withdrawnAt
          ? `You withdrew this request at ${clockWords(facts.withdrawnAt, facts.timeZone)}.`
          : 'You withdrew this request.',
      };
    case 'closedNoReply':
      return {
        heading: 'Closed',
        line: `We closed this request because we didn't hear back. Call us on ${facts.phoneDisplay} if you still need help.`,
      };
    case 'closedDisputeLost':
    default:
      return { heading: 'Closed', line: 'Your bank returned the money for this order.' };
  }
}

export const REJECT_WORDS: Record<RejectReason, string> = {
  'photos-show-as-ordered': 'The photos show the dish as ordered.',
  'order-was-complete': 'Our records show the order was complete.',
  'already-refunded': 'This was already refunded.',
  'not-refundable': "This isn't something we can refund.",
  other: '',
};

export const PRESET_WORDS = {
  missing: 'Sorry about the missing dish.',
  cold: 'Sorry it arrived cold.',
  late: 'Sorry it was late.',
} as const;

/** S1.6: the word beside the total on the Orders list. */
export const LIST_WORDS: Record<NonNullable<OrderSummaryHelp>['word'], string> = {
  requested: 'Help requested',
  moreInfo: 'More info needed',
  refunding: 'Refunding',
  refunded: 'Refunded',
  credit: 'Credit',
  notApproved: 'Not approved',
  onHold: 'On hold',
};

// ------------------------------------------------------------------ order help (S7)

export function orderHelpWords(
  kind: 'cancel' | 'late',
  state: 'sent' | 'answered' | 'closed',
  outcome: string | null,
  reply: string | null,
): { heading: string; line: string } {
  if (state === 'sent') {
    return kind === 'cancel'
      ? {
          heading: 'Cancel request sent',
          line: "We've asked the team. We'll answer here within 5 minutes.",
        }
      : { heading: "We're on it", line: "We're on it. We'll update you here within 5 minutes." };
  }
  if (outcome === 'order-moved') {
    return kind === 'cancel'
      ? {
          heading: "Couldn't cancel",
          line: "Your order is already on its way, so it can't be cancelled now.",
        }
      : { heading: 'Delivered', line: 'Your order has arrived.' };
  }
  if (outcome === 'cancelled') return { heading: 'Cancelled', line: 'We cancelled your order.' };
  if (outcome === 'cant-cancel') {
    return {
      heading: "Couldn't cancel",
      line: reply ?? "We couldn't cancel: the kitchen has almost finished your order.",
    };
  }
  return { heading: 'Foodz support replied', line: reply ?? '' };
}

export const CANT_CANCEL_WORDS = {
  'almost-finished': "We couldn't cancel: the kitchen has almost finished your order.",
  'on-its-way': 'Your order is already on its way.',
} as const;

// ------------------------------------------------------------------ couriers (S6, P65–P69)

export const CATEGORY_WORDS: Record<ReportCategory, string> = {
  LATE: 'Very late',
  RUDE: 'Rude or threatening',
  UNSAFE_DRIVING: 'Unsafe driving',
  FOOD_TAMPERED: 'The food looked tampered with',
  EXTRA_MONEY: 'Asked me for extra money',
  OTHER: 'Something else',
};

/** The same categories in staff words (design 0): "Asked for extra money", not "me". */
export const STAFF_CATEGORY_WORDS: Record<ReportCategory, string> = {
  ...CATEGORY_WORDS,
  EXTRA_MONEY: 'Asked for extra money',
};

/** What a warned courier reads (P69.1, design 2.8): "A customer reported unsafe driving." */
export const WARNING_KIND_WORDS: Record<ReportCategory, string> = {
  LATE: 'A customer reported that you were very late.',
  RUDE: 'A customer reported that you were rude or threatening.',
  UNSAFE_DRIVING: 'A customer reported unsafe driving.',
  FOOD_TAMPERED: 'A customer reported that the food looked tampered with.',
  EXTRA_MONEY: 'A customer reported that you asked for extra money.',
  OTHER: 'A customer reported a problem with a delivery.',
};

/**
 * Staff's prefilled message (design 3.19): the advice only. The notice already leads with the
 * kind sentence above, so the message never repeats it (acceptance U4). "Something else" is
 * staff's to write.
 */
export const WARNING_PREFILL: Record<ReportCategory, string> = {
  LATE: "Head to the customer as soon as you've picked up, and call Foodz Kitchen if something holds you up.",
  RUDE: 'Be polite at every hand-over, and call Foodz Kitchen if a customer makes you feel unsafe.',
  UNSAFE_DRIVING: 'Ride on the road, never on the sidewalk, and follow traffic rules.',
  FOOD_TAMPERED: 'Keep bags closed and sealed from pickup to the door.',
  EXTRA_MONEY: 'Collect only the amount shown in the app.',
  OTHER: '',
};

export const REPORT_SENT_WORDS = 'Report sent. Thanks for telling us.';
export const REPORT_REVIEWED_WORDS =
  "Reviewed · We've looked into your report and taken it into account. We don't share what happens to a courier's account.";

export const INCIDENT_WORDS: Record<IncidentKind, string> = {
  accident: 'I had an accident',
  unsafe: "I don't feel safe",
  vehicle: 'My vehicle broke down',
  'food-not-ready': 'Waited too long for the food',
  'food-damaged': 'Food or packaging is damaged',
  'items-missing': 'Items are missing',
  'customer-rude': 'Customer was rude or threatening',
  'cash-not-paid': "Customer didn't pay the cash",
  address: 'Address was wrong or hard to find',
  refused: 'Customer refused the order',
  'address-unsafe': 'Address felt unsafe',
  other: 'Something else',
};

export const REPORT_STATUS_WORDS = {
  sent: 'Sent',
  'in-review': 'Foodz support is looking at it',
  closed: 'Closed',
} as const;

export const CLOSE_PRESET_WORDS = {
  noted: "Thanks for telling us. We've noted it.",
  'pay-added': "We've added pay for the wait.",
  'spoke-to-customer': "We've spoken to the customer.",
  'told-kitchen': "We've passed this to the kitchen.",
} as const;

/**
 * What the courier is told when his report closes (A80.3): with pay added, exactly the preview
 * the dialog showed, "Thanks, Luis. We've added $3.00 for the wait.", then any words of staff's.
 */
export function closeMessageWords(facts: {
  preset: keyof typeof CLOSE_PRESET_WORDS | undefined;
  text: string | undefined;
  payCents: number | null;
  courierName: string | null;
}): string {
  const first = facts.courierName ? firstNameOf(facts.courierName) : null;
  const lead =
    facts.preset === 'pay-added' && facts.payCents
      ? `Thanks${first ? `, ${first}` : ''}. We've added ${formatPrice(facts.payCents)} for the wait.`
      : facts.preset
        ? CLOSE_PRESET_WORDS[facts.preset]
        : null;
  return [lead, facts.text?.trim()].filter(Boolean).join(' ');
}

/** 3.8: who decided and when, "Morgan Diaz (Support) · 6:52 am"; "Foodz support" when no one did. */
export function decidedByWords(
  staff: { staffName: string; staffRole: string } | null,
  decidedAt: Date,
  timeZone: string,
): string {
  const who = staff
    ? `${staff.staffName} (${staff.staffRole.charAt(0).toUpperCase()}${staff.staffRole.slice(1)})`
    : 'Foodz support';
  return `${who} · ${clockWords(decidedAt, timeZone)}`;
}

/** A72.4: "Arrived at the kitchen 7:52 pm · picked up 8:17 pm · waited 25 min"; null before he arrived. */
export function kitchenTimesWords(
  times: { arrivedAt: Date | null; pickedUpAt: Date | null; reportedAt: Date },
  timeZone: string,
): string | null {
  if (!times.arrivedAt) return null;
  const until = times.pickedUpAt ?? times.reportedAt;
  const waited = Math.floor((until.getTime() - times.arrivedAt.getTime()) / 60_000);
  return [
    `Arrived at the kitchen ${clockWords(times.arrivedAt, timeZone)}`,
    times.pickedUpAt ? `picked up ${clockWords(times.pickedUpAt, timeZone)}` : null,
    waited > 0 ? `waited ${durationWords(waited)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export const NOTICE_RULES_WORDS = [
  'Repeated warnings can lead to a suspension.',
  'If you think this is unfair, call Foodz Kitchen.',
];

/** "week of Nov 16". */
export const weekOfWords = (weekOf: Date) =>
  `week of ${new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(weekOf)}`;

// ------------------------------------------------------------------ staff (A70–A83)

export const KIND_WORDS: Record<CaseKind, string> = {
  REFUND: 'Refund',
  ORDER_HELP: 'Order help',
  ABOUT_COURIER: 'About',
  FROM_COURIER: 'From',
};

/** Staff words for a case's status (case page, other cases, earlier requests). */
export const CASE_STATUS_WORDS: Record<string, string> = {
  SENT: 'Sent',
  IN_REVIEW: 'In review',
  NEEDS_INFO: 'Waiting for the customer',
  ON_HOLD: 'On hold',
  APPROVED: 'Approved',
  PART_APPROVED: 'Partly approved',
  REJECTED: 'Rejected',
  UPHELD: 'Upheld',
  DISMISSED: 'Dismissed',
  CLOSED: 'Closed',
  CLOSED_NO_REPLY: 'Closed: no reply',
  WITHDRAWN: 'Withdrawn',
};

/** "Approved · $13.90 as credit", "Rejected", "Withdrawn". */
export function caseOutcomeWords(
  status: string,
  decision: { totalCents: number; route: string } | null,
): string {
  const words = lookup(CASE_STATUS_WORDS, status) ?? status;
  if (!decision || decision.totalCents === 0 || !['APPROVED', 'PART_APPROVED'].includes(status)) {
    return words;
  }
  const to =
    decision.route === 'card'
      ? ' to the card'
      : decision.route === 'sample'
        ? ' (sample)'
        : ' as credit';
  return `${words} · ${formatPrice(decision.totalCents)}${to}`;
}

/** "3 days", "4 months", "2 years": how long the account has existed. */
export function accountAgeWords(joinedAt: Date, now: Date): string {
  const days = Math.max(0, Math.floor((now.getTime() - joinedAt.getTime()) / 86_400_000));
  if (days < 1) return 'Today';
  if (days < 31) return `${days} ${days === 1 ? 'day' : 'days'}`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return `${months} ${months === 1 ? 'month' : 'months'}`;
  const years = Math.floor(days / 365.25);
  return `${years} ${years === 1 ? 'year' : 'years'}`;
}

/** S8.8: the delete dialog's line; null when there is nothing to lose. */
export function deletionWarningWords(creditCents: number, openRequests: number): string | null {
  const parts = [
    ...(creditCents > 0 ? [`${formatPrice(creditCents)} of store credit`] : []),
    ...(openRequests === 1
      ? ['an open request']
      : openRequests > 1
        ? [`${openRequests} open requests`]
        : []),
  ];
  if (parts.length === 0) return null;
  const them = parts.length > 1 || openRequests > 1 ? 'them' : 'it';
  return `You have ${parts.join(' and ')}. Deleting your account removes ${them}.`;
}

/**
 * F11's case history entries, which carry their own words: a case released because its holder
 * lost staff access (A95.2), and a report upheld with a ban (A92.1). Null for F10's own types.
 */
export function caseEventWords(type: string, data: unknown): string | null {
  const facts = typeof data === 'object' && data !== null ? data : {};
  if (type === 'released' && 'reason' in facts && facts.reason === 'staff-access-ended') {
    const name =
      'staffName' in facts && typeof facts.staffName === 'string' ? facts.staffName : null;
    return name
      ? `Released: ${name} can no longer use staff tools`
      : 'Released: the holder can no longer use staff tools';
  }
  if (type === 'banned') return 'Upheld · banned';
  return null;
}

/** One request in a flag's sentence: "approved, $13.90 credit", "not approved" (design 3.13). */
export function flagOutcomeWords(
  status: string,
  decision: { totalCents: number; route: string } | null,
): string {
  if (status === 'APPROVED' || status === 'PART_APPROVED') {
    const lead = status === 'APPROVED' ? 'approved' : 'partly approved';
    if (!decision || decision.totalCents === 0) return lead;
    const how =
      decision.route === 'card' ? 'to the card' : decision.route === 'sample' ? 'sample' : 'credit';
    return `${lead}, ${formatPrice(decision.totalCents)} ${how}`;
  }
  if (status === 'REJECTED') return 'not approved';
  return (lookup(CASE_STATUS_WORDS, status) ?? status).toLowerCase();
}

/**
 * A customer flag as a sentence's lead (U11, design 3.13): "3 requests in 30 days", "2 \"never
 * arrived\" requests in 90 days", "Got back $45.00 of $120.00 paid in 90 days". The requests behind
 * it follow, dated.
 */
export function flagLeadWords(
  flag: QueueFlag,
  facts: { count: number; backCents: number; paidCents: number },
): string {
  switch (flag) {
    case 'frequent-requests':
      return `${facts.count} requests in 30 days`;
    case 'never-arrived-repeat':
      return `${facts.count} "never arrived" requests in 90 days`;
    case 'high-refunds':
      return `Got back ${formatPrice(facts.backCents)} of ${formatPrice(facts.paidCents)} paid in 90 days`;
    case 'courier-flagged':
    default:
      return FLAG_WORDS[flag];
  }
}

/** What a courier's upheld report led to, for his panel: "warned", "suspended", "banned", "upheld". */
export const upheldActionWords = (action: string | null) =>
  action === 'warned'
    ? 'warned'
    : action === 'suspended'
      ? 'suspended'
      : action === 'banned' || action === 'ban'
        ? 'banned'
        : 'upheld';

export const FLAG_WORDS: Record<QueueFlag, string> = {
  'frequent-requests': 'Frequent requests',
  'high-refunds': 'High refunds',
  'never-arrived-repeat': 'Repeated "never arrived"',
  'courier-flagged': 'Courier flagged',
  'account-banned': 'Account banned',
};

const lookup = (map: Readonly<Record<string, string>>, key: string): string | undefined =>
  Object.hasOwn(map, key) ? map[key] : undefined;

/** "Refund · Missing, Cold", "About Diego A. · Asked for extra money", "From Luis M. · Waited too long". */
export function reasonsWords(
  kind: CaseKind,
  reasons: readonly string[],
  courierName: string | null,
): string {
  const labels = reasons.map((reason) => {
    if (kind === 'ABOUT_COURIER') return lookup(STAFF_CATEGORY_WORDS, reason) ?? reason;
    if (kind === 'FROM_COURIER') return lookup(INCIDENT_WORDS, reason) ?? reason;
    if (kind === 'ORDER_HELP') return reason === 'cancel' ? 'Ask to cancel' : 'Late while coming';
    return (
      lookup(PROBLEM_LABELS, reason) ??
      (reason === 'late' ? 'Late' : reason === 'never-arrived' ? 'Never arrived' : reason)
    );
  });
  const courier = courierName ? ` ${shortName(courierName)}` : '';
  const head =
    kind === 'ABOUT_COURIER' || kind === 'FROM_COURIER'
      ? `${KIND_WORDS[kind]}${courier}`
      : KIND_WORDS[kind];
  return labels.length > 0 ? `${head} · ${[...new Set(labels)].join(', ')}` : head;
}

export const askedWords = (cents: number | null, paidWith: string) =>
  cents === null ? null : `${formatPrice(cents)} · ${paidWith === 'cash' ? 'cash' : 'card'}`;

/** The urgent banner (A70.6): "Luis reported an accident on order 1042". */
export function urgentWords(
  kind: CaseKind,
  reasons: readonly string[],
  who: string | null,
  orderNumber: string,
): string {
  const first = who ? firstNameOf(who) : 'A customer';
  if (kind === 'FROM_COURIER') {
    return reasons.includes('accident')
      ? `${first} reported an accident on order ${orderNumber}`
      : `${first} doesn't feel safe on order ${orderNumber}`;
  }
  if (kind === 'ORDER_HELP') {
    return reasons.includes('cancel')
      ? `${first} asked to cancel order ${orderNumber}`
      : `${first} says order ${orderNumber} is late`;
  }
  return `${first} says order ${orderNumber} never arrived`;
}

/**
 * The same refusal for the customer (F10 frontend gate S1): what happened to her request, in
 * Foodz support's name, never a staff member's.
 */
export function customerChangedWords(
  latest: { type: string; at: string } | null,
  timeZone: string,
): string {
  if (!latest) return 'Your request changed a moment ago. Check it again.';
  const at = clockWords(new Date(latest.at), timeZone);
  switch (latest.type) {
    case 'taken':
    case 'taken-over':
    case 'assigned':
      return 'Foodz support is looking at your request now.';
    case 'decided':
      return `Foodz support answered your request at ${at}.`;
    case 'withdrawn':
      return `You withdrew this request at ${at}.`;
    case 'on-hold':
      return 'A dispute opened on this payment, so your request is on hold.';
    case 'closed-order-moved':
      return 'Your order moved on, so this request closed by itself.';
    default:
      return 'Your request changed a moment ago. Check it again.';
  }
}

/** A73.7, A71.5: what happened, for a refusal after a stale version (staff only). */
export function changedWords(
  latest: { type: string; actorKind: string; actorName: string | null; at: string } | null,
  customerFirst: string | null,
  timeZone: string,
): string {
  if (!latest) return 'This case changed a moment ago. Check it again.';
  const at = clockWords(new Date(latest.at), timeZone);
  const staff = latest.actorName ?? 'Someone';
  const customer = customerFirst ?? 'The customer';
  switch (latest.type) {
    case 'taken':
    case 'taken-over':
    case 'assigned':
      return `${staff} took this case a moment ago.`;
    case 'withdrawn':
      return `${customer} withdrew this request at ${at}.`;
    case 'customer-message':
    case 'customer-replied':
      return `${customer} added a message at ${at}. Read it before deciding.`;
    case 'decided':
      return latest.actorKind === 'staff'
        ? `${staff} decided this case at ${at}.`
        : `This case was decided at ${at}.`;
    case 'on-hold':
      return 'A dispute opened on this payment, so the request is on hold.';
    case 'closed-order-moved':
      return 'The order moved on, so this case closed by itself.';
    default:
      return 'This case changed a moment ago. Check it again.';
  }
}

export function moneyChangedWords(refundableCents: number): string {
  return `The order's money changed a moment ago. ${formatPrice(refundableCents)} is left to refund.`;
}

export const heldWords = (holderName: string) => `${holderName} has this case. Take it over?`;

export function boardNoticeOf(
  route: string,
  totalCents: number,
  customerName: string | null,
  card: string | null,
) {
  const who = customerName ? shortName(customerName) : 'the customer';
  if (totalCents === 0) return `Request from ${who} closed.`;
  if (route === 'credit' || route === 'credit-instead')
    return `Approved ${formatPrice(totalCents)} as credit for ${who}.`;
  if (route === 'sample') return "Sample order: there's no card payment to refund.";
  return `Refund of ${formatPrice(totalCents)} to ${card ?? 'the card'} sent to Stripe.`;
}

export const REMOVED_REASON_WORDS = {
  'given-by-mistake': 'Given by mistake',
  'replaced-by-card-refund': 'Replaced by a card refund',
  other: 'Other',
  'account-deleted': 'Account deleted',
} as const;

/** "•••• PW3R": the only part of a credit code staff ever see. */
export const codeLast4 = (code: string) => `•••• ${code.slice(-4)}`;

// ------------------------------------------------------------------ notifications (Q5)

export const NOTICES = {
  moreInfo: (orderNumber: string) => ({
    title: `We need a little more about order ${orderNumber}`,
    body: 'Foodz support has a question about your request. Open the order to reply.',
  }),
  reminder: (orderNumber: string) => ({
    title: `We still need a little more about order ${orderNumber}.`,
    body: "We'll close your request in 24 hours if we don't hear back.",
  }),
  decided: (orderNumber: string, state: CardState) => ({
    title: `Your request about order ${orderNumber}: ${
      state === 'notApproved'
        ? 'not approved'
        : state === 'partlyApproved'
          ? 'partly approved'
          : state === 'lookedInto'
            ? 'we looked into it'
            : 'approved'
    }`,
    body: 'Open the order to see the details.',
  }),
  creditInstead: (cents: number) => ({
    title: `We've added ${formatPrice(cents)} Foodz credit instead`,
    body: "Your card couldn't take the refund. The credit is in your account.",
  }),
  answered: (orderNumber: string) => ({
    title: `Foodz support replied about order ${orderNumber}`,
    body: 'Open the order to read it.',
  }),
  reviewed: () => ({ title: "We've looked into your report", body: 'Thanks for telling us.' }),
  creditRemoved: (cents: number, reason: string) => ({
    title: `Foodz removed a ${formatPrice(cents)} credit`,
    body: reason,
  }),
  /** 2.9: "Foodz support closed your report about order S3007: Thanks, Luis. We've added…". */
  reportClosed: (orderNumber: string, message: string) => ({
    title: `Foodz support closed your report about order ${orderNumber}`,
    body: `Foodz support closed your report about order ${orderNumber}: ${message}`,
  }),
  warning: () => ({
    title: 'A notice from Foodz about your deliveries',
    body: 'Open Notices from Foodz in your profile to read it.',
  }),
  takenOver: (by: string, number: number) => ({
    title: `${by} took over case ${number}.`,
    body: 'Open the case.',
  }),
  assigned: (by: string, number: number) => ({
    title: `${by} assigned case ${number} to you.`,
    body: 'Open the case.',
  }),
} as const;
