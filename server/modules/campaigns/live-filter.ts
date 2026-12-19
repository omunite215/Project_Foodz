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
