import 'server-only';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import type { Prisma } from '@/server/db/generated/client';

export interface AuditEntry {
  action: string;
  targetType: string;
  targetId?: string;
  data?: Prisma.InputJsonValue;
  ip?: string;
  userAgent?: string;
}

/**
 * One tagged INSERT without RETURNING (F18 §7.2): a signed-out session can't read the row it
 * adds, so the id is never read back. The fill trigger sets the time, the subject and the demo
 * marks; an unknown client address is stored as NULL, never `unknown`.
 */
export async function insertAuditEntry(ctx: DbContext, entry: AuditEntry) {
  const actor = ctx.actor;
  const actorId = actor.kind === 'user' ? actor.userId : null;
  const actorRole = actor.kind === 'user' ? actor.role : actor.kind;
  const data = entry.data === undefined ? null : JSON.stringify(entry.data);
  const ip = entry.ip && entry.ip !== 'unknown' ? entry.ip : null;
  await db(ctx).$executeRaw`
    INSERT INTO audit_logs (actor_id, actor_role, action, target_type, target_id, data, ip, user_agent)
    VALUES (${actorId}::uuid, ${actorRole}, ${entry.action}, ${entry.targetType}, ${entry.targetId ?? null},
      ${data}::jsonb, ${ip}, ${entry.userAgent ?? null})`;
}

/** True when an entry for this action and target already carries `data[key] === value`. */
export async function hasAuditEntry(
  ctx: DbContext,
  entry: { action: string; targetId: string; key: string; value: string },
) {
  const row = await db(ctx).auditLog.findFirst({
    where: {
      action: entry.action,
      targetId: entry.targetId,
      data: { path: [entry.key], equals: entry.value },
    },
    select: { id: true },
  });
  return row !== null;
}
