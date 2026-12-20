import 'server-only';
import { UNSUBSCRIBE_LISTS, type ListName } from '@/lib/notifications/unsubscribe-lists';
import { categoryRow, defaultOn } from '@/lib/notifications/categories';
import { runAsSystem } from '@/server/db/context';
import { enforceRateLimit } from '@/server/security/rate-limit';
import { maskAddress } from './deliver';
import * as repo from './repo';
import { readUnsubscribeToken } from './unsubscribe-token';

/*
 * F17 §7.2-§7.4: what an unsubscribe link does. Opening the page never changes anything (mail
 * scanners open links); the button and the one-click POST turn the token's one list off for
 * its one account, and answer the same whether it was on or already off. Only bad tokens spend
 * the `unsubscribe.bad` limit, so someone guessing can't lock out a real link; every request
 * spends the `unsubscribe.ceiling`.
 */

export type UnsubscribeState =
  | { state: 'ready'; list: ListName; maskedTo: string; button: string }
  | { state: 'done'; list: ListName; words: string }
  | { state: 'test' }
  | { state: 'bad' };

/** The ceiling for every request, then the bad-token limit for a bad one (throws 429). */
async function checkToken(token: string, network: string) {
  await enforceRateLimit('unsubscribe.ceiling', `network:${network}`);
  const check = readUnsubscribeToken(token);
  if (!check.ok) await enforceRateLimit('unsubscribe.bad', `network:${network}`);
  return check;
}

/** For the page (GET): reads, never writes. */
export async function unsubscribeState(token: string, network: string): Promise<UnsubscribeState> {
  const check = await checkToken(token, network);
  if (!check.ok) return { state: 'bad' };
  const info = UNSUBSCRIBE_LISTS[check.list];
  if (info.test) return { state: 'test' };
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
