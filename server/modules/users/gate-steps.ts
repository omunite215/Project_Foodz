import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { runAsSystem } from '@/server/db/context';
import { inngest } from '@/server/jobs/client';
import { userUnbanned } from '@/server/jobs/user-events';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { redis } from '@/server/redis';
import * as repo from './repo';

/*
 * The steps the sign-in machinery takes for a banned account (contract §4). Kept apart from the
 * rest of the module so the auth configuration can use them without importing itself back.
 */

export const BAN_SCREEN_COOKIE = 'foodz.ban_screen';
export const BAN_SCREEN_SECONDS = 120;

const tokenKey = (token: string) =>
  `ban-screen:${createHash('sha256').update(token).digest('hex')}`;

/**
 * K4.2: a ban whose end has passed by the database clock ends here, through the same record and
 * the same single history entry, before the library reads the account. True when it ended.
 */
export async function expireBanIfDue(userId: string): Promise<boolean> {
  const outcome = await runAsSystem('ban at sign-in', async (ctx) => {
    const r = await repo.expireBanIfDue(ctx, userId);
    // The same single entry the sleeper writes (K4.2).
    if (r.outcome === 'ended') {
      await audit(ctx, {
        action: 'user.ban-expired',
        targetType: 'user',
        targetId: userId,
        data: { banId: String(r.banId) },
      });
    }
    return r;
  });
  if (outcome.outcome !== 'ended') return false;
  try {
    await inngest.send(
      userUnbanned.create(
        {
          banId: String(outcome.banId),
          userId,
          how: 'expired',
          wasActive: true,
          at: new Date().toISOString(),
        },
        { id: `user-unbanned-${String(outcome.banId)}` },
      ),
    );
  } catch (error) {
    logger.error({ err: error, alert: 'users-event' }, 'could not queue the end of a ban');
  }
  return true;
}

/** S4.3: a single-use token for the ban screen after Google, held for two minutes. */
export async function issueBanScreenToken(userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await redis.set(tokenKey(token), userId, 'EX', BAN_SCREEN_SECONDS);
  return token;
}

/** The account a ban-screen token names, once; null for an unknown, used or old token. */
export async function takeBanScreenToken(token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return redis.getdel(tokenKey(token));
}
