/*
 * When a campaign screen reads again (staff acceptance S10). A start or end is announced by the
 * job that records it, but a campaign whose job never came (seeded ones, or a missed step) is
 * recorded by the sweep, minutes late. A screen that knows the instant reads again just after
 * it, so the change shows at its time whoever records it.
 */

/** After the instant: the server works out a start or end from the schedule at once. */
const AFTER_MS = 750;
/** Never sooner: a clock a little ahead can't make the screen read over and over. */
const SOONEST_MS = 1_000;

/**
 * Milliseconds until the screen reads again: just after the soonest of `instants` still ahead
 * of the server's clock (`serverNow` of the last read, plus `elapsedMs` since it came), or
 * `every` when none comes sooner.
 */
export function refreshIn(
  instants: readonly (string | null | undefined)[],
  serverNow: string,
  elapsedMs: number,
  every: number,
): number {
  const now = Date.parse(serverNow) + Math.max(0, elapsedMs);
  if (Number.isNaN(now)) return every;
  let wait = every;
  for (const instant of instants) {
    const at = instant ? Date.parse(instant) : Number.NaN;
    if (Number.isNaN(at) || at <= now) continue;
    wait = Math.min(wait, at - now + AFTER_MS);
  }
  return Math.max(SOONEST_MS, wait);
}
