import 'server-only';
import { runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { redis } from '@/server/redis';
import * as repo from './repo';

/*
 * What every request needs from F11 (the session layer calls these, so nothing here imports the
 * auth configuration): whether a courier's ban waits for his delivery, and "last seen".
 */

const LAST_SEEN_SECONDS = 5 * 60;

/** Y1: whether the session behind a cookie still exists; an indexed lookup by its token. */
export async function sessionIsLive(token: string): Promise<boolean> {
  return runAsSystem('live session', (ctx) => repo.sessionIsLive(ctx, token));
}

/** K3.1: one indexed lookup, for partners only. */
export async function partnerBanWaits(userId: string): Promise<boolean> {
  return runAsSystem('pending ban', (ctx) => repo.hasPendingBan(ctx, userId));
}

/** U22: written at most every 5 minutes per account; a cache outage only skips a write. */
export async function noteLastSeen(userId: string): Promise<void> {
  try {
    const fresh = await redis.set(`last-seen:${userId}`, '1', 'EX', LAST_SEEN_SECONDS, 'NX');
    if (fresh !== 'OK') return;
    await runAsSystem('last seen', (ctx) => repo.touchLastSeen(ctx, userId));
  } catch (error) {
    logger.warn({ err: error }, 'could not note last seen');
  }
}
