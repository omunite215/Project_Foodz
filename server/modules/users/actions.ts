'use server';

import { publicAction, userAction } from '@/server/action';
import { banScreenFromCookie } from './ban-screen';
import { getUserAccount, getUserHistory, getUsersPage } from './directory';
import {
  banUserInput,
  cancelPendingBanInput,
  changeBanInput,
  changeRoleInput,
  liftBanInput,
  previewBanInput,
  signOutEverywhereInput,
  undoBanInput,
  userAccountInput,
  userHistoryInput,
  usersQueryInput,
} from './schema';
import {
  banUser,
  cancelPendingBan,
  changeBan,
  changeRole,
  liftBan,
  previewBan,
  signOutEverywhere,
  undoBan,
} from './service';

/*
 * Staff tools on accounts (contract §8). Each names its permission, so customers, partners,
 * KITCHEN and CONTENT_EDITOR get 403, staff without two-factor TWO_FACTOR_REQUIRED, and the demo
 * admin "Read-only in the demo" on every write. The service applies the access table again and
 * the database functions repeat it. Nothing here reaches the auth library's admin endpoints.
 */

const DEMO_READ_ONLY = 'Read-only in the demo';
const READ = { user: ['read-member'] } as const;
const BAN = { support: ['ban-member'] } as const;

// ------------------------------------------------------------------ reads

export const usersListAction = userAction
  .metadata({ name: 'users.list', rateLimit: 'user.read', permission: READ, write: false })
  .inputSchema(usersQueryInput)
  .action(({ parsedInput, ctx }) => getUsersPage(ctx.actor, parsedInput));

export const userAccountAction = userAction
  .metadata({ name: 'users.account', rateLimit: 'user.read', permission: READ, write: false })
  .inputSchema(userAccountInput)
  .action(({ parsedInput, ctx }) => getUserAccount(ctx.actor, parsedInput.userId));

export const userHistoryAction = userAction
  .metadata({ name: 'users.history', rateLimit: 'user.read', permission: READ, write: false })
  .inputSchema(userHistoryInput)
  .action(({ parsedInput, ctx }) => getUserHistory(ctx.actor, parsedInput));

export const previewBanAction = userAction
  .metadata({ name: 'users.preview-ban', rateLimit: 'user.read', permission: BAN, write: false })
  .inputSchema(previewBanInput)
  .action(({ parsedInput, ctx }) => previewBan(ctx.actor, parsedInput));

// ------------------------------------------------------------------ writes

export const banUserAction = userAction
  .metadata({
    name: 'users.ban',
    rateLimit: 'user.ban',
    permission: BAN,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(banUserInput)
  .action(({ parsedInput, ctx }) => banUser(ctx.actor, parsedInput));

export const undoBanAction = userAction
  .metadata({
    name: 'users.undo-ban',
    rateLimit: 'user.undo',
    permission: BAN,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(undoBanInput)
  .action(({ parsedInput, ctx }) => undoBan(ctx.actor, parsedInput));

export const cancelPendingBanAction = userAction
  .metadata({
    name: 'users.cancel-pending-ban',
    rateLimit: 'user.undo',
    permission: BAN,
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(cancelPendingBanInput)
  .action(({ parsedInput, ctx }) => cancelPendingBan(ctx.actor, parsedInput));

export const liftBanAction = userAction
  .metadata({
    name: 'users.lift-ban',
    rateLimit: 'user.unban',
    permission: { user: ['lift-ban'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(liftBanInput)
  .action(({ parsedInput, ctx }) => liftBan(ctx.actor, parsedInput));

export const changeBanAction = userAction
  .metadata({
    name: 'users.change-ban',
    rateLimit: 'user.ban-change',
    permission: { user: ['change-ban'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(changeBanInput)
  .action(({ parsedInput, ctx }) => changeBan(ctx.actor, parsedInput));

export const signOutEverywhereAction = userAction
  .metadata({
    name: 'users.sign-out-everywhere',
    rateLimit: 'user.sign-out-all',
    permission: { user: ['sign-out'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(signOutEverywhereInput)
  .action(({ parsedInput, ctx }) => signOutEverywhere(ctx.actor, parsedInput));

export const changeRoleAction = userAction
  .metadata({
    name: 'users.change-role',
    rateLimit: 'user.role-change',
    permission: { staff: ['assign-role'] },
    demoMessage: DEMO_READ_ONLY,
  })
  .inputSchema(changeRoleInput)
  .action(({ parsedInput, ctx }) => changeRole(ctx.actor, parsedInput));

// ------------------------------------------------------------------ the ban screen after Google (S4.3)

/** Reads, once, the ban screen the Google sign-in left for this browser; null otherwise. */
export const banScreenAction = publicAction
  .metadata({ name: 'auth.ban-screen', rateLimit: 'auth.ban-screen' })
  .action(() => banScreenFromCookie());
