import 'server-only';
import { can, isRole, type Role } from '@/server/auth/roles';
import { getSession, type UserActor } from '@/server/auth/session';
import { staffSessionEnd, staffSessionOver } from '@/server/auth/staff-session';
import { checkStepUpCode } from '@/server/auth/step-up';
import { runAs } from '@/server/db/context';
import { AppError, unauthenticated } from '@/server/errors';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { getStoreStatus } from '@/server/modules/menu/service';
import { clockAt } from '@/server/modules/orders/text';
import { takeAttempt } from '@/server/security/rate-limit';
import {
  findSessionStepUp,
  findTwoFactorLock,
  lockTwoFactor,
  recordSessionStepUp,
  resetTwoFactorFailures,
  takeTwoFactorTry,
} from './repo';
import {
  STEP_UP_ERRORS,
  stepUpWindowMs,
  stepUpInput,
  type StaffRole,
  type StaffScreen,
  type StaffShell,
} from './schema';

/*
 * Staff access, sessions and step-up (F5). The `/admin` layout and every admin page ask
 * getStaffShell(); every action checks again in its wrapper and service (A1.10).
 */

/** The F2 sign-in lockout: 5 wrong codes in a row lock two-factor for 15 minutes. */
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60 * 1000;

const STAFF_ROLES: readonly StaffRole[] = ['kitchen', 'support', 'content_editor', 'admin'];
const staffRoleOf = (role: Role): StaffRole | null =>
  STAFF_ROLES.find((staff) => staff === role) ?? null;

interface SessionFacts {
  user: {
    name: string;
    role: unknown;
    isDemo: boolean;
    twoFactorEnabled: boolean;
    banned: boolean;
  };
  session: { createdAt: Date; expiresAt: Date };
}

/** The shell's decision from the session alone (A1.2 to A1.7); pure, for the tests. */
export function staffShellOf(
  facts: SessionFacts | null,
  freshUntil: Date | null,
  now: Date,
): StaffShell {
  if (!facts || facts.user.banned) return { kind: 'guest' };
  const role = staffRoleOf(isRole(facts.user.role) ? facts.user.role : 'customer');
  if (!role) return { kind: 'notStaff' };
  if (staffSessionOver(role, facts.session.createdAt, now)) return { kind: 'guest' };
  const user = { name: facts.user.name, role, isDemo: facts.user.isDemo };
  if (!facts.user.isDemo && !facts.user.twoFactorEnabled) {
    return { kind: 'twoFactorRequired', user };
  }
  const board = can(role, { order: ['read-any'] });
  // F6 A18.1: SUPPORT, ADMIN and the demo admin review partners.
  const partners = can(role, { partner: ['review-application'] });
  const ends = staffSessionEnd(facts.session.createdAt);
  const expires = facts.session.expiresAt < ends ? facts.session.expiresAt : ends;
  // F8 A46.1: the live map for SUPPORT, ADMIN and the demo admin (never the kitchen).
  const liveMap = role !== 'kitchen' && can(role, { delivery: ['track-any'] });
  // F10 A70.1: the support queue for SUPPORT, ADMIN and the demo admin (masked).
  const support = can(role, { support: ['read-case'] });
  // F11 A86.1: the user list for SUPPORT, ADMIN and the demo admin (masked).
  const users = can(role, { user: ['read-member'] });
  // F12 (B3): campaigns for CONTENT_EDITOR, ADMIN and the demo admin; coupons for SUPPORT,
  // ADMIN and the demo admin.
  const campaigns = can(role, { campaign: ['read'] });
  const coupons = can(role, { coupon: ['read'] });
  // F16 A214.1: the overview for ADMIN, the demo admin, SUPPORT and CONTENT_EDITOR.
  const overview = can(role, { analytics: ['read'] });
  // F18 §15: the audit log and the store settings for ADMIN and the demo admin.
  const auditLog = can(role, { audit: ['read'] });
  const storeSettings = can(role, { settings: ['read'] });
  // F12.5 (§11): the menu for CONTENT_EDITOR, ADMIN and the demo admin.
  const menu = can(role, { menu: ['read'] });
  // F13: the blog for CONTENT_EDITOR, ADMIN and the demo admin.
  const blog = can(role, { blog: ['read'] });
  // F15: Site content for CONTENT_EDITOR, ADMIN and the demo admin, after the blog.
  const content = can(role, { content: ['read'] });
  // F14: the inbox and review moderation for SUPPORT, ADMIN and the demo admin.
  const messages = can(role, { contact: ['read'] });
  const reviews = can(role, { review: ['moderate'] });
  const screens: StaffScreen[] = [
    ...(overview ? (['overview'] as const) : []),
    ...(board ? (['orderBoard'] as const) : []),
    ...(support ? (['support'] as const) : []),
    ...(messages ? (['messages'] as const) : []),
    ...(reviews ? (['reviews'] as const) : []),
    ...(users ? (['users'] as const) : []),
    ...(liveMap ? (['liveMap'] as const) : []),
    ...(partners ? (['partners'] as const) : []),
    ...(menu ? (['menu'] as const) : []),
    ...(campaigns ? (['campaigns'] as const) : []),
    ...(coupons ? (['coupons'] as const) : []),
    ...(blog ? (['blog'] as const) : []),
    ...(content ? (['content'] as const) : []),
    ...(auditLog ? (['auditLog'] as const) : []),
    ...(storeSettings ? (['storeSettings'] as const) : []),
  ];
  return {
    kind: 'staff',
    user,
    screens,
    home: board ? '/admin/orders' : campaigns ? '/admin/campaigns' : null,
    // The kitchen keeps the top bar only (A1.6); everyone else with a screen gets the sidebar.
    sidebar: role !== 'kitchen' && screens.length > 0,
    readOnly: facts.user.isDemo,
    sessionExpiresAt: expires.toISOString(),
    stepUpFreshUntil: freshUntil?.toISOString() ?? null,
  };
}

