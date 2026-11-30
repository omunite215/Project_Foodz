import type {
  CancelAskReason,
  DishProblem,
  HelpOffer,
  MyCredits,
  OrderSummaryHelp,
  ReportCategory,
} from '@/server/modules/support/schema';
import type { Route } from 'next';
import { formatPrice } from './format';
import { isSitePath } from './navigation';

/*
 * The customer's F10 words that the server doesn't send (design 1.4 to 1.22): the help rows,
 * the forms' labels and errors, photo lines, the Orders list word and the credit rows. Figures,
 * card states and window lines come from the server (M1); these only arrange them.
 */

/** A typed address on this site for an order's pages ("/orders/<id>/help?kind=food"). */
export function orderPath(orderId: string, rest = ''): Route {
  const href = `/orders/${orderId}${rest}`;
  return isSitePath(href) ? href : '/account/orders';
}

// ------------------------------------------------------------------ photos (1.8)

export const PHOTO_WORDS = {
  title: 'Add photos (optional)',
  hint: 'A photo of the dish or of the label on the bag helps us decide faster.',
  reportHint: 'A photo helps if you have one.',
  add: 'Add photos',
  /** S9.2: the photos attached so far, "Add photos, 0 of 3" when fresh. */
  addLabel: (count: number, max: number) => `Add photos, ${Math.min(count, max)} of ${max}`,
  full: (max: number) => `You've added ${max} photos.`,
  drop: 'or drop photos here',
  tooMany: (max: number) => `You can add up to ${max} photos here.`,
  couldNotUse: "This photo couldn't be used. Try a JPEG, PNG or WebP photo.",
  tooBig: 'Photos can be up to 10 MB.',
  stopped: "This photo didn't finish uploading. Remove it and try again.",
  expired: 'A photo you added earlier has gone. Add it again if you still want to send it.',
  stalled: 'Still uploading. Keep this page open, or send without photos.',
  numbered: (position: number, text: string) => `Photo ${position}: ${text}`,
  uploading: (percent: number) => `Uploading ${percent}%`,
  uploadingName: (position: number) => `Uploading photo ${position}`,
  uploadingAnnouncement: (position: number) => `Uploading photo ${position}.`,
  readyAnnouncement: (position: number) => `Photo ${position} uploaded.`,
  refusedAnnouncement: (position: number) => `Photo ${position} couldn't be used.`,
  stalledLine: (position: number) =>
    `Photo ${position}: Still uploading. Keep this page open, or send without photos.`,
  yours: (position: number) => `Your photo ${position}`,
  remove: (position: number) => `Remove photo ${position}`,
} as const;

/** "Uploading 1 of 2 photos…" on the send button while photos are on their way (S2.9). */
export function uploadingButtonWords(pending: number, sendable: number): string {
  const done = Math.max(0, sendable - pending);
  return `Uploading ${Math.min(done + 1, sendable)} of ${sendable} photo${sendable === 1 ? '' : 's'}…`;
}

// ------------------------------------------------------------------ the help rows (1.4)

export type HelpRowIcon = 'soup' | 'clock' | 'package-x' | 'flag' | 'circle-x' | 'phone';

export interface HelpRow {
  offer: HelpOffer;
  title: string;
  line: string;
  icon: HelpRowIcon;
  /** Where the row goes: a form view, the order page's cancel button, or the phone. */
  to: { kind: 'view'; view: HelpView } | { kind: 'cancel-self' } | { kind: 'call' };
}

export type HelpView = 'food' | 'late' | 'never-arrived' | 'courier' | 'cancel' | 'late-now';
export const HELP_VIEWS: readonly HelpView[] = [
  'food',
  'late',
  'never-arrived',
  'courier',
  'cancel',
  'late-now',
];
export const isHelpView = (value: unknown): value is HelpView =>
  HELP_VIEWS.some((view) => view === value);

export interface HelpRowFacts {
  offers: readonly HelpOffer[];
  lateWords: string | null;
  courierFirstName: string | null;
  promisedWords: string | null;
  phoneDisplay: string;
  kitchenOpen: boolean;
  closesWords: string | null;
  opensWords: string | null;
}

