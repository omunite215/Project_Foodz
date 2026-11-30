/**
 * A campaign that shows at `at` (F12 §22.1): published, not paused, not ended early, inside its
 * window. The storefront and the cart's offers read campaigns through it; row-level security
 * gives visitors the same set.
 */
export function liveCampaignWhere(at: Date) {
  return {
    publishedAt: { not: null },
    pausedAt: null,
    endedEarlyAt: null,
    startsAt: { lte: at },
    endsAt: { gt: at },
  } as const;
}

/** How far the database's clock may run ahead of this server's before a start is left out. */
const CLOCK_SLACK_MS = 60_000;

/**
 * The cached storefront snapshot's campaigns: those live at `at`, and also those whose start the
 * database has reached while this server's clock is a moment behind. A visitor's read is held to
 * campaigns live by the database's clock (row-level security), and each page decides at its own
 * clock which of them run, so "Go live now" is never left out of a snapshot cached for a minute.
 */
export function snapshotCampaignWhere(at: Date) {
  return {
    ...liveCampaignWhere(at),
    startsAt: { lte: new Date(at.getTime() + CLOCK_SLACK_MS) },
  } as const;
}
