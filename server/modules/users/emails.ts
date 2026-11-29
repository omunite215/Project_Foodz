import 'server-only';
import { displayPhone } from '@/lib/phone';
import { runAsSystem } from '@/server/db/context';
import type { UserEmailKind } from '@/server/jobs/user-events';
import { getStoreStatus } from '@/server/modules/menu/service';
import { cardLabel } from '@/server/modules/orders/text';
import { letterEmail, sendEmail } from '@/server/notifications/email';
import * as repo from './repo';
import { accountEmail, type AccountEmailFacts, type BanOrderLine } from './text';

/*
 * The account emails (contract §15). The event names the account and the ban; everything else is
 * read here, so a payload never carries an address or a reason. Demo and deleted accounts get
 * none, and while a ban is active only the ban's own emails go (X7.2).
 */

const siteUrl = () => process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3456';

const numberOr = (value: unknown) => (typeof value === 'number' ? value : 0);

/** One line per order the ban touched, from the order as it reads now and the effect's result. */
function orderLines(orders: repo.BanOrderRow[], effects: repo.EffectRow[]): BanOrderLine[] {
  return orders.flatMap((order): BanOrderLine[] => {
    if (order.status === 'CANCELLED' && order.cancelReason === 'account-banned') {
      const effect = effects.find(
        (e) => e.targetKey === order.orderId && e.kind.startsWith('order-'),
      );
      const refundCents = numberOr(effect?.detail.refundCents);
      if (refundCents > 0) {
        return [
          {
            number: order.number,
            outcome: 'refunded',
            refundCents,
            cardLabel:
              order.cardBrand && order.cardLast4
                ? cardLabel(order.cardBrand, order.cardLast4)
                : 'your card',
          },
        ];
      }
      return [{ number: order.number, outcome: 'not-charged' }];
    }
    if (order.choice === 'finish' && order.status !== 'CANCELLED' && order.status !== 'DELIVERED') {
      return [{ number: order.number, outcome: 'finishing' }];
    }
    return [];
  });
}

type Facts = { skip: true } | { skip: false; to: string; facts: AccountEmailFacts };

async function factsFor(
  userId: string,
  banId: string | null,
  kind: UserEmailKind,
  now: Date,
): Promise<Facts> {
  const status = await getStoreStatus(now);
  const base = {
    timeZone: status.timeZone,
    phoneDisplay: displayPhone(status.store.phone).display,
  };
  return runAsSystem('account email', async (ctx): Promise<Facts> => {
    const person = await repo.findMailFacts(ctx, userId);
    if (!person || person.isDemo || person.deleted) return { skip: true };
    const ban = banId ? await repo.findBan(ctx, banId) : null;
    const courier = person.role === 'partner';
    switch (kind) {
      case 'banned': {
        if (!ban || ban.state !== 'ACTIVE' || !ban.startsAt) return { skip: true };
        const effects = await repo.effectsOf(ctx, ban.id, 'start');
        const email = effects.find((e) => e.kind === 'email');
        const counts = await repo.accountCounts(ctx, userId);
        return {
          skip: false,
          to: person.email,
          facts: {
            ...base,
            kind,
            since: ban.startsAt,
            until: ban.endsAt,
            reason: ban.reason,
            courier: courier
              ? {
                  holdingCents: numberOr(email?.detail.holdingCents),
                  balanceCents: numberOr(email?.detail.balanceCents),
                }
              : null,
            creditCents: counts.creditCents,
            orders: orderLines(await repo.banOrders(ctx, ban.id), effects),
          },
        };
      }
      case 'changed': {
        if (!ban || ban.state !== 'ACTIVE') return { skip: true };
        const change = await repo.lastBanChange(ctx, ban.id);
        return {
          skip: false,
          to: person.email,
          facts: {
            ...base,
            kind,
            until: ban.endsAt,
            reason: ban.reason,
            reasonChanged: change.reasonChanged,
          },
        };
      }
      case 'active-again':
      case 'undone': {
        if (person.banned) return { skip: true };
        const partner = courier ? await repo.courierFacts(ctx, userId) : null;
        return {
          skip: false,
          to: person.email,
          facts: { ...base, kind, courier, partnerSuspended: partner?.status === 'SUSPENDED' },
        };
      }
      default:
        if (person.banned) return { skip: true };
        return { skip: false, to: person.email, facts: { ...base, kind } };
    }
  });
}

/** `user-email`: renders and sends one account email; a repeat of the event is dropped by its id. */
export async function sendAccountEmail(
  data: { userId: string; banId: string | null; kind: UserEmailKind },
  now = new Date(),
): Promise<'sent' | 'skipped'> {
  const found = await factsFor(data.userId, data.banId, data.kind, now);
  if (found.skip) return 'skipped';
  const words = accountEmail(found.facts);
  await sendEmail({
    to: found.to,
    subject: words.subject,
    ...letterEmail({
      heading: words.subject,
      paragraphs: words.paragraphs,
      ...(words.action && {
        action: words.action.label,
        url: new URL(words.action.path, siteUrl()).toString(),
      }),
    }),
  });
  return 'sent';
}
