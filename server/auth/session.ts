import 'server-only';
import { getSessionCookie } from 'better-auth/cookies';
import { headers } from 'next/headers';
import { after } from 'next/server';
import { cache } from 'react';
import type { Actor } from '@/server/db/context';
import { demoReadOnly, forbidden, twoFactorRequired, unauthenticated } from '@/server/errors';
import { noteLastSeen, partnerBanWaits, sessionIsLive } from '@/server/modules/users/presence';
import { auth } from './index';
import { can, isRole, isStaff, type Permission } from './roles';
import { staffSessionOver } from './staff-session';

/**
 * The request's session. A cookie whose session is gone (a ban, a role change, staff's sign-out
 * everywhere) reads as signed out here, before the library sees it: the library would clear the
 * cookie, which inside a Server Action re-renders the page (the layout then sends an open tab to
 * sign-in before its "You've been signed out" cover shows) and during a render can land after
 * the response, where Next refuses cookie writes (F11 QA N4).
 */
export const getSession = cache(async () => {
  const requestHeaders = await headers();
  const cookie = getSessionCookie(requestHeaders, { cookiePrefix: 'foodz' });
  if (!cookie) return null;
  const token = tokenOf(cookie);
  if (!token || !(await sessionIsLive(token))) return null;
  return auth.api.getSession({ headers: requestHeaders });
});

/** The token part of a session cookie; a cookie that isn't valid percent-encoding is no session. */
function tokenOf(cookie: string): string {
  try {
    return decodeURIComponent(cookie).split('.')[0] ?? '';
  } catch {
    return '';
  }
}

export type UserActor = Extract<Actor, { kind: 'user' }>;

/** The caller for this request, resolved once and reused across the render. */
export const getActor = cache(async (): Promise<Actor> => {
  const session = await getSession();
  if (!session || session.user.banned) return { kind: 'anonymous' };
  const role = isRole(session.user.role) ? session.user.role : 'customer';
  // A staff session ends 12 hours after sign-in (F5 U11), even if its row says later.
  if (staffSessionOver(role, session.session.createdAt)) return { kind: 'anonymous' };
  const isDemo = Boolean(session.user.isDemo);
  if (!isDemo) {
    try {
      after(() => noteLastSeen(session.user.id));
    } catch {
      // Outside a request (scripts, tests) last seen is simply not written.
    }
  }
  // F11 K3.1: only a partner can have a ban waiting for his delivery.
  const pendingBan = role === 'partner' && (await partnerBanWaits(session.user.id));
  return { kind: 'user', userId: session.user.id, role, isDemo, ...(pendingBan && { pendingBan }) };
});

export async function requireUser(): Promise<UserActor> {
  const actor = await getActor();
  if (actor.kind !== 'user') throw unauthenticated();
  return actor;
}

/**
 * Checks a permission for a signed-in user. Demo accounts may only read. Other staff accounts
 * must have two-factor enabled; the shared demo admin is exempt because it can never write.
 */
export async function requirePermission(
  permission: Permission,
  options: { write?: boolean; demoMessage?: string } = {},
) {
  const actor = await requireUser();
  if (!can(actor.role, permission)) throw forbidden();

  if (actor.isDemo) {
    if (options.write !== false) throw demoReadOnly(options.demoMessage);
  } else if (isStaff(actor.role)) {
    const session = await getSession();
    if (!session?.user.twoFactorEnabled) throw twoFactorRequired();
  }
  return actor;
}

/** Sensitive actions (refunds, bans, role changes, publishing terms) need a recent sign-in. */
export async function requireFreshSession() {
  const session = await getSession();
  if (!session) throw unauthenticated();
  const ageMs = Date.now() - new Date(session.session.createdAt).getTime();
  if (ageMs > 10 * 60 * 1000) throw forbidden();
  return session;
}
