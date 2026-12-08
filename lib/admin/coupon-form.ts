import type { Cuisine } from '@/server/db/enums';
import {
  type CouponTermsForm,
  type CouponTermsInput,
  couponTermsInput,
} from '@/server/modules/coupons/schema';
import { COUPON_REFUSALS, termsProblemWords } from '@/server/modules/coupons/text';

/*
 * The coupon editor's form (F12 design 6.2): money typed as dollars ("25.00"), limits as plain
 * numbers or empty for none, dates as Boston wall clock. It becomes the terms the server checks
 * (§11.1); every problem the schema can name is named here first, on its field.
 */

export interface CouponFormValues {
  code: string;
  generated: boolean;
  description: string;
  kind: 'percent' | 'amount' | 'freeDelivery';
  percent: string;
  upTo: string;
  amount: string;
  cuisineMode: 'every' | 'chosen';
  cuisines: Cuisine[];
  minimum: string;
  who: 'everyone' | 'firstOrder';
  usageLimit: string;
  perUserLimit: string;
  startKind: 'now' | 'at' | 'keep';
  startDate: string;
  startTime: string;
  startFold: '' | 'first' | 'second';
  endKind: 'none' | 'at';
  endDate: string;
  endTime: string;
  endFold: '' | 'first' | 'second';
  /** A new coupon only: on (default) or off (A112.1). */
  on: boolean;
}

export const EMPTY_COUPON: CouponFormValues = {
  code: '',
  generated: false,
  description: '',
  kind: 'percent',
  percent: '',
  upTo: '',
  amount: '',
  cuisineMode: 'every',
  cuisines: [],
  minimum: '0.00',
  who: 'everyone',
  usageLimit: '',
  perUserLimit: '',
  startKind: 'now',
  startDate: '',
  startTime: '',
  startFold: '',
  endKind: 'none',
  endDate: '',
  endTime: '',
  endFold: '',
  on: true,
};

/** Cents as the field shows them: 2500 → "25.00". */
export const dollars = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));

/** "25", "25.0", "$25.00" → 2500; anything else → NaN (the schema then names the problem). */
export function centsOf(text: string): number {
  const clean = text.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return Number.NaN;
  return Math.round(Number(clean) * 100);
}

const limitOf = (text: string): number | null => {
  const clean = text.trim();
  if (clean === '') return null;
  return /^\d+$/.test(clean) ? Number(clean) : Number.NaN;
};

/**
 * The form's values for saved terms. `existing` keeps the start as it is ("keep"); a duplicate
 * starts now and gets an empty code (A112.7).
 */
export function couponValuesFrom(
  terms: CouponTermsForm,
  mode: 'existing' | 'duplicate',
): CouponFormValues {
  const discount = terms.discount;
  return {
    ...EMPTY_COUPON,
    code: mode === 'duplicate' ? '' : terms.code,
    description: terms.description ?? '',
    kind: discount.kind,
    percent: discount.kind === 'percent' ? String(discount.percent) : '',
    upTo: discount.kind === 'percent' ? dollars(discount.maxCents) : '',
    amount: discount.kind === 'amount' ? dollars(discount.cents) : '',
    cuisineMode: terms.cuisines.length > 0 ? 'chosen' : 'every',
    cuisines: terms.cuisines,
    minimum: dollars(terms.minSubtotalCents),
    who: terms.who,
    usageLimit: terms.usageLimit === null ? '' : String(terms.usageLimit),
    perUserLimit: terms.perUserLimit === null ? '' : String(terms.perUserLimit),
    startKind: mode === 'existing' ? 'keep' : 'now',
    startDate: mode === 'existing' ? terms.starts.date : '',
    startTime: mode === 'existing' ? terms.starts.time : '',
    startFold: '',
    endKind: terms.ends ? 'at' : 'none',
    endDate: terms.ends?.date ?? '',
    endTime: terms.ends?.time ?? '',
    endFold: terms.ends?.fold ?? '',
  };
}

const fold = (value: '' | 'first' | 'second') => (value ? { fold: value } : {});

