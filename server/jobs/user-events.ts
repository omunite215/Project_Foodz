import 'server-only';
import { eventType } from 'inngest';
import { z } from 'zod';

/*
 * Domain events of bans, role changes and staff sign-outs (F11 contract §19). Payloads carry ids,
 * kinds and instants only: never a reason, a note, a name or an address. Each job reads what it
 * needs itself.
 */

const instant = z.iso.datetime();

/** A ban became active (at once, or when a waiting one started): its effects run once. */
export const userBanned = eventType('user.banned', {
  schema: z.object({ banId: z.uuid(), userId: z.uuid(), at: instant }).strict(),
});

/** A ban waits for the courier's delivery to end, or for its cap. */
export const userBanPending = eventType('user.ban-pending', {
  schema: z
    .object({ banId: z.uuid(), userId: z.uuid(), deliveryId: z.uuid(), capAt: instant })
    .strict(),
});

/** A ban has an end (new, or moved): the sleeper for this version ends it then. */
export const userBanScheduled = eventType('user.ban-scheduled', {
  schema: z.object({ banId: z.uuid(), version: z.int().min(0), endsAt: instant }).strict(),
});

/** A ban ended: lifted, on its own, undone, or cancelled before it started. */
export const userUnbanned = eventType('user.unbanned', {
  schema: z
    .object({
      banId: z.uuid(),
      userId: z.uuid(),
      how: z.enum(['lifted', 'expired', 'undone', 'cancelled']),
      wasActive: z.boolean(),
      at: instant,
    })
    .strict(),
});

/** Every session of an account ended without a ban (a role change, staff's sign-out everywhere). */
export const userSessionsEnded = eventType('user.sessions-ended', {
  schema: z
    .object({
      userId: z.uuid(),
      cause: z.enum(['role', 'sign-out-everywhere']),
      eventId: z.uuid(),
      partnerId: z.uuid().nullable(),
      at: instant,
    })
    .strict(),
});

export const USER_EMAIL_KINDS = [
  'banned',
  'active-again',
  'undone',
  'changed',
  'signed-out-everywhere',
  'staff-access-granted',
  'staff-access-removed',
  'staff-role-changed',
] as const;
export type UserEmailKind = (typeof USER_EMAIL_KINDS)[number];

/** One email about the account, rendered from the database (the payload carries no address). */
export const userEmailRequested = eventType('user.email-requested', {
  schema: z
    .object({
      userId: z.uuid(),
      banId: z.uuid().nullable(),
      kind: z.enum(USER_EMAIL_KINDS),
      /** What it reports: a ban, a change of it, or a history entry; makes the event id unique. */
      eventId: z.string().min(1).max(120),
    })
    .strict(),
});
