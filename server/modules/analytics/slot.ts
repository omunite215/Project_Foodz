import 'server-only';
import type { UserActor } from '@/server/auth/session';
import { limitKeyOf } from '@/server/limit-key';
import { inSlot } from '@/server/security/in-flight';

/** F17 L4: overview reads (sections, today, files) one caller may run at once. */
export const READS_AT_ONCE = 3;

/**
 * Runs one overview read in one of the caller's slots (a demo visitor counts on their own), so a
 * single account can't keep many pooled connections busy: each read may hold one for up to 25 s.
 * A browser tab runs its Server Actions one at a time, so only extra tabs or a script meet it.
 */
export async function overviewSlot<T>(actor: UserActor, work: () => Promise<T>): Promise<T> {
  return inSlot('analytics', await limitKeyOf(actor), READS_AT_ONCE, work);
}