/** The terms as sent (unchecked); the preview takes them as they are. */
export function termsOf(values: CouponFormValues): unknown {
  const discount =
    values.kind === 'percent'
      ? {
          kind: 'percent' as const,
          percent: limitOf(values.percent) ?? Number.NaN,
          maxCents: values.upTo.trim() === '' ? null : centsOf(values.upTo),
        }
      : values.kind === 'amount'
        ? { kind: 'amount' as const, cents: centsOf(values.amount) }
        : { kind: 'freeDelivery' as const };
  return {
    code: { value: values.code, generated: values.generated },
    description: values.description,
    discount,
    cuisines: values.cuisineMode === 'every' ? [] : values.cuisines,
    minSubtotalCents: values.minimum.trim() === '' ? 0 : centsOf(values.minimum),
    who: values.who,
    usageLimit: limitOf(values.usageLimit),
    perUserLimit: values.who === 'firstOrder' ? 1 : limitOf(values.perUserLimit),
    starts:
      values.startKind === 'at'
        ? { kind: 'at', date: values.startDate, time: values.startTime, ...fold(values.startFold) }
        : { kind: values.startKind },
    ends:
      values.endKind === 'at'
        ? { kind: 'at', date: values.endDate, time: values.endTime, ...fold(values.endFold) }
        : { kind: 'none' },
  };
}

/** The form's sections, in order, for the error summary. */
export const COUPON_FIELD_LABELS: Record<string, string> = {
  code: 'Code',
  description: 'What customers read',
  percent: 'Percent off',
  upTo: 'Up to',
  amount: 'Amount off',
  cuisines: 'Dishes it covers',
  minimum: 'Minimum order',
  usageLimit: 'Uses in total',
  perUserLimit: 'Uses per customer',
  starts: 'Starts',
  ends: 'Ends',
};

/** A schema path ("discount.maxCents") or a server field as the form's key. */
export function couponFieldOf(path: string): string {
  if (path.startsWith('code')) return 'code';
  if (path === 'discount.percent') return 'percent';
  if (path === 'discount.maxCents') return 'upTo';
  if (path === 'discount.cents') return 'amount';
  if (path.startsWith('discount')) return 'percent';
  if (path === 'minSubtotalCents') return 'minimum';
  if (path.startsWith('starts')) return 'starts';
  if (path.startsWith('ends')) return 'ends';
  return path;
}

export type CouponProblems = { field: string; label: string; words: string }[];

export function couponProblemsOf(fields: Record<string, string>): CouponProblems {
  const order = Object.keys(COUPON_FIELD_LABELS);
  return Object.entries(fields)
    .map(([field, words]) => ({ field, label: COUPON_FIELD_LABELS[field] ?? field, words }))
    .toSorted((a, b) => order.indexOf(a.field) - order.indexOf(b.field));
}

/**
 * The checked terms, or every problem on its field (design 6.2's words). Refusals the form can
 * know are named here too, before the review: `CREDIT-` and a total below `usedCount`, the uses
 * already made (staff acceptance N9). A code already taken needs the server, at the review.
 */
export function checkCoupon(
  values: CouponFormValues,
  { usedCount = 0 }: { usedCount?: number } = {},
):
  | { ok: true; terms: CouponTermsInput }
  | { ok: false; fields: Record<string, string>; problems: CouponProblems } {
  const fields: Record<string, string> = {};
  if (values.cuisineMode === 'chosen' && values.cuisines.length === 0) {
    fields.cuisines = 'Choose at least one cuisine.';
  }
  if (values.startKind === 'at' && (!values.startDate || !values.startTime)) {
    fields.starts = values.startDate ? 'Enter a start time.' : 'Enter a start date.';
  }
  if (values.endKind === 'at' && (!values.endDate || !values.endTime)) {
    fields.ends = values.endDate ? 'Enter an end time.' : 'Enter an end date.';
  }
  const parsed = couponTermsInput.safeParse(termsOf(values));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = couponFieldOf(issue.path.join('.'));
      fields[field] ??= issue.message.startsWith('Invalid') ? genericWords(field) : issue.message;
    }
  }
  if (values.code.trim().toUpperCase().startsWith('CREDIT-')) {
    fields.code ??= termsProblemWords({ field: 'code', code: 'CODE_RESERVED' });
  }
  const total = limitOf(values.usageLimit);
  if (total !== null && total > 0 && total < usedCount) {
    fields.usageLimit ??= COUPON_REFUSALS.belowUses(usedCount);
  }
  if (Object.keys(fields).length > 0 || !parsed.success) {
    return { ok: false, fields, problems: couponProblemsOf(fields) };
  }
  return { ok: true, terms: parsed.data };
}

