/*
 * The announcement bars a visitor closed this visit (F12 §8.4, gap 3): a session cookie holding
 * campaign ids, newest last, at most 20 and 800 bytes. The server render and the browser parse it
 * the same way, so a closed bar never flashes back on the next page.
 */

export const CLOSED_BARS_COOKIE = 'foodz_bar';
export const CLOSED_BARS_MAX = 20;
export const CLOSED_BARS_MAX_BYTES = 800;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The well-formed ids in a cookie value, in order, without repeats; anything else is dropped. */
export function parseClosedBars(value: string | null | undefined): string[] {
  if (!value) return [];
  const ids: string[] = [];
  for (const part of value.split(',')) {
    const id = part.trim().toLowerCase();
    if (UUID.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids.slice(-CLOSED_BARS_MAX);
}

/** The cookie value after closing `id`: it moves to the end; the oldest go past 20. */
export function closeBar(value: string | null | undefined, id: string): string {
  const next = parseClosedBars(value).filter((existing) => existing !== id.toLowerCase());
  if (UUID.test(id.toLowerCase())) next.push(id.toLowerCase());
  let kept = next.slice(-CLOSED_BARS_MAX);
  while (kept.join(',').length > CLOSED_BARS_MAX_BYTES) kept = kept.slice(1);
  return kept.join(',');
}

export function isBarClosed(value: string | null | undefined, id: string): boolean {
  return parseClosedBars(value).includes(id.toLowerCase());
}