/** max(session start, last code check) plus 10 minutes, or null once that has passed. */
export function freshUntilOf(createdAt: Date, stepUpAt: Date | null, now: Date): Date | null {
  const base = stepUpAt && stepUpAt > createdAt ? stepUpAt : createdAt;
  const until = new Date(base.getTime() + stepUpWindowMs());
  return until.getTime() > now.getTime() ? until : null;
}

async function currentSession() {
  const session = await getSession();
  return session && !session.user.banned ? session : null;
}

/** The step-up window of the request's own session, when it belongs to `userId`. */
async function freshUntilFor(userId: string | null, now: Date): Promise<Date | null> {
  const session = await currentSession();
  if (!session || (userId !== null && session.user.id !== userId)) return null;
  const actor = {
    kind: 'user',
    userId: session.user.id,
    role: isRole(session.user.role) ? session.user.role : 'customer',
    isDemo: Boolean(session.user.isDemo),
  } as const;
  const row = await runAs(actor, (ctx) => findSessionStepUp(ctx, session.session.id));
  if (!row || row.userId !== session.user.id) return null;
  return freshUntilOf(row.createdAt, row.stepUpAt, now);
}

/** For the `/admin` layout and every admin page (A1, design 1.1). Reads the session itself. */
export async function getStaffShell(now = new Date()): Promise<StaffShell> {
  const session = await currentSession();
  const facts: SessionFacts | null = session
    ? {
        user: {
          name: session.user.name,
          role: session.user.role,
          isDemo: Boolean(session.user.isDemo),
          twoFactorEnabled: Boolean(session.user.twoFactorEnabled),
          banned: Boolean(session.user.banned),
        },
        session: {
          createdAt: new Date(session.session.createdAt),
          expiresAt: new Date(session.session.expiresAt),
        },
      }
    : null;
  const shell = staffShellOf(facts, null, now);
  if (shell.kind !== 'staff' || shell.readOnly) return shell;
  const fresh = await freshUntilFor(session?.user.id ?? null, now);
  return { ...shell, stepUpFreshUntil: fresh?.toISOString() ?? null };
}

/**
 * When the caller's last sign-in or code check stops covering money-back actions, or null when
 * it already has: max(session start, last code check) plus 10 minutes.
 */
export function stepUpFreshUntil(now = new Date()): Promise<Date | null> {
  return freshUntilFor(null, now);
}

/** The same, for a service acting for `actor`: null unless the request's session is theirs. */
export function stepUpFreshUntilFor(actor: UserActor, now = new Date()): Promise<Date | null> {
  return freshUntilFor(actor.userId, now);
}

// ------------------------------------------------------------------ the step-up gate (A7.10)

/**
 * `action`: what the code is for: `refund` (F5), `partner` (F6: approve, suspend, reinstate),
 * `earnings` (F9: adjust, payout), `users` (F11), `promotions` (F12: coupons that give more away),
 * `menu` (F12.5: price cuts), `content` (F15: the legal pages), `audit` (F18: the log's export) or
 * `settings` (F18: risky store settings).
 */
export type StepUpAction =
  | 'refund'
  | 'partner'
  | 'earnings'
  | 'users'
  | 'promotions'
  | 'menu'
  | 'content'
  | 'audit'
  | 'settings';

