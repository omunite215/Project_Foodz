/*
 * The price field (F12.5 §2.1): what staff type ("13.99", "$13.99", "13") as whole cents. The
 * browser parses; the server only ever receives integer cents. Integer arithmetic only, so no
 * value is off by a cent through floating point.
 */

export const PRICE_INPUT_WORDS = 'Enter a price from $0.50 to $200.00, like 13.99.';

const MIN_CENTS = 50;
const MAX_CENTS = 20_000;

// One optional leading "$", digits, and at most two decimals. No signs, exponents or commas.
const PRICE = /^\$?\s*(\d*)(?:\.(\d{1,2}))?$/;

export function parsePriceInput(
  raw: string,
): { ok: true; cents: number } | { ok: false; words: string } {
  const refused = { ok: false as const, words: PRICE_INPUT_WORDS };
  const match = PRICE.exec(raw.trim());
  if (!match) return refused;
  const [, whole = '', fraction] = match;
  if (whole === '' && fraction === undefined) return refused;
  // More than six digits of dollars is far past the limit; don't let Number round it.
  if (whole.length > 6) return refused;
  const cents = Number(whole || '0') * 100 + Number((fraction ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents < MIN_CENTS || cents > MAX_CENTS) return refused;
  return { ok: true, cents };
}

/** Cents as the field shows them: 1399 → "13.99", 1300 → "13.00". */
export function priceInputOf(cents: number): string {
  const whole = Math.trunc(cents / 100);
  const rest = Math.abs(cents % 100);
  return `${whole}.${String(rest).padStart(2, '0')}`;
}
