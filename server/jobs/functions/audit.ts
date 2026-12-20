import 'server-only';
import {
  recordRetentionRun,
  RETENTION_MAX_STEPS,
  retentionStep,
  type RetentionTotals,
} from '@/server/modules/audit/retention';
import { inngest } from '../client';

/**
 * F18 §19: each night at 3:55 store time, the audit log keeps 13 months of entries and 90 days
 * of network details. Batches of 5,000 until both counts are 0 (at most 200 steps), then one
 * `audit.retention-run` entry with the counts.
 */
export const auditRetention = inngest.createFunction(
  {
    id: 'audit-retention',
    triggers: [{ cron: 'TZ=America/New_York 55 3 * * *' }],
    concurrency: { limit: 1 },
    retries: 3,
  },
  async ({ step }) => {
    const asOf = new Date(await step.run('as of', () => new Date().toISOString()));
    const totals: RetentionTotals = { removed: 0, cleared: 0, before: '', networkBefore: '' };
    for (let index = 0; index < RETENTION_MAX_STEPS; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one batch at a time, until both are 0
      const batch = await step.run(`batch ${index}`, async () => {
        const row = await retentionStep(asOf);
        return {
          removed: row.removed,
          cleared: row.cleared,
          floor: row.floor.toISOString(),
          networkFloor: row.networkFloor.toISOString(),
        };
      });
      totals.removed += batch.removed;
      totals.cleared += batch.cleared;
      totals.before = batch.floor;
      totals.networkBefore = batch.networkFloor;
      if (batch.removed === 0 && batch.cleared === 0) break;
    }
    await step.run('record', () => recordRetentionRun(asOf, totals));
    return { removed: totals.removed, cleared: totals.cleared };
  },
);
