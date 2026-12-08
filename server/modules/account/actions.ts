'use server';

import { headers } from 'next/headers';
import { publicAction, userAction } from '@/server/action';
import { auth } from '@/server/auth';
import { getSession } from '@/server/auth/session';
import { unauthenticated } from '@/server/errors';
import { dismissNotice, setFlashNotice } from './notices';
import {
  confirmTwoFactorInput,
  deleteAccountInput,
  deviceIdInput,
  dismissNoticeInput,
  newBackupCodesInput,
  startTwoFactorSetupInput,
  turnOffTwoFactorInput,
  updateProfileInput,
} from './schema';
import {
  type CurrentSession,
  deleteAccount,
  exportMyData,
  getMyAccount,
  listDevices,
  signOutDevice,
  signOutOtherDevices,
  updateProfile,
} from './service';
import {
  confirmTwoFactor,
  newBackupCodes,
  startTwoFactorSetup,
  turnOffTwoFactor,
} from './two-factor';

/** The session behind this request; the device the caller is using. */
async function currentSession(): Promise<CurrentSession> {
  const session = await getSession();
  if (!session) throw unauthenticated();
  return { id: session.session.id, createdAt: new Date(session.session.createdAt) };
}

export const getAccountAction = userAction
  .metadata({ name: 'account.get' })
  .action(async ({ ctx }) => getMyAccount(ctx.actor));

export const updateProfileAction = userAction
  .metadata({ name: 'account.updateProfile', rateLimit: 'account.update', write: true })
  .inputSchema(updateProfileInput)
  .action(async ({ parsedInput, ctx }) => updateProfile(ctx.actor, parsedInput));

export const listDevicesAction = userAction
  .metadata({ name: 'account.listDevices', rateLimit: 'account.devices' })
  .action(async ({ ctx }) => listDevices(ctx.actor, await currentSession()));

export const signOutDeviceAction = userAction
  .metadata({ name: 'account.signOutDevice', rateLimit: 'account.devices', write: true })
  .inputSchema(deviceIdInput)
  .action(async ({ parsedInput, ctx }) =>
    signOutDevice(ctx.actor, parsedInput, await currentSession()),
  );

export const signOutOtherDevicesAction = userAction
  .metadata({ name: 'account.signOutOtherDevices', rateLimit: 'account.devices', write: true })
  .action(async ({ ctx }) => signOutOtherDevices(ctx.actor, await currentSession()));

/** Demo accounts may export: they get the seeded data and only this device (S5.13). */
export const exportMyDataAction = userAction
  .metadata({ name: 'account.export', rateLimit: 'account.export' })
  .action(async ({ ctx }) => exportMyData(ctx.actor, await currentSession()));

export const deleteAccountAction = userAction
  .metadata({ name: 'account.delete', rateLimit: 'account.delete', write: true })
  .inputSchema(deleteAccountInput)
  .action(async ({ parsedInput, ctx }) => {
    const result = await deleteAccount(ctx.actor, parsedInput, await currentSession());
    // The sessions are gone; this clears the cookies on this device.
    await auth.api.signOut({ headers: await headers() });
    await setFlashNotice('account-deleted');
    return result;
  });

// Two-factor sign-in (F11 §12). Each answers with the library's own session cookie changes.

const NOT_ON_DEMO = 'Not available on the demo account.';

export const startTwoFactorSetupAction = userAction
  .metadata({
    name: 'account.twoFactor.start',
    rateLimit: 'account.update',
    write: true,
    demoMessage: NOT_ON_DEMO,
  })
  .inputSchema(startTwoFactorSetupInput)
  .action(async ({ parsedInput, ctx }) =>
    startTwoFactorSetup(ctx.actor, parsedInput, new Headers(await headers())),
  );

export const confirmTwoFactorAction = userAction
  .metadata({
    name: 'account.twoFactor.confirm',
    rateLimit: 'account.update',
    write: true,
    demoMessage: NOT_ON_DEMO,
  })
  .inputSchema(confirmTwoFactorInput)
  .action(async ({ parsedInput, ctx }) =>
    confirmTwoFactor(ctx.actor, parsedInput, new Headers(await headers())),
  );

export const newBackupCodesAction = userAction
  .metadata({
    name: 'account.twoFactor.codes',
    rateLimit: 'account.update',
    write: true,
    demoMessage: NOT_ON_DEMO,
  })
  .inputSchema(newBackupCodesInput)
  .action(async ({ parsedInput, ctx }) =>
    newBackupCodes(ctx.actor, parsedInput, new Headers(await headers())),
  );

export const turnOffTwoFactorAction = userAction
  .metadata({
    name: 'account.twoFactor.off',
    rateLimit: 'account.update',
    write: true,
    demoMessage: NOT_ON_DEMO,
  })
  .inputSchema(turnOffTwoFactorInput)
  .action(async ({ parsedInput, ctx }) =>
    turnOffTwoFactor(ctx.actor, parsedInput, new Headers(await headers())),
  );

/** Dismisses a notice in the layout. Works signed out (flash notices). */
export const dismissNoticeAction = publicAction
  .metadata({ name: 'account.dismissNotice' })
  .inputSchema(dismissNoticeInput)
  .action(async ({ parsedInput }) => {
    await dismissNotice(parsedInput.notice);
    return { dismissed: parsedInput.notice };
  });
