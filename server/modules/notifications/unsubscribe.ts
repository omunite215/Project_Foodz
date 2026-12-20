import 'server-only';
import { UNSUBSCRIBE_LISTS, type ListName } from '@/lib/notifications/unsubscribe-lists';
import { categoryRow, defaultOn } from '@/lib/notifications/categories';
import { runAsSystem } from '@/server/db/context';
import { AppError } from '@/server/errors';
import { enforceRateLimit, takeAttempt } from '@/server/security/rate-limit';
import { maskAddress } from './deliver';
import * as repo from './repo';
import { readUnsubscribeToken } from './unsubscribe-token';

/*
 * F17 §7.2-§7.4: what an unsubscribe link does. Opening the page never changes anything (mail
 * scanners open links); the button and the one-click POST turn the token's one list off for
 * its one account, and answer the same whether it was on or already off. Only bad tokens spend
 * the network's `unsubscribe.ceiling` and `unsubscribe.bad` limits, so someone guessing can't
 * lock out a real link, and a mail provider's servers, which carry everyone's one-click POSTs,
 * are never throttled for valid ones (security review L2). A valid token can't be forged, so it
 * spends its own account's limits instead: `unsubscribe.page` for page loads and `unsubscribe.user`
 * for presses, apart, so scanners loading the page never cost a real press its write (F18 L3).
 */

export type UnsubscribeState =
  | { state: 'ready'; list: ListName; maskedTo: string; button: string; demo: boolean }
  | { state: 'done'; list: ListName; words: string }
  | { state: 'test' }
  | { state: 'bad' };

/** The MAC first (constant time); only a bad token spends the network's limits (throws 429). */
async function checkToken(token: string, network: string) {
  const check = readUnsubscribeToken(token);
  if (!check.ok) {
    await enforceRateLimit('unsubscribe.ceiling', `network:${network}`);
    await enforceRateLimit('unsubscribe.bad', `network:${network}`);
  }
  return check;
}

/** One point of the account's own limit: false when it is spent (the press then does nothing). */
async function accountPoint(userId: string): Promise<boolean> {
  try {
    await takeAttempt('unsubscribe.user', `user:${userId}`);
    return true;
  } catch (error) {
    if (error instanceof AppError && error.code === 'RATE_LIMITED') return false;
    throw error;
  }
}

/** For the page (GET): reads, never writes. */
export async function unsubscribeState(token: string, network: string): Promise<UnsubscribeState> {
  const check = await checkToken(token, network);
  if (!check.ok) return { state: 'bad' };
  const info = UNSUBSCRIBE_LISTS[check.list];
  if (info.test) return { state: 'test' };
  await enforceRateLimit('unsubscribe.page', `user:${check.userId}`);
  return runAsSystem('unsubscribe page', async (ctx) => {
    const user = await repo.userExists(ctx, check.userId);
    if (!user || user.deletedAt) return { state: 'done', list: check.list, words: info.done };
    const stored = (await repo.storedSettings(ctx, check.userId, info.audience)).find(
      (row) => row.category === info.category && row.channel === 'email',
    );
    const row = categoryRow(info.audience, info.category);
    const on = stored?.on ?? (row ? defaultOn(row, 'email') : true);
    if (!on) return { state: 'done', list: check.list, words: info.done };
    return {
      state: 'ready',
      list: check.list,
      maskedTo: maskAddress(user.email),
      button: info.button,
      demo: user.isDemo,
    };
  });
}

/**
 * The button and the one-click POST: the list off, its waiting emails stopped. A test token,
 * a deleted account or a demo account changes nothing, and still reads as done.
 */
export async function unsubscribe(
  token: string,
  network: string,
  how: 'unsubscribe' | 'one-click',
): Promise<{ state: 'done'; words: string } | { state: 'test' } | { state: 'bad' }> {
  const check = await checkToken(token, network);
  if (!check.ok) return { state: 'bad' };
  const info = UNSUBSCRIBE_LISTS[check.list];
  if (info.test) return { state: 'test' };
  // A replay past the account's limit still answers done, and changes nothing.
  if (!(await accountPoint(check.userId))) return { state: 'done', words: info.done };
  await runAsSystem('unsubscribe', async (ctx) => {
    const user = await repo.userExists(ctx, check.userId);
    if (!user || user.deletedAt || user.isDemo) return;
    await repo.saveSetting(ctx, {
      userId: check.userId,
      audience: info.audience,
      category: info.category,
      channel: 'email',
      on: false,
      how,
    });
    await repo.stopQueuedEmails(ctx, check.userId, info.category);
  });
  return { state: 'done', words: info.done };
}
