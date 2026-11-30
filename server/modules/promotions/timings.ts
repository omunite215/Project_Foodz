import { isDeployedProduction } from '@/server/deployment';

type Env = Record<string, string | undefined>;

/*
 * F12's clock knobs (§23, Z18.1): the story's values, or shorter ones under F7's test-only flag
 * (`FOODZ_TEST_TIMING=1`), never on a production deployment. The database keeps the story's
 * values as the outer fences (the undo window is at most 10 seconds there too).
 */

export interface PromotionsTimings {
  /** How often the sweep does its work (the cron runs every minute). */
  sweepSeconds: number;
  /** The storefront snapshot's longest life without an epoch bump. */
  cacheMaxSeconds: number;
  /** Undo after a pause, an end now or a code switched off. */
  undoSeconds: number;
  /** U15: a declined card keeps a code that ended for this long. */
  retryMinutes: number;
}

export const PROMOTIONS_DEFAULTS: PromotionsTimings = {
  sweepSeconds: 300,
  cacheMaxSeconds: 60,
  undoSeconds: 10,
  retryMinutes: 15,
};

const KNOBS: Record<keyof PromotionsTimings, string> = {
  sweepSeconds: 'CAMPAIGN_SWEEP_SECONDS',
  cacheMaxSeconds: 'CATALOG_CACHE_MAX_SECONDS',
  undoSeconds: 'PROMO_UNDO_SECONDS',
  retryMinutes: 'PROMO_RETRY_MINUTES',
};

const KNOB_KEYS = ['sweepSeconds', 'cacheMaxSeconds', 'undoSeconds', 'retryMinutes'] as const;

const isOn = (value: string | undefined) => value === '1' || value === 'true';

export function promotionsTimings(env: Env = process.env): PromotionsTimings {
  const timings = { ...PROMOTIONS_DEFAULTS };
  if (!isOn(env.FOODZ_TEST_TIMING) || isDeployedProduction(env)) return timings;
  for (const key of KNOB_KEYS) {
    const raw = env[KNOBS[key]];
    if (raw === undefined || raw === '') continue;
    const value = Number(raw);
    // Shorten only: a knob can never make a window longer than the story's.
    if (Number.isFinite(value) && value >= 1 && value <= PROMOTIONS_DEFAULTS[key]) {
      timings[key] = value;
    }
  }
  return timings;
}
