import 'server-only';
import type { Actor } from '@/server/db/context';
import { runAs } from '@/server/db/context';
import * as repo from './repo';

/*
 * Store credit for F3's cart and F4's checkout (contract §3.2): the customer applies a credit by
 * its id from her own list and never sees its code. The code is read here, as its owner (the
 * coupons policy answers nothing to anyone else), and handed to the ordinary code path.
 */

/** The code behind one of the caller's own credits, or null when it isn't hers. */
export async function creditCodeFor(actor: Actor, creditId: string): Promise<string | null> {
  if (actor.kind !== 'user') return null;
  const credits = await runAs(actor, (ctx) => repo.findOwnCredits(ctx, actor.userId));
  return credits.find((credit) => credit.id === creditId)?.code ?? null;
}

/** Hides a credit code in what the quote says: "This store credit" instead of the code. */
export const maskCreditCode = (text: string | null, code: string) =>
  text === null ? null : text.replaceAll(code, 'This store credit');