function genericWords(field: string): string {
  switch (field) {
    case 'percent':
      return 'Enter a whole number from 1 to 100.';
    case 'upTo':
      return 'Enter an amount from $0.50 to $500.00.';
    case 'amount':
      return 'Enter an amount from $0.50 to $100.00.';
    case 'minimum':
      return 'Enter an amount from $0 to $500.';
    case 'usageLimit':
    case 'perUserLimit':
      return 'Enter 1 or more, or leave it empty.';
    case 'starts':
      return 'Enter a start date.';
    case 'ends':
      return 'Enter an end date.';
    default:
      return 'Check this field.';
  }
}

/** Whether only "What customers read" changed (design 6.4: such edits save straight away). */
export function onlyDescriptionChanged(a: CouponFormValues, b: CouponFormValues): boolean {
  return (
    a.description !== b.description &&
    JSON.stringify({ ...a, description: '' }) === JSON.stringify({ ...b, description: '' })
  );
}

/** A112.3: a short code with no limits is easy to guess or share. */
export const guessable = (values: CouponFormValues) =>
  values.code.trim().length > 0 &&
  values.code.replace(/[\s-]/g, '').length < 8 &&
  values.usageLimit.trim() === '' &&
  values.perUserLimit.trim() === '' &&
  values.who === 'everyone';

/** "Saved as KBBQ5" when the typed code reads differently once normalised. */
export function normalisedWords(typed: string): string | null {
  const normal = typed.normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  return typed.trim() && normal !== typed ? `Saved as ${normal}` : null;
}

/** Money as a description names it: "$5" for whole dollars, "$7.50" otherwise. */
const moneyWords = (cents: number) =>
  cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;

/** "$5" or "$5.00" in the words, but not "$50" or "$5.50". */
function namesMoney(words: string, cents: number): boolean {
  const amount =
    cents % 100 === 0 ? `${cents / 100}(?:\\.00)?` : (cents / 100).toFixed(2).replace('.', '\\.');
  return new RegExp(`\\$${amount}(?!\\d|\\.\\d)`).test(words);
}

/** "20%" or "20 %" in the words, but not "120%". */
const namesPercent = (words: string, percent: number) =>
  new RegExp(`(?<![\\d.])${percent}\\s?%`).test(words);

/**
 * The review's warning when "What customers read" still names a value the change replaces: the
 * amount off, the percent or the minimum (lead decision Q1). It warns; the save goes on.
 */
export function staleWordsWarning(
  saved: CouponFormValues,
  values: CouponFormValues,
): string | null {
  const words = values.description;
  const old: string[] = [];
  if (saved.kind === 'amount' && values.kind === 'amount') {
    const before = centsOf(saved.amount);
    if (before !== centsOf(values.amount) && before > 0 && namesMoney(words, before)) {
      old.push(moneyWords(before));
    }
  }
  if (saved.kind === 'percent' && values.kind === 'percent') {
    const before = Number(saved.percent);
    if (saved.percent !== values.percent && Number.isInteger(before) && before > 0) {
      if (namesPercent(words, before)) old.push(`${before}%`);
    }
  }
  const minimum = centsOf(saved.minimum);
  if (minimum !== centsOf(values.minimum) && minimum > 0 && namesMoney(words, minimum)) {
    old.push(moneyWords(minimum));
  }
  if (old.length === 0) return null;
  return `What customers read still names ${[...new Set(old)].join(' and ')}: '${words.trim()}'. Keep editing to change it, or save as it is.`;
}
