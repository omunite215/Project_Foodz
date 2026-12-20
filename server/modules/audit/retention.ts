import 'server-only';
import { runAsSystem } from '@/server/db/context';
import { audit } from './service';
import * as repo from './repo';

/*
 * F18 §19: the nightly cleanup. Entries older than 13 months go and network details older than
 * 90 days are cleared, in batches, through the one definer function only the system may call;
 * then one `audit.retention-run` entry says what it did (counts only).
 */

export const RETENTION_BATCH = 5000;
export const RETENTION_MAX_STEPS = 200;

const storeDate = (at: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);

/** One batch, as the system. */
export function retentionStep(asOf: Date) {
  return runAsSystem(`audit-retention ${storeDate(asOf)}`, (ctx) =>
    repo.retentionBatch(ctx, asOf, RETENTION_BATCH),
  );
}

export interface RetentionTotals {
  removed: number;
  cleared: number;
  before: string;
  networkBefore: string;
}

/** The run's entry, written once at the end. */
export function recordRetentionRun(asOf: Date, totals: RetentionTotals) {
  return runAsSystem(`audit-retention ${storeDate(asOf)}`, (ctx) =>
    audit(ctx, {
      action: 'audit.retention-run',
      targetType: 'audit_log',
      data: { ...totals },
    }),
  );
}
