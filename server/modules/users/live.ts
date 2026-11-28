import 'server-only';
import { channels } from '@/lib/realtime/channels';
import { publish } from '@/server/realtime/pusher';

/*
 * F11's realtime (contract §6). Payloads carry no reason and no text. Signed-out clients stop
 * hearing anything within 60 seconds because private channels are renewed every 30 (channels.ts),
 * and no new period can be authorised without a session.
 */

/** Y3.1: open tabs and the partner app show the signed-out notice. */
export async function announceSessionEnded(
  userId: string,
  partnerId: string | null,
  at = new Date(),
) {
  const payload = { at: at.toISOString() };
  await publish(channels.user(userId), 'session.ended', payload);
  if (partnerId) await publish(channels.partner(partnerId), 'session.ended', payload);
}

/** A86.8: open lists patch the row; staff rows go only where staff may be seen (U16). */
export async function announceUserChanged(userId: string, staff: boolean, at = new Date()) {
  await publish(staff ? channels.usersStaff : channels.users, 'users.changed', {
    id: userId,
    at: at.toISOString(),
  });
}