/** The rows that fit the order now, in the design's order; an empty slot never shows. */
export function helpRows(facts: HelpRowFacts): HelpRow[] {
  const courier = facts.courierFirstName ?? 'the courier';
  const rows: HelpRow[] = [];
  const has = (offer: HelpOffer) => facts.offers.includes(offer);
  if (has('cancel-self')) {
    rows.push({
      offer: 'cancel-self',
      title: 'Cancel my order',
      line: 'You can still cancel it yourself until the kitchen accepts it.',
      icon: 'circle-x',
      to: { kind: 'cancel-self' },
    });
  }
  if (has('food')) {
    rows.push({
      offer: 'food',
      title: "Something's wrong with my food",
      line: 'Missing, wrong, damaged or cold dishes',
      icon: 'soup',
      to: { kind: 'view', view: 'food' },
    });
  }
  if (has('late')) {
    rows.push({
      offer: 'late',
      title: 'My order was late',
      line: facts.lateWords ?? 'It arrived after the time we promised.',
      icon: 'clock',
      to: { kind: 'view', view: 'late' },
    });
  }
  if (has('never-arrived')) {
    rows.push({
      offer: 'never-arrived',
      title: 'My order never arrived',
      line: 'If nothing reached you',
      icon: 'package-x',
      to: { kind: 'view', view: 'never-arrived' },
    });
  }
  if (has('cancel')) {
    rows.push({
      offer: 'cancel',
      title: 'Ask us to cancel',
      line: "The kitchen has started. We'll check and answer within 5 minutes.",
      icon: 'circle-x',
      to: { kind: 'view', view: 'cancel' },
    });
  }
  if (has('late-now')) {
    rows.push({
      offer: 'late-now',
      title: 'My order is late',
      line: facts.promisedWords
        ? `We promised it by ${facts.promisedWords}.`
        : 'Tell us and we’ll check.',
      icon: 'clock',
      to: { kind: 'view', view: 'late-now' },
    });
  }
  if (has('courier')) {
    rows.push({
      offer: 'courier',
      title: 'Report a problem with the courier',
      line: `${capitalize(courier)} won't see your name.`,
      icon: 'flag',
      to: { kind: 'view', view: 'courier' },
    });
  }
  rows.push({
    offer: 'call',
    title: 'Call Foodz Kitchen',
    line: callLine(facts),
    icon: 'phone',
    to: { kind: 'call' },
  });
  return rows;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "(617) 555-0142 · open until 11 pm" / "(617) 555-0142 · opens at 11 am". */
export function callLine(
  facts: Pick<HelpRowFacts, 'phoneDisplay' | 'kitchenOpen' | 'closesWords' | 'opensWords'>,
) {
  if (facts.kitchenOpen && facts.closesWords)
    return `${facts.phoneDisplay} · open until ${facts.closesWords}`;
  if (!facts.kitchenOpen && facts.opensWords)
    return `${facts.phoneDisplay} · opens at ${facts.opensWords}`;
  return facts.phoneDisplay;
}

export const VIEW_TITLES: Record<HelpView, (courier: string | null) => string> = {
  food: () => "Something's wrong with my food",
  late: () => 'My order was late',
  'never-arrived': () => 'My order never arrived',
  courier: (courier) => `Report a problem with ${courier ?? 'the courier'}`,
  cancel: () => 'Ask us to cancel',
  'late-now': () => 'My order is late',
};

// ------------------------------------------------------------------ the food form (1.5 to 1.7)

/** The server words a dish "Gimbap × 2 · $25.98"; the rows show the price on its own line. */
export const dishPrice = (priceWords: string) => {
  const at = priceWords.lastIndexOf(' · ');
  return at === -1 ? priceWords : priceWords.slice(at + 3);
};

export const PROBLEM_CHOICES: readonly { value: DishProblem; label: string }[] = [
  { value: 'missing', label: 'Missing' },
  { value: 'wrong', label: 'Wrong dish' },
  { value: 'damaged', label: 'Damaged or spilled' },
  { value: 'cold', label: 'Cold' },
  { value: 'other', label: 'Something else' },
];

const COUNT_WORDS: Record<DishProblem, string> = {
  missing: 'missing',
  wrong: 'wrong',
  damaged: 'damaged or spilled',
  cold: 'cold',
  other: '',
};

/** The count's name follows the problem (1.6): "Number of Gimbap missing". */
export function countName(title: string, problem: DishProblem | null): string {
  if (!problem || problem === 'other') return `Number of ${title} with a problem`;
  return `Number of ${title} ${COUNT_WORDS[problem]}`;
}

export const countValueText = (count: number, quantity: number) => `${count} of ${quantity}`;

/** APG spinbutton keys (1.6): Up/Down by one, Home to 1, End to the full quantity. */
export function nextCount(key: string, count: number, quantity: number): number | null {
  if (key === 'ArrowUp') return Math.min(quantity, count + 1);
  if (key === 'ArrowDown') return Math.max(1, count - 1);
  if (key === 'Home') return 1;
  if (key === 'End') return quantity;
  return null;
}

export interface DishDraft {
  ticked: boolean;
  problem: DishProblem | null;
  count: number;
  gotInstead: string;
}

export interface FoodDraft {
  dishes: Record<string, DishDraft>;
  note: string;
}

export interface FormProblem {
  /** The id of the field the summary links to. */
  fieldId: string;
  message: string;
}

const joinNames = (names: readonly string[]) =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** The food form's problems, in reading order (1.10): nothing ticked, a problem per dish, the note. */
export function foodProblems(
  draft: FoodDraft,
  dishes: readonly { orderItemId: string; title: string }[],
  ids: {
    checkbox: (orderItemId: string) => string;
    problem: (orderItemId: string) => string;
    note: string;
  },
  demo = false,
): FormProblem[] {
  const ticked = dishes.filter((dish) => draft.dishes[dish.orderItemId]?.ticked);
  if (ticked.length === 0) {
    const first = dishes[0];
    return [
      {
        fieldId: first ? ids.checkbox(first.orderItemId) : ids.note,
        message: 'Tick at least one dish.',
      },
    ];
  }
  const problems: FormProblem[] = [];
  for (const dish of ticked) {
    if (!draft.dishes[dish.orderItemId]?.problem) {
      problems.push({
        fieldId: ids.problem(dish.orderItemId),
        message: `Choose what was wrong with ${dish.title}.`,
      });
    }
  }
  const needNote = ticked
    .filter((dish) => draft.dishes[dish.orderItemId]?.problem === 'other')
    .map((dish) => dish.title);
  if (!demo && needNote.length > 0 && draft.note.trim() === '') {
    problems.push({
      fieldId: ids.note,
      message: `Tell us what was wrong with ${joinNames(needNote)}.`,
    });
  }
  return problems;
}

export const summaryHeading = (count: number) =>
  `Check ${count === 1 ? '1 thing' : `${count} things`} before you send:`;

/** "912/1,000": shown from 90% of the limit. */
export function counterWords(length: number, max: number): string | null {
  if (length < Math.floor(max * 0.9) && length < max - 100) return null;
  return `${length.toLocaleString('en-US')}/${max.toLocaleString('en-US')}`;
}

// ------------------------------------------------------------------ sending (1.10)

export const SEND_WORDS = {
  offline: "You're offline.",
  dropped: "Couldn't send your request. Check your connection and try again.",
  other: "Couldn't send your request. Try again.",
  already: "You've already sent a request about this order.",
  sent: 'Request sent.',
  replySent: 'Reply sent.',
  messageSent: 'Message sent.',
  withdrawn: 'Request withdrawn.',
  raceAnswered: 'Foodz support answered your request a moment ago.',
  /** A message or reply to a request that changed meanwhile (the card's own words, gate S1). */
  messageRaced: "Your request changed a moment ago, so this wasn't sent. Check it and try again.",
  reportSent: 'Report sent. Thanks for telling us.',
} as const;

/** The daily limits carry the real wait (S8.3). */
export function limitWords(
  what: 'requests' | 'messages' | 'reports',
  retryAfterSeconds: number | undefined,
  phone: string,
): string {
  const wait = waitWords(retryAfterSeconds);
  const call = what === 'messages' ? '' : `, or call us on ${phone}`;
  return `You've sent a lot of ${what}${what === 'messages' ? '' : ' today'}. Try again in ${wait}${call}.`;
}

export function waitWords(seconds: number | undefined): string {
  const minutes = Math.max(1, Math.ceil((seconds ?? 3600) / 60));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

// ------------------------------------------------------------------ never arrived, courier, order help

export const PAID_CHOICES = [
  { value: 'yes', label: 'Yes, I paid' },
  { value: 'no', label: "No, I didn't pay" },
] as const;

export const REPORT_CHOICES: readonly { value: ReportCategory; label: string }[] = [
  { value: 'LATE', label: 'Very late' },
  { value: 'RUDE', label: 'Rude or threatening' },
  { value: 'UNSAFE_DRIVING', label: 'Unsafe driving' },
  { value: 'FOOD_TAMPERED', label: 'The food looked tampered with' },
  { value: 'EXTRA_MONEY', label: 'Asked me for extra money' },
  { value: 'OTHER', label: 'Something else' },
];
/** 1.16: "If you're in danger, call 911." under these two. */
export const DANGER_CATEGORIES: readonly ReportCategory[] = ['RUDE', 'UNSAFE_DRIVING'];

export function reportProblem(text: string): string | null {
  const length = text.trim().length;
  if (length === 0) return 'Tell us what happened.';
  if (length < 10) return 'Tell us a little more, at least 10 characters.';
  return null;
}

export const CANCEL_CHOICES: readonly { value: CancelAskReason; label: string }[] = [
  { value: 'mistake', label: 'I ordered by mistake' },
  { value: 'too-long', label: "It's taking too long" },
  { value: 'change', label: 'I need to change my order' },
  { value: 'other', label: 'Something else' },
];

/** S6.4 (lead decision): only after "The food looked tampered with". */
export const TAMPERED_NOTE = 'The food looked tampered with.';

// ------------------------------------------------------------------ Orders list (1.15)

/** "Refunded $23.53", "Credit $25.67", "More info needed". */
export function helpWord(help: OrderSummaryHelp | undefined): string | null {
  if (!help) return null;
  const amount = help.cents !== null ? ` ${formatPrice(help.cents)}` : '';
  switch (help.word) {
    case 'requested':
      return 'Help requested';
    case 'moreInfo':
      return 'More info needed';
    case 'refunding':
      return `Refunding${amount}`;
    case 'refunded':
      return `Refunded${amount}`;
    case 'credit':
      return `Credit${amount}`;
    case 'notApproved':
      return 'Not approved';
    case 'onHold':
      return 'On hold';
    default:
      return null;
  }
}

// ------------------------------------------------------------------ store credit (1.19, 1.20)

type Available = MyCredits['available'][number];
type Past = MyCredits['past'][number];

/** "From order 1042 · expires Nov 20, 2027" / "Left from your $8.00 credit · expires …". */
export function creditSourceWords(
  credit: Pick<Available, 'sourceOrderNumber' | 'parent' | 'expiresOnWords'>,
): string {
  const from = credit.parent
    ? `Left from your ${formatPrice(credit.parent.cents)} credit`
    : credit.sourceOrderNumber
      ? `From order ${credit.sourceOrderNumber}`
      : 'Foodz credit';
  return `${from} · expires ${credit.expiresOnWords}`;
}

export function pastCreditWords(credit: Past, dayWords: (iso: string) => string): string {
  if (credit.state === 'used')
    return credit.orderNumber ? `Used on order ${credit.orderNumber}` : 'Used';
  if (credit.state === 'expired') return `Expired ${dayWords(credit.at)}`;
  return `Removed by Foodz on ${dayWords(credit.at)}${credit.removedReasonWords ? `: ${credit.removedReasonWords}` : ''}`;
}

/** Spoken per row: "$25.67, from order 1042, expires Nov 20, 2027, available". */
export function creditSpoken(credit: Available): string {
  const from = credit.parent
    ? `left from your ${formatPrice(credit.parent.cents)} credit`
    : credit.sourceOrderNumber
      ? `from order ${credit.sourceOrderNumber}`
      : 'Foodz credit';
  const state = credit.hold ? `on hold for order ${credit.hold.orderNumber}` : 'available';
  return `${formatPrice(credit.cents)}, ${from}, expires ${credit.expiresOnWords}, ${state}`;
}

/** "Nov 19" in the store's time zone. */
export function shortDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone }).format(
    new Date(iso),
  );
}

/** "8:22 pm" in the store's time zone. */
export function clockOf(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone })
    .format(new Date(iso))
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
}

/** S5.4: "Your $8.00 credit covers the $6.99 of food. The $1.01 left goes back into…". */
export const creditLeftoverWords = (cents: number, leftoverCents: number) =>
  `Your ${formatPrice(cents)} credit covers the ${formatPrice(cents - leftoverCents)} of food. The ${formatPrice(leftoverCents)} left goes back into your store credit when this order is delivered.`;

/**
 * Why a message or reply wasn't sent, in the card's own words: a request that changed meanwhile
 * never shows the server's words (frontend gate S1).
 */
export function messageFailureWords(error: {
  code: string;
  message: string;
  fieldErrors?: Record<string, string[] | undefined>;
}): string {
  if (error.code === 'RATE_LIMITED') return error.message;
  if (error.code === 'OFFLINE' || error.code === 'TIMEOUT')
    return "Couldn't send your message. Check your connection and try again.";
  if (error.code === 'CASE_CHANGED') return SEND_WORDS.messageRaced;
  return error.fieldErrors?.text?.[0] ?? error.message;
}
