import { isDeployedProduction } from '@/server/deployment';

type Env = Record<string, string | undefined>;

/** How long a menu change can be undone, in seconds (the story's value). */
export const MENU_UNDO_SECONDS = 10;

const isOn = (value: string | undefined) => value === '1' || value === 'true';

/**
 * The undo window, shortened by `MENU_UNDO_SECONDS` under the test-only flag
 * (`FOODZ_TEST_TIMING=1`). Never longer than the story's value, and never on a production
 * deployment.
 */
export function menuUndoSeconds(env: Env = process.env): number {
  if (!isOn(env.FOODZ_TEST_TIMING) || isDeployedProduction(env)) return MENU_UNDO_SECONDS;
  const raw = env.MENU_UNDO_SECONDS;
  if (raw === undefined || raw.trim() === '') return MENU_UNDO_SECONDS;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 1 && value <= MENU_UNDO_SECONDS
    ? value
    : MENU_UNDO_SECONDS;
}
