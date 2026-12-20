import { SUPPRESS_BELOW } from '@/lib/analytics/sections';

/*
 * Small counts for CONTENT_EDITOR (F16 contract §5.3, AN13.2, U16). Applied on the server before
 * the payload is built, so the browser never receives the number: a figure from fewer than 5
 * orders, and every money figure from the same orders, becomes `{ suppressed: true }`. ADMIN
 * and SUPPORT get exact counts; they can open the orders anyway.
 *
 * Accepted residual risk (F16 security L3, decided in F19): suppression holds one view at a
 * time, so an editor who subtracts two ranges (day D to D+k, then to D+k+1) or two cuisine
 * filters can work out a small count. The figures are dish and code totals, never a customer's,
 * and rounding every editor count to 5 would blur the figures editors plan campaigns with.
 */

export const SUPPRESSED = { suppressed: true } as const;
export type Suppressed = typeof SUPPRESSED;

/** True when a figure from this many orders can't be shown to a role without `read-service`. */
export const tooFewOrders = (orders: number, exact: boolean) => !exact && orders < SUPPRESS_BELOW;

/** The figure itself, or the suppressed marker. */
export function shown<T>(value: T, orders: number, exact: boolean): T | Suppressed {
  return tooFewOrders(orders, exact) ? SUPPRESSED : value;
}

/**
 * The next-smallest rule. `orders[i]` is row i's order count and `covered` the rows a visible
 * sum covers (Dishes' "Every other dish"). A row is hidden when it has fewer than 5 orders.
 * When the sum covers exactly one hidden row, the sum minus the visible rows would give it
 * away, so the next smallest visible covered row is hidden too, or the sum itself when there's
 * none; repeated until nothing changes. Returns which rows are hidden and whether the sum is.
 */
export function suppressSet(
  orders: readonly number[],
  covered: readonly number[],
  exact: boolean,
): { hidden: Set<number>; sumHidden: boolean } {
  const hidden = new Set<number>();
  if (exact) return { hidden, sumHidden: false };
  orders.forEach((count, index) => {
    if (count < SUPPRESS_BELOW) hidden.add(index);
  });
  let sumHidden = false;
  for (;;) {
    const coveredHidden = covered.filter((index) => hidden.has(index));
    if (sumHidden || coveredHidden.length !== 1) break;
    const visible = covered
      .filter((index) => !hidden.has(index))
      .toSorted((a, b) => (orders[a] ?? 0) - (orders[b] ?? 0));
    const next = visible[0];
    if (next === undefined) sumHidden = true;
    else hidden.add(next);
  }
  return { hidden, sumHidden };
}

/** Every number anywhere in a payload, for the tests that walk CONTENT_EDITOR's JSON. */
export function numbersIn(value: unknown, path = '$'): { path: string; value: number }[] {
  if (typeof value === 'number') return [{ path, value }];
  if (Array.isArray(value))
    return value.flatMap((item, index) => numbersIn(item, `${path}[${index}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => numbersIn(item, `${path}.${key}`));
  }
  return [];
}
