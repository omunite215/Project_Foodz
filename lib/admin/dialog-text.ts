import { formatPrice } from '../format';

/*
 * The staff decision dialogs' words and the one sum they may do (F10 design 3.15 to 3.22): the
 * preview total of the choices made in the dialog, in integer cents (F9 D27); the server checks it
 * again. Figures and halves come from the server.
 */

export type LineChoice = 'all' | 'half' | 'none' | 'other';

export interface DialogLine {
  figureCents: number;
  halfCents: number;
}

/** Half a figure, rounded half up, as the server halves it (M1.3): 2,353 → 1,177. */
export const halfCentsOf = (figure: number) => Math.floor((figure + 1) / 2);

/** Cents a line's choice gives, or null while it has no valid amount. */
export function choiceCents(
  line: DialogLine,
  choice: LineChoice | null,
  otherText: string,
): number | null {
  if (choice === null) return null;
  if (choice === 'all') return line.figureCents;
  if (choice === 'half') return line.halfCents;
  if (choice === 'none') return 0;
  const cents = parseAmount(otherText);
  return cents !== null && cents <= line.figureCents ? cents : null;
}

/** "6.50" → 650; anything else (two decimals at most, no sign) → null. */
export function parseAmount(text: string): number | null {
  const trimmed = text.trim().replace(/^\$/, '');
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole = '0', fraction = ''] = trimmed.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

/** The preview total, or null while any line is incomplete. */
export function previewTotal(parts: readonly (number | null)[]): number | null {
  if (parts.some((part) => part === null)) return null;
  return parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
}

/**
 * The primary button (design 3.15): what pressing it does, in money; a neutral "Decide" until
 * every dish has a choice (null total).
 */
export function decideActionLabel(
  total: number | null,
  route: 'card' | 'credit' | 'sample' | 'demo',
  creditInstead: boolean,
): string {
  if (total === null) return 'Decide';
  if (total === 0) return 'Reject request';
  if (route === 'card' && !creditInstead) return `Refund ${formatPrice(total)} to card`;
  if (route === 'sample') return `Approve ${formatPrice(total)}`;
  return `Approve ${formatPrice(total)} as credit`;
}

/** A73.6: SUPPORT's cap, said in the dialog as soon as the total passes it. */
export const overCapWords = (capCents: number) =>
  `Approvals over ${formatPrice(capCents)} need an admin.`;

/**
 * The decide dialog's outcome lines over SUPPORT's cap (A73.6): why the button asks an admin,
 * first, then what the admin's approval would do.
 */
export const withCapLine = (lines: readonly string[], capCents: number | null, overCap: boolean) =>
  overCap && capCents !== null ? [overCapWords(capCents), ...lines] : [...lines];

/** "Partly approved · $25.67 of $37.43" or "Approved · $37.43" (what the customer will see). */
export function customerSeesWords(total: number, asked: number, message: string): string {
  const head =
    total >= asked
      ? `Approved · ${formatPrice(total)}`
      : `Partly approved · ${formatPrice(total)} of ${formatPrice(asked)}`;
  return message.trim() ? `${head} · ${message.trim()}` : head;
}

/** The text check the dialogs run before sending (10 to max, or empty when optional). */
export function textProblem(
  text: string,
  { required, min = 10, max }: { required: boolean; min?: number; max: number },
  words: { empty: string; short?: string },
): string | null {
  const length = text.trim().length;
  if (length === 0) return required ? words.empty : null;
  if (length < min) return words.short ?? `Write at least ${min} characters.`;
  if (length > max) return `Keep it to ${max} characters.`;
  return null;
}

export const ADDED_REASON_LABELS = {
  late: 'Late',
  courier: 'The courier',
  'dish-problem': 'A problem with a dish',
  goodwill: 'Goodwill',
} as const;

export const DISMISS_LABELS = {
  'not-supported': 'Not supported by the evidence',
  'not-about-courier': 'Not about the courier',
  duplicate: 'Duplicate',
  other: 'Other',
} as const;

export const REMOVE_LABELS = {
  'given-by-mistake': 'Given by mistake',
  'replaced-by-card-refund': 'Replaced by a card refund',
  other: 'Other',
} as const;

export const CANT_CANCEL_LABELS = {
  'almost-finished': 'The kitchen has almost finished your order.',
  'on-its-way': 'Your order is already on its way.',
  other: 'Other',
} as const;

export const CLOSE_PRESET_LABELS = {
  noted: "Thanks for telling us. We've noted it.",
  'pay-added': "We've added pay for the wait.",
  'spoke-to-customer': "We've spoken to the customer.",
  'told-kitchen': "We've passed this to the kitchen.",
} as const;

/** The limits carry the real wait (A82.4). */
export function limitWords(code: string, message: string): string {
  if (code === 'LIMIT_REACHED')
    return "You've approved 60 refunds this hour. Ask an admin to take over.";
  return message;
}