export const stepUpRequired = (action: StepUpAction = 'refund') =>
  new AppError('STEP_UP_REQUIRED', 'Enter a code from your authenticator app to continue.', 403, {
    details: {
      action,
      windowMinutes: stepUpWindowMs() / 60_000,
      // F12 (§12): coupon changes that give money away.
      ...(action === 'promotions' && {
        hint: 'We ask for a code before changes that give money away, at most every 10 minutes.',
      }),
      // F12.5 (§4.4): price cuts on the menu.
      // F15 (§5.4): legal pages.
      ...(action === 'content' && {
        hint: 'We ask for a code before publishing the Terms, the Privacy Policy or the Partner Terms, at most every 10 minutes.',
      }),
      ...(action === 'menu' && {
        hint: 'We ask for a code before price cuts, at most every 10 minutes.',
      }),
    },
  });

async function lockedError(retryAt: Date, now: Date) {
  const { timeZone } = await getStoreStatus(now);
  return new AppError(
    'STEP_UP_LOCKED',
    `Too many wrong codes. Try again at ${clockAt(retryAt, timeZone)}.`,
    429,
    {
      retryAfterSeconds: Math.max(1, Math.ceil((retryAt.getTime() - now.getTime()) / 1000)),
      details: { retryAt: retryAt.toISOString() },
    },
  );
}

/**
 * The step-up gate for money-back actions (A7.10), called by a service inside its action when
 * `stepUpNeeded()` says so. With no code: STEP_UP_REQUIRED. With a code: checked against the
 * caller's authenticator or backup codes; a wrong one answers STEP_UP_INVALID and counts toward
 * the sign-in lockout (5, then 15 minutes: STEP_UP_LOCKED with `retryAt`). A good one is
 * recorded on the session (`sessions.step_up_at`) and covers the next 10 minutes. Every attempt
 * is audited (`staff.step-up`).
 */
export async function passStepUp(
  actor: UserActor,
  code: unknown,
  now = new Date(),
  action: StepUpAction = 'refund',
): Promise<void> {
  if (code === undefined || code === null) throw stepUpRequired(action);
  const { method, code: value } = stepUpInput.parse(code);
  const session = await currentSession();
  if (!session || session.user.id !== actor.userId) throw unauthenticated();

  // Wrong codes count here too (10 in 10 minutes); the point comes back for a good one.
  const attempt = await takeAttempt('staff.step-up', `user:${actor.userId}`);
  const record = (outcome: 'passed' | 'wrong' | 'locked') =>
    runAs(actor, (ctx) =>
      audit(ctx, {
        action: 'staff.step-up',
        targetType: 'user',
        targetId: actor.userId,
        data: { outcome, method, for: action },
      }),
    );

  const invalid = () => {
    const message = method === 'totp' ? STEP_UP_ERRORS.totp : STEP_UP_ERRORS.backup;
    return new AppError('STEP_UP_INVALID', message, 422, { fieldErrors: { stepUp: [message] } });
  };
  const locked = async (until: Date) => {
    await record('locked');
    return lockedError(until, now);
  };
  const lock = await runAs(actor, (ctx) => findTwoFactorLock(ctx, actor.userId));
  if (!lock) {
    await record('wrong');
    throw invalid();
  }
  const lockUntil = new Date(now.getTime() + LOCK_MS);

  // The try is counted before the code is checked, so parallel guesses can't pass the limit:
  // past it, nothing more is checked until the lock ends.
  const tries = await runAs(actor, (ctx) => takeTwoFactorTry(ctx, lock.id, now));
  if (tries === null) {
    const current = await runAs(actor, (ctx) => findTwoFactorLock(ctx, actor.userId));
    throw await locked(current?.lockedUntil ?? lockUntil);
  }
  if (tries > LOCK_AFTER) {
    throw await locked(await runAs(actor, (ctx) => lockTwoFactor(ctx, lock.id, lockUntil, now)));
  }

  const good = await checkStepUpCode(method, value);
  if (!good) {
    if (tries >= LOCK_AFTER) {
      logger.warn({ userId: actor.userId }, 'step-up locked after wrong codes');
      throw await locked(await runAs(actor, (ctx) => lockTwoFactor(ctx, lock.id, lockUntil, now)));
    }
    // Another guess may have locked it meanwhile: say so rather than "try again".
    const current = await runAs(actor, (ctx) => findTwoFactorLock(ctx, actor.userId));
    if (current?.lockedUntil && current.lockedUntil.getTime() > now.getTime()) {
      throw await locked(current.lockedUntil);
    }
    await record('wrong');
    throw invalid();
  }

  await runAs(actor, async (ctx) => {
    await resetTwoFactorFailures(ctx, lock.id);
    await recordSessionStepUp(ctx, session.session.id, actor.userId, now);
    await audit(ctx, {
      action: 'staff.step-up',
      targetType: 'user',
      targetId: actor.userId,
      data: { outcome: 'passed', method, for: action },
    });
  });
  await attempt.refund();
}
