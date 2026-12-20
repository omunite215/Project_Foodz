import 'server-only';
import type { UserActor } from '@/server/auth/session';
import { networkOf } from '@/server/client-ip';
import { requestInfo } from '@/server/request';
import { enforceRateLimit, type RateLimitPolicy } from '@/server/security/rate-limit';

type Caller = Pick<UserActor, 'userId' | 'isDemo'>;

/**
 * The key a signed-in caller's limits count under: the account. A shared demo account is used by
 * every visitor at once, so one visitor could use up the reads for all the others (F12.5 L3);
 * its limits count per visitor network instead (an IPv4 address or an IPv6 /64). Not per
 * session: anyone can sign in to a demo account again and again, and each new session would
 * bring a fresh set of limits and overview slots.
 */
export async function limitKeyOf(caller: Caller): Promise<string> {
  if (!caller.isDemo) return `user:${caller.userId}`;
  const request = await requestInfo();
  return `demo:${caller.userId}:${networkOf(request.ip)}`;
}

/**
 * A page's own server-side read, counted against the same limit as the action or route its list
 * calls afterwards (F12.5 L1), so the address bar is no way around it. Throws the 429 when over.
 */
export async function limitedRead<T>(
  policy: RateLimitPolicy,
  caller: Caller,
  read: () => Promise<T>,
): Promise<T> {
  await enforceRateLimit(policy, await limitKeyOf(caller));
  return read();
}
