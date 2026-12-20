import 'server-only';
import type { DbContext } from '@/server/db/context';
import { logger } from '@/server/logger';
import { requestInfo } from '@/server/request';
import { fitAuditData } from './fit';
import { type AuditEntry, hasAuditEntry, insertAuditEntry } from './repo';

/**
 * Records a privileged or security-relevant action in the append-only audit log. Runs in the
 * caller's transaction, so the entry is saved only if the action itself succeeds.
 */
export async function audit(ctx: DbContext, entry: Omit<AuditEntry, 'ip' | 'userAgent'>) {
  let ip: string | undefined;
  let userAgent: string | undefined;
  try {
    ({ ip, userAgent } = await requestInfo());
  } catch {
    // Background jobs have no request; the actor is enough.
  }
  // Over the database's 8 KB check, the entry keeps its key names, and the action still commits.
  const fitted = fitAuditData(entry.data);
  if (fitted.truncated) {
    logger.warn(
      { action: entry.action, bytes: fitted.bytes },
      'audit data over 8 KB; stored truncated',
    );
  }
  await insertAuditEntry(ctx, { ...entry, data: fitted.data, ip, userAgent });
}

/**
 * `audit`, once per `data[key]`: a retried job that meets the same outside record again (the
 * same Stripe refund, say) doesn't log it twice.
 */
export async function auditOnce(
  ctx: DbContext,
  entry: Omit<AuditEntry, 'ip' | 'userAgent'> & { targetId: string },
  key: string,
) {
  const data = entry.data;
  const value =
    typeof data === 'object' && data !== null && !Array.isArray(data)
      ? Reflect.get(data, key)
      : undefined;
  if (
    typeof value === 'string' &&
    (await hasAuditEntry(ctx, { action: entry.action, targetId: entry.targetId, key, value }))
  ) {
    return false;
  }
  await audit(ctx, entry);
  return true;
}
