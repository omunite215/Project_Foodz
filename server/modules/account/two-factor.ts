import 'server-only';
import { isAPIError } from 'better-auth/api';
import { auth } from '@/server/auth';
import { isRole, isStaff } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { runAs } from '@/server/db/context';
import { AppError, conflict, demoReadOnly, invalidInput } from '@/server/errors';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { takeAttempt } from '@/server/security/rate-limit';
import { findProfile, findSignInMethods } from './repo';
import {
  confirmTwoFactorInput,
  newBackupCodesInput,
  startTwoFactorSetupInput,
  type TwoFactorSetup,
  turnOffTwoFactorInput,
} from './schema';
import { keyWordsOf, qrOf } from './two-factor-rules';

/*
 * Self-service two-factor sign-in (F11 §12, F2 S8.1), through the library's own endpoints called
 * on the server with the caller's cookies; their HTTP versions stay closed (server/auth/guards.ts).
 * Backup codes are shown once and never stored or logged here.
 */

const NOT_ON_DEMO = 'Not available on the demo account.';
const WRONG_PASSWORD = "That password isn't right.";
const WRONG_CODE = "That code didn't work. Check your app and try again.";

const codeOf = (error: unknown) => {
  if (!isAPIError(error)) return undefined;
  const body: unknown = error.body;
  return typeof body === 'object' &&
    body !== null &&
    'code' in body &&
    typeof body.code === 'string'
    ? body.code
    : undefined;
};

async function facts(actor: UserActor) {
  if (actor.isDemo) throw demoReadOnly(NOT_ON_DEMO);
  const found = await runAs(actor, async (ctx) => ({
    profile: await findProfile(ctx, actor.userId),
    methods: await findSignInMethods(ctx, actor.userId),
  }));
  if (!found.profile) throw new AppError('UNAUTHENTICATED', 'Please sign in to continue.', 401);
  const role = isRole(found.profile.role) ? found.profile.role : 'customer';
  return {
    role,
    on: Boolean(found.profile.twoFactorEnabled),
    hasPassword: found.methods.hasPassword,
  };
}

/** Runs a library call that checks the password; only a wrong password counts toward the limit. */
async function withPassword<T>(actor: UserActor, work: () => Promise<T>, flow: string): Promise<T> {
  const attempt = await takeAttempt('account.two-factor-password', `user:${actor.userId}`);
  try {
    const result = await work();
    await attempt.refund();
    return result;
  } catch (error) {
    if (codeOf(error) === 'INVALID_PASSWORD') {
      throw invalidInput('Check the highlighted fields.', { password: [WRONG_PASSWORD] });
    }
    await attempt.refund();
    if (error instanceof AppError) throw error;
    logger.error({ err: error, flow, errorCode: codeOf(error) }, 'two-factor flow failed');
    throw error;
  }
}

/** Step 1: the password, then the QR code and the key to type. Unverified until confirmed. */
export async function startTwoFactorSetup(
  actor: UserActor,
  input: unknown,
  headers: Headers,
): Promise<TwoFactorSetup> {
  const { password } = startTwoFactorSetupInput.parse(input);
  const state = await facts(actor);
  if (!state.hasPassword) {
    throw new AppError(
      'PASSWORD_REQUIRED',
      'Two-factor sign-in needs a password. Set one first.',
      409,
    );
  }
  if (state.on) throw conflict('Two-factor sign-in is already on.');
  const result = await withPassword(
    actor,
    () => auth.api.enableTwoFactor({ body: { password }, headers }),
    'two-factor-start',
  );
  // The codes made here are replaced by the ones read after confirming.
  const uri = 'totpURI' in result ? result.totpURI : '';
  return { qr: qrOf(uri), keyWords: keyWordsOf(uri) };
}

/** Step 2: the first code turns it on (and rotates the session); the backup codes, once. */
export async function confirmTwoFactor(
  actor: UserActor,
  input: unknown,
  headers: Headers,
): Promise<{ backupCodes: string[] }> {
  const { code } = confirmTwoFactorInput.parse(input);
  // T17: the backup codes are shown once, when it turns on; later ones need the password.
  if ((await facts(actor)).on) throw conflict('Two-factor sign-in is already on.');
  const attempt = await takeAttempt('account.two-factor-code', `user:${actor.userId}`);
  try {
    await auth.api.verifyTOTP({ body: { code }, headers });
  } catch (error) {
    const reason = codeOf(error);
    if (reason === 'INVALID_CODE') {
      throw invalidInput('Check the highlighted fields.', { code: [WRONG_CODE] });
    }
    await attempt.refund();
    if (reason === 'TOTP_NOT_ENABLED') {
      throw conflict('Start again: enter your password to get a new code.');
    }
    logger.error({ err: error, errorCode: reason }, 'two-factor confirm failed');
    throw error;
  }
  await attempt.refund();
  const codes = await auth.api.viewBackupCodes({ body: { userId: actor.userId } });
  await runAs(actor, (ctx) =>
    audit(ctx, {
      action: 'account.two-factor-enabled',
      targetType: 'user',
      targetId: actor.userId,
    }),
  );
  return { backupCodes: codes.backupCodes };
}

/** New backup codes; the old ones stop working. */
export async function newBackupCodes(
  actor: UserActor,
  input: unknown,
  headers: Headers,
): Promise<{ backupCodes: string[] }> {
  const { password } = newBackupCodesInput.parse(input);
  const state = await facts(actor);
  if (!state.on) throw conflict('Turn on two-factor sign-in first.');
  const result = await withPassword(
    actor,
    () => auth.api.generateBackupCodes({ body: { password }, headers }),
    'backup-codes',
  );
  await runAs(actor, (ctx) =>
    audit(ctx, {
      action: 'account.backup-codes-renewed',
      targetType: 'user',
      targetId: actor.userId,
    }),
  );
  return { backupCodes: result.backupCodes };
}

/** Staff keep it on (A97.4). */
export async function turnOffTwoFactor(
  actor: UserActor,
  input: unknown,
  headers: Headers,
): Promise<{ on: false }> {
  const { password } = turnOffTwoFactorInput.parse(input);
  const state = await facts(actor);
  if (isStaff(state.role)) {
    throw new AppError(
      'STAFF_TWO_FACTOR_REQUIRED',
      'Staff accounts must keep two-factor sign-in.',
      409,
    );
  }
  if (!state.on) return { on: false };
  await withPassword(
    actor,
    () => auth.api.disableTwoFactor({ body: { password }, headers }),
    'two-factor-off',
  );
  await runAs(actor, (ctx) =>
    audit(ctx, {
      action: 'account.two-factor-disabled',
      targetType: 'user',
      targetId: actor.userId,
    }),
  );
  return { on: false };
}
