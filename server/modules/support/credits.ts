import 'server-only';
import type { Actor } from '@/server/db/context';
import { runAs } from '@/server/db/context';
import type { CartCredit } from '@/server/modules/cart/schema';
import * as repo from './repo';
import { expiresOnWords } from './text';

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

/**
 * The caller's store credits she can still apply (S5.2), biggest first, each with what it would
 * take off a cart of `foodCents` (a credit is a fixed amount capped at the food). A credit held by
 * her unpaid order is listed with the hold.
 */
export async function cartCredits(
  actor: Actor,
  foodCents: number,
  timeZone: string,
  now: Date,
): Promise<CartCredit[]> {
  if (actor.kind !== 'user') return [];
  const rows = await runAs(actor, (ctx) => repo.findOwnCredits(ctx, actor.userId));
  return rows
    .filter(
      (row) =>
        row.isActive &&
        !row.removedAt &&
        row.usedCount === 0 &&
        !row.redemptions.some((redemption) => redemption.status === 'REDEEMED') &&
        (row.endsAt === null || row.endsAt.getTime() > now.getTime()),
    )
    .map((row) => {
      const held = row.redemptions.find((redemption) => redemption.status === 'RESERVED');
      return {
        id: row.id,
        cents: row.value,
        wouldSaveCents: Math.min(row.value, Math.max(foodCents, 0)),
        sourceOrderNumber: row.sourceOrder?.number ?? null,
        expiresAt: row.endsAt?.toISOString() ?? null,
        expiresOnWords: row.endsAt ? expiresOnWords(row.endsAt, timeZone) : null,
        hold: held
          ? {
              orderNumber: held.order.number,
              freesAt: held.order.expiresAt?.toISOString() ?? null,
            }
          : null,
      };
    })
    .toSorted(
      (a, b) =>
        b.cents - a.cents ||
        (a.expiresAt ?? '').localeCompare(b.expiresAt ?? '') ||
        a.id.localeCompare(b.id),
    );
}
