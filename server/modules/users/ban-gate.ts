import 'server-only';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError } from 'better-auth/api';
import { logger } from '@/server/logger';
import { recordFailedSignIn } from '@/server/modules/account/identity';
import {
  BAN_SCREEN_COOKIE,
  BAN_SCREEN_SECONDS,
  expireBanIfDue,
  issueBanScreenToken,
} from './gate-steps';

/*
 * The auth library's side of a ban (contract §4.1). Listed before the admin plugin, whose own
 * database hooks run after these:
 *   - a ban whose end has passed ends through the ban record before the library reads it;
 *   - a banned account signing in with Google gets a single-use ban-screen token (never the
 *     details in the address), and Google is never linked to it;
 *   - the library never writes the ban or role columns itself (the database refuses it too).
 */

const SUSPENDED = 'This account is suspended. Contact support if you think this is a mistake.';
const SOCIAL = /^\/(callback\/|sign-in\/social$)/;
const GUARDED = ['banned', 'banReason', 'banExpires', 'role'];

interface HookContext {
  path?: string;
  findUser(id: string): Promise<Record<string, unknown> | null>;
  setCookie?: (name: string, value: string, options: Record<string, unknown>) => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The parts of the library's endpoint context the gate uses, read without trusting its type. */
function hookOf(ctx: unknown): HookContext | null {
  if (!isRecord(ctx) || !isRecord(ctx.context)) return null;
  const adapter = ctx.context.internalAdapter;
  if (!isRecord(adapter) || typeof adapter.findUserById !== 'function') return null;
  const find = adapter.findUserById;
  const setCookie = ctx.setCookie;
  return {
    path: typeof ctx.path === 'string' ? ctx.path : undefined,
    findUser: async (id) => {
      const user: unknown = await Reflect.apply(find, adapter, [id]);
      return isRecord(user) ? user : null;
    },
    setCookie:
      typeof setCookie === 'function'
        ? (name, value, options) => {
            Reflect.apply(setCookie, ctx, [name, value, options]);
          }
        : undefined,
  };
}

async function setBanScreen(ctx: HookContext, userId: string, email: unknown) {
  try {
    const token = await issueBanScreenToken(userId);
    ctx.setCookie?.(BAN_SCREEN_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/sign-in',
      maxAge: BAN_SCREEN_SECONDS,
    });
  } catch (error) {
    // Without the token the sign-in page shows the plain suspended message instead.
    logger.warn({ err: error }, 'could not keep the ban screen for Google');
  }
  if (typeof email === 'string') await recordFailedSignIn(email, 'suspended');
}

async function stillBanned(ctx: HookContext, userId: string) {
  const user = await ctx.findUser(userId);
  if (!user || Reflect.get(user, 'banned') !== true) return null;
  if (await expireBanIfDue(userId)) return null;
  return user;
}

export const banGate = () =>
  ({
    id: 'ban-gate',
    init() {
      return {
        options: {
          databaseHooks: {
            session: {
              create: {
                async before(session: { userId: string }, ctx?: unknown) {
                  const hook = hookOf(ctx);
                  if (!hook) return;
                  const user = await stillBanned(hook, session.userId);
                  if (user && hook.path && SOCIAL.test(hook.path)) {
                    await setBanScreen(hook, session.userId, Reflect.get(user, 'email'));
                  }
                },
              },
            },
            account: {
              create: {
                async before(account: { userId: string; providerId?: string }, ctx?: unknown) {
                  const hook = hookOf(ctx);
                  if (!hook || account.providerId === 'credential') return;
                  const user = await stillBanned(hook, account.userId);
                  if (!user) return;
                  await setBanScreen(hook, account.userId, Reflect.get(user, 'email'));
                  throw APIError.from('FORBIDDEN', { code: 'BANNED_USER', message: SUSPENDED });
                },
              },
            },
            user: {
              update: {
                async before(data: Record<string, unknown>) {
                  if (GUARDED.some((key) => key in data)) {
                    logger.warn(
                      { fields: Object.keys(data) },
                      'the auth library tried to change a ban or a role',
                    );
                    return false;
                  }
                  return undefined;
                },
              },
            },
          },
        },
      };
    },
  }) satisfies BetterAuthPlugin;
