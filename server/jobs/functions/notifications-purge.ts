import 'server-only';
import { PURGE_BATCH, purgeOldRows } from '@/server/modules/notifications/service';
import { inngest } from '../client';

/** At most this many steps per table a night (100,000 rows); the rest go the next night. */
const MAX_STEPS = 100;

/**
 * F17 §5: each night at 3:40 store time, notices and email log rows older than 90 days go, a
 * thousand at a time, counted only.
 */
export const notificationsPurge = inngest.createFunction(
  {
    id: 'notifications-purge',
    triggers: [{ cron: 'TZ=America/New_York 40 3 * * *' }],
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ step }) => {
    const counts = { notifications: 0, email_log: 0 };
    for (const table of ['notifications', 'email_log'] as const) {
      for (let index = 0; index < MAX_STEPS; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one step at a time, until a short batch
        const deleted = await step.run(`purge ${table} ${index}`, () => purgeOldRows(table));
        counts[table] += deleted;
        if (deleted < PURGE_BATCH) break;
      }
    }
    return counts;
  },
);
