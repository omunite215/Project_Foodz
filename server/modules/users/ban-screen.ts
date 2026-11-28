import 'server-only';
import { cookies } from 'next/headers';
import { isRole } from '@/server/auth/roles';
import { runAsSystem } from '@/server/db/context';
import { logger } from '@/server/logger';
import { getStoreStatus } from '@/server/modules/menu/service';
import { BAN_SCREEN_COOKIE, takeBanScreenToken } from './gate-steps';
import * as repo from './repo';
import { type BanScreen, banScreenKind } from './schema';
import { dateTimeWords } from './text';

/*
 * S1.2 to S1.4: the ban screen's lines exist only in the answer to the right password, or once
 * after Google through a single-use token. Never a staff name, a note, a case or an order.
 */

export async function banScreenForUser(
  userId: string,
  now = new Date(),
): Promise<BanScreen | null> {
  const ban = await runAsSystem('ban screen', (ctx) => repo.banScreen(ctx, userId));
  if (!ban) return null;
  const { timeZone } = await getStoreStatus(now);
  const since = dateTimeWords(ban.since, timeZone);
  const until = ban.until
    ? dateTimeWords(ban.until, timeZone)
    : { words: 'No end date', spoken: 'No end date' };
  return {
    kind: banScreenKind(isRole(ban.role) ? ban.role : 'customer'),
    since: new Date(ban.since).toISOString(),
    until: ban.until ? new Date(ban.until).toISOString() : null,
    reason: ban.reason,
    sinceWords: since.words,
    sinceSpoken: since.spoken,
    untilWords: until.words,
    untilSpoken: until.spoken,
  };
}

/** After the right password met a banned account (the library checks the password first). */
export async function banScreenForEmail(email: string): Promise<BanScreen | null> {
  try {
    const userId = await runAsSystem('ban screen', (ctx) => repo.findUserIdByEmail(ctx, email));
    return userId ? await banScreenForUser(userId) : null;
  } catch (error) {
    // The sign-in page falls back to the plain suspended message.
    logger.warn({ err: error }, 'could not read the ban screen');
    return null;
  }
}

/** S4.3: the ban screen Google's sign-in left for this browser, once. */
export async function banScreenFromCookie(): Promise<BanScreen | null> {
  const jar = await cookies();
  const token = jar.get(BAN_SCREEN_COOKIE)?.value;
  if (!token) return null;
  jar.delete({ name: BAN_SCREEN_COOKIE, path: '/sign-in' });
  const userId = await takeBanScreenToken(token);
  return userId ? banScreenForUser(userId) : null;
}
