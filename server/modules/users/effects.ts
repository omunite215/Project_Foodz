import 'server-only';
import { isRole } from '@/server/auth/roles';
import { runAsSystem } from '@/server/db/context';
import { AppError } from '@/server/errors';
import { inngest } from '@/server/jobs/client';
import { userBanned, userBanScheduled, userUnbanned } from '@/server/jobs/user-events';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { cancelOrderForBan } from '@/server/modules/board/service';
import { partnerLeaving } from '@/server/modules/delivery/service';
import { expireMenuCacheAnywhere } from '@/server/modules/menu/cache';
import { expireUnpaidOrder } from '@/server/modules/orders/payment-sync';
import { takePartnerOffline } from '@/server/modules/partners/service';
import { announceCourierSignedOut, bringBackForBan } from '@/server/modules/tracking/service';
import { redis } from '@/server/redis';
import { announceSessionEnded, announceUserChanged } from './live';
import * as repo from './repo';
import {
  isStaffRole,
  type OrderChoiceKind,
  orderEffectKind,
  planEffects,
  sortEffects,
  usersTimings,
} from './rules';
import { emailEvent } from './service';

/*
 * What a ban does after its transaction (contract §2.5, §2.8, §3.5, §3.6), run by the jobs in
 * server/jobs/functions/users.ts. Every effect is idempotent on its own: it re-reads the world,
 * does what is still left, and settles its row. A replayed event is dropped by its id; a retried
 * step repeats only what is still left.
 */

export interface EffectRef {
  id: string;
  kind: string;
  targetKey: string;
}

type Settled = { state: 'done' | 'skipped'; detail: Record<string, unknown> };

const done = (detail: Record<string, unknown> = {}): Settled => ({ state: 'done', detail });
const skipped = (why: string): Settled => ({ state: 'skipped', detail: { why } });

const BEFORE_PICKUP = new Set(['ASSIGNED', 'AT_RESTAURANT']);
const CANCELLABLE = new Set(['PLACED', 'ACCEPTED', 'PREPARING', 'READY']);

/** The staff member who banned, as the timeline and the kitchen's "Foodz support" read it. */
const byOf = (ban: repo.BanRow) => ({
  id: ban.bannedBy,
  name: ban.bannedByName,
  role: ban.bannedByRole === 'admin' ? ('admin' as const) : ('support' as const),
});

async function send(events: Parameters<typeof inngest.send>[0][]) {
  if (events.length === 0) return;
  try {
    await inngest.send(events.flat());
  } catch (error) {
    // The sweep re-sends what is still pending.
    logger.error({ err: error, alert: 'users-event' }, 'could not queue a users event');
  }
}

async function staffOf(userId: string) {
  const role = await runAsSystem('ban role', (ctx) => repo.findRole(ctx, userId));
  return role !== null && isRole(role) && isStaffRole(role);
}

// ------------------------------------------------------------------ the effects, one by one

/** "Cancel it" for an order, whatever state it has reached since the ban was set. */
async function cancelOrder(ban: repo.BanRow, orderId: string): Promise<Settled> {
  const status = await runAsSystem('ban order', (ctx) => repo.orderStatusOf(ctx, orderId));
  if (!status) return skipped('gone');
  if (status === 'PENDING_PAYMENT') {
    const expired = await expireUnpaidOrder(orderId, new Date(), 'account-banned');
    if (expired === 'wait') throw new Error('payment still processing');
    if (expired === 'expired') return done({ refundCents: 0, stopped: true });
    // Paid meanwhile: the order is placed now, so it is cancelled and refunded like the others.
    return expired === 'paid' ? cancelOrder(ban, orderId) : skipped('not-open');
  }
  if (CANCELLABLE.has(status)) {
    const result = await cancelOrderForBan(orderId, ban.id, byOf(ban));
    if (result.outcome === 'cancelled') return done({ refundCents: result.refundCents });
    if (result.outcome === 'already') return done({ refundCents: 0, already: true });
    return cancelOrder(ban, orderId);
  }
  if (status === 'PICKED_UP') {
    const result = await bringBackForBan(orderId, ban.id, byOf(ban));
    if (result.outcome === 'cancelled') {
      return done({ refundCents: result.refundCents, broughtBack: true });
    }
    if (result.outcome === 'replayed') return done({ refundCents: 0, already: true });
    if (result.outcome === 'not-found') return skipped('gone');
    return cancelOrder(ban, orderId);
  }
  return status === 'CANCELLED' ? done({ refundCents: 0, already: true }) : skipped(status);
}

async function runStartEffect(ban: repo.BanRow, effect: repo.EffectRow): Promise<Settled> {
  const partnerId = await runAsSystem('ban partner', (ctx) => repo.partnerIdOf(ctx, ban.userId));
  switch (effect.kind) {
    case 'sessions':
    case 'cases-released':
    case 'order-finish':
      // Done in the transaction, or nothing to run: the choice itself opens A50.
      return done();
    case 'realtime':
      // The job repeats the cut: never for a ban that has ended since, and with the ban's own
      // start, so a session made after it (an undo, a lift) ignores the repeat.
      if (ban.state === 'ENDED') return skipped('ended');
      await announceSessionEnded(ban.userId, partnerId, ban.startsAt ?? ban.createdAt);
      return done();
    case 'courier-offline': {
      if (!partnerId) return skipped('not-a-courier');
      const left = await partnerLeaving(partnerId, 'banned');
      const offline = await takePartnerOffline(partnerId, 'banned');
      return done({
        withdrawn: left.withdrawnOfferIds,
        released: left.releasedDeliveryId,
        wentOffline: offline.changed,
      });
    }
    case 'offer-withdrawn': {
      const open = await runAsSystem('ban offer', (ctx) => repo.offerIsOpen(ctx, effect.targetKey));
      if (open && partnerId) await partnerLeaving(partnerId, 'banned');
      return done();
    }
    case 'delivery-released': {
      const delivery = await runAsSystem('ban delivery', (ctx) =>
        repo.deliveryNow(ctx, effect.targetKey),
      );
      if (partnerId && delivery?.partnerId === partnerId && BEFORE_PICKUP.has(delivery.status)) {
        await partnerLeaving(partnerId, 'banned');
      }
      return done();
    }
    case 'carried-now':
      await announceCourierSignedOut(effect.targetKey);
      return done();
    case 'order-cancel':
    case 'order-bring-back':
    case 'order-unpaid':
      return cancelOrder(ban, effect.targetKey);
    case 'ratings': {
      const set = await runAsSystem('ban ratings', (ctx) =>
        repo.setAuthorRatings(ctx, ban.userId, true),
      );
      if (set.count > 0) await expireMenuCacheAnywhere();
      return done({ count: set.count });
    }
    case 'flags':
      return done({ count: await republishFlags(ban.userId) });
    case 'late-orders':
      return done({ orderIds: await planLateOrders(ban) });
    case 'email':
      await send([emailEvent(ban.userId, ban.id, 'banned', ban.id)]);
      return done();
    default:
      return skipped('unknown');
  }
}

/** X2.4: an order that raced the ban never survives it; each found gets its own effect. */
async function planLateOrders(ban: repo.BanRow): Promise<string[]> {
  return runAsSystem('ban late orders', async (ctx) => {
    const late = await repo.unlistedOpenOrders(ctx, ban.userId, ban.id);
    await repo.addLateOrders(
      ctx,
      ban.id,
      late.map((order) => ({ order, effect: orderEffectKind(order.status, 'cancel') })),
    );
    return late.map((o) => o.orderId);
  });
}

/** A98: accounts sharing a phone or a card with this one show or lose the flag. */
async function republishFlags(userId: string): Promise<number> {
  const sharing = await runAsSystem('ban flags', (ctx) => repo.sharingAccounts(ctx, userId));
  await Promise.all(sharing.map((account) => announceUserChanged(account.id, account.staff)));
  return sharing.length;
}

async function runEndEffect(ban: repo.BanRow, effect: repo.EffectRow): Promise<Settled> {
  switch (effect.kind) {
    case 'ratings': {
      // A rating a moderator hid stays hidden: only the ban's own flag clears (§14).
      const set = await runAsSystem('ban ratings', (ctx) =>
        repo.setAuthorRatings(ctx, ban.userId, false),
      );
      if (set.count > 0) await expireMenuCacheAnywhere();
      return done({ count: set.count });
    }
    case 'flags': {
      const count = await republishFlags(ban.userId);
      await announceUserChanged(ban.userId, await staffOf(ban.userId));
      return done({ count });
    }
    case 'email': {
      const kind = effect.detail.kind === 'undone' ? 'undone' : 'active-again';
      await send([emailEvent(ban.userId, ban.id, kind, `${ban.id}-end`)]);
      return done();
    }
    default:
      return skipped('unknown');
  }
}

// ------------------------------------------------------------------ the job's steps

/** The effects still to run, in the table's order. */
export async function pendingEffects(banId: string, phase: 'start' | 'end'): Promise<EffectRef[]> {
  const rows = await runAsSystem('ban effects', (ctx) => repo.effectsOf(ctx, banId, phase));
  return sortEffects(rows.filter((row) => row.state === 'pending')).map((row) => ({
    id: row.id,
    kind: row.kind,
    targetKey: row.targetKey,
  }));
}

/** Runs one effect and settles its row; a retry after the work but before the settle repeats it. */
export async function runEffect(effectId: string): Promise<string> {
  const found = await runAsSystem('ban effect', async (ctx) => {
    const effect = await repo.findEffect(ctx, effectId);
    const ban = effect ? await repo.findBan(ctx, effect.banId) : null;
    return effect && ban ? { effect, ban } : null;
  });
  if (!found) return 'gone';
  const { effect, ban } = found;
  if (effect.state !== 'pending') return effect.state;
  const settled =
    effect.phase === 'start' ? await runStartEffect(ban, effect) : await runEndEffect(ban, effect);
  await runAsSystem('ban effect settle', (ctx) =>
    repo.settleEffect(ctx, effect.id, settled.state, settled.detail, null),
  );
  return settled.state;
}

const failureCodeOf = (error: unknown) =>
  error instanceof AppError
    ? error.code
    : error instanceof Error
      ? `${error.name}: ${error.message}`.slice(0, 80)
      : 'failed';

/** A89.2: past its retries an effect is `failed` and alerts; the ban stands. */
export async function effectFailed(effectId: string, error: unknown): Promise<string> {
  const effect = await runAsSystem('ban effect failed', async (ctx) => {
    const row = await repo.findEffect(ctx, effectId);
    if (row?.state === 'pending') {
      await repo.settleEffect(ctx, effectId, 'failed', {}, failureCodeOf(error));
    }
    return row;
  });
  logger.error(
    { alert: 'ban-effect-failed', banId: effect?.banId, kind: effect?.kind, err: error },
    'a ban effect failed',
  );
  return 'failed';
}

/** How a job runs durable steps; the job passes Inngest's, a test its own. */
export interface EffectSteps {
  plan: (id: string, work: () => Promise<EffectRef[]>) => Promise<EffectRef[]>;
  run: (id: string, work: () => Promise<string>) => Promise<string>;
}

/**
 * Every pending effect of a phase, one step each, in order. The late-order check can add order
 * effects, so the plan is read again after it; the email (last in the order) then follows them.
 */
export async function runBanEffects(
  steps: EffectSteps,
  banId: string,
  phase: 'start' | 'end',
): Promise<number> {
  const seen = new Set<string>();
  const round = async (n: number): Promise<void> => {
    const pending = (
      await steps.plan(`plan-${phase}-${n}`, () => pendingEffects(banId, phase))
    ).filter((effect) => !seen.has(effect.id));
    if (pending.length === 0) return;
    const cut = pending.findIndex((effect) => effect.kind === 'late-orders');
    const batch = cut === -1 ? pending : pending.slice(0, cut + 1);
    await batch.reduce(async (previous, effect) => {
      await previous;
      seen.add(effect.id);
      const label = `${phase}:${effect.kind}:${effect.targetKey || 'account'}`;
      try {
        await steps.run(label, () => runEffect(effect.id));
      } catch (error) {
        await steps.run(`${label}:failed`, () => effectFailed(effect.id, error));
      }
    }, Promise.resolve());
    if (cut !== -1 && n < 3) await round(n + 1);
  };
  await round(0);
  return seen.size;
}

// ------------------------------------------------------------------ a ban that waits (K3, §2.8)

/**
 * Starts a waiting ban once the courier's delivery ended, or at its cap: the effects are planned
 * from the world as it is now, with the choices made in the dialog for the orders it listed.
 */
export async function startWaitingBan(
  banId: string,
  how: 'delivered' | 'cancelled' | 'cap',
  now = new Date(),
): Promise<'started' | 'not-pending' | 'not-yet' | 'not-found'> {
  const outcome = await runAsSystem('ban start', async (ctx) => {
    const ban = await repo.findBan(ctx, banId);
    if (!ban) return { outcome: 'not-found' as const };
    if (ban.state !== 'PENDING') return { outcome: 'not-pending' as const };
    const orders = await repo.openOrders(ctx, ban.userId);
    const courier = await repo.courierFacts(ctx, ban.userId);
    const person = await repo.findMailFacts(ctx, ban.userId);
    const chosen = new Map(
      (await repo.banOrders(ctx, ban.id)).map((o): [string, OrderChoiceKind] => [
        o.orderId,
        o.choice,
      ]),
    );
    await repo.addLateOrders(
      ctx,
      ban.id,
      orders.filter((o) => !chosen.has(o.orderId)).map((order) => ({ order, effect: null })),
    );
    const carriedNow = how === 'cap' && Boolean(courier?.carrying);
    const plan = planEffects(
      {
        partnerId: courier?.partnerId ?? null,
        online: courier?.online ?? false,
        offers: courier?.offers.map((o) => o.offerId) ?? [],
        beforePickup: courier?.beforePickup.map((d) => d.deliveryId) ?? [],
        carriedDeliveryId: courier?.carrying?.deliveryId ?? null,
        orders: orders.map((o) => ({ orderId: o.orderId, status: o.status })),
        staff: false,
        receivesEmail: Boolean(person && !person.isDemo && !person.deleted),
      },
      chosen,
      carriedNow,
    );
    const email = plan.find((e) => e.kind === 'email');
    if (email && courier) {
      email.detail = { holdingCents: courier.holdingCents, balanceCents: courier.balanceCents };
    }
    const result = await repo.startPendingBan(ctx, banId, how, plan);
    if (result.outcome === 'started') {
      await audit(ctx, {
        action: 'user.ban-started',
        targetType: 'user',
        targetId: ban.userId,
        data: {
          banId,
          how,
          sessions: Number(result.sessions ?? 0),
          effects: plan.map((e) => e.kind),
        },
      });
    }
    return {
      outcome:
        result.outcome === 'started'
          ? ('started' as const)
          : result.outcome === 'not-yet'
            ? ('not-yet' as const)
            : ('not-pending' as const),
      // The row as the start left it: starting moves its version and may move its end.
      ban: (await repo.findBan(ctx, banId)) ?? ban,
      partnerId: courier?.partnerId ?? null,
    };
  });
  if (outcome.outcome !== 'started' || !('ban' in outcome)) return outcome.outcome;
  const { ban } = outcome;
  await announceSessionEnded(ban.userId, outcome.partnerId, now);
  await announceUserChanged(ban.userId, false, now);
  const events: Parameters<typeof inngest.send>[0][] = [
    userBanned.create(
      { banId, userId: ban.userId, at: now.toISOString() },
      { id: `user-banned-${banId}` },
    ),
  ];
  if (ban.endsAt) {
    events.push(
      userBanScheduled.create(
        { banId, version: ban.version, endsAt: ban.endsAt.toISOString() },
        { id: `user-ban-scheduled-${banId}-${ban.version}` },
      ),
    );
  }
  await send(events);
  return 'started';
}

// ------------------------------------------------------------------ the per-ban timers (K3.2, K4.1)

/** The durable steps a timer needs; the jobs pass Inngest's, a test real sleeps. */
export interface TimerSteps {
  sleepUntil: (id: string, at: Date) => Promise<unknown>;
  sleep: (id: string, ms: number) => Promise<unknown>;
  run: (id: string, work: () => Promise<string>) => Promise<string>;
}

/** How long a timer waits again when the job's clock ran ahead of the database's. */
const SETTLE_MS = 2_000;
const SETTLE_TRIES = 3;

/** Runs `work`, and again after a short wait while it answers `early`. */
async function untilSettled(
  step: TimerSteps,
  id: string,
  work: () => Promise<string>,
  early: string,
  tries = 0,
): Promise<string> {
  const result = await step.run(tries === 0 ? id : `${id}-again-${tries}`, work);
  if (result !== early || tries >= SETTLE_TRIES) return result;
  await step.sleep(`settle-${id}-${tries}`, SETTLE_MS);
  return untilSettled(step, id, work, early, tries + 1);
}

/** `ban-pending-cap` (A91.4): sleeps until the cap and starts the ban if it still waits. */
export async function pendingCapRun(
  step: TimerSteps,
  data: { banId: string; capAt: string },
): Promise<string> {
  await step.sleepUntil('wait-for-cap', new Date(data.capAt));
  return untilSettled(step, 'start', () => startWaitingBan(data.banId, 'cap'), 'not-yet');
}

/** `ban-expiry` (K4.1): sleeps until the end and ends this version of the ban. */
export async function expiryRun(
  step: TimerSteps,
  data: { banId: string; version: number; endsAt: string },
): Promise<string> {
  await step.sleepUntil('wait-for-end', new Date(data.endsAt));
  return untilSettled(step, 'expire', () => expireBanNow(data.banId, data.version), 'early');
}

/** F7's assignment end for the delivery a ban waits for. */
export async function startAfterDelivery(
  deliveryId: string,
  how: string,
): Promise<'started' | 'not-pending' | 'not-yet' | 'not-found' | 'none'> {
  const ban = await runAsSystem('ban waiting', (ctx) =>
    repo.findPendingBanForDelivery(ctx, deliveryId),
  );
  if (!ban) return 'none';
  return startWaitingBan(
    ban.id,
    how === 'delivered' || how === 'handed-over' ? 'delivered' : 'cancelled',
  );
}

// ------------------------------------------------------------------ ending on its own (K4)

/**
 * K4.1: the sleeper's end, a no-op when the version moved or the ban already ended. `early` when
 * the same version is still active: the job's clock ran ahead of the database's.
 */
export async function expireBanNow(
  banId: string,
  version: number | null,
  now = new Date(),
): Promise<'expired' | 'not-due' | 'early'> {
  const outcome = await runAsSystem('ban expiry', async (ctx) => {
    const r = await repo.expireBan(ctx, banId, version);
    if (r.outcome === 'ended') {
      await audit(ctx, {
        action: 'user.ban-expired',
        targetType: 'user',
        targetId: String(r.userId),
        data: { banId },
      });
    }
    return r;
  });
  if (outcome.outcome !== 'ended') {
    if (outcome.state !== 'ACTIVE') return 'not-due';
    const ban = await runAsSystem('ban expiry', (ctx) => repo.findBan(ctx, banId));
    return ban?.state === 'ACTIVE' && ban.endsAt && (version === null || ban.version === version)
      ? 'early'
      : 'not-due';
  }
  const userId = String(outcome.userId);
  await announceUserChanged(userId, await staffOf(userId), now);
  await send([
    userUnbanned.create(
      { banId, userId, how: 'expired', wasActive: true, at: now.toISOString() },
      { id: `user-unbanned-${banId}` },
    ),
  ]);
  return 'expired';
}

/** §3.6: the end effects, planned once per ended ban; nothing for one that never started. */
export async function planEndEffects(
  banId: string,
  how: 'lifted' | 'expired' | 'undone' | 'cancelled',
  wasActive: boolean,
): Promise<number> {
  if (how === 'cancelled' || !wasActive) {
    const ban = await runAsSystem('ban end', (ctx) => repo.findBan(ctx, banId));
    if (ban) await announceUserChanged(ban.userId, await staffOf(ban.userId));
    return 0;
  }
  return runAsSystem('ban end', async (ctx) => {
    const ban = await repo.findBan(ctx, banId);
    if (!ban) return 0;
    const person = await repo.findMailFacts(ctx, ban.userId);
    const start = await repo.effectsOf(ctx, banId, 'start');
    // S5.3: the apology goes only if the ban's own email went.
    const emailed = start.some((e) => e.kind === 'email' && e.state === 'done');
    const email =
      Boolean(person && !person.isDemo && !person.deleted) && (how !== 'undone' || emailed);
    await repo.planEffect(ctx, banId, 'end', 'ratings', '', {});
    await repo.planEffect(ctx, banId, 'end', 'flags', '', {});
    if (email) {
      await repo.planEffect(ctx, banId, 'end', 'email', '', {
        kind: how === 'undone' ? 'undone' : 'active-again',
      });
    }
    return email ? 3 : 2;
  });
}

// ------------------------------------------------------------------ the sweep (§3.5)

const SWEEP_KEY = 'users:ban-sweep';

/** Runs `work` for each item one after another and collects the answers. */
function inTurn<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  return items.reduce<Promise<R[]>>(
    async (answers, item) => [...(await answers), await work(item)],
    Promise.resolve([]),
  );
}

/**
 * Every minute, working when the last run is `BAN_EXPIRY_SWEEP_SECONDS` old: ends what should
 * have ended, starts what should have started, re-sends stuck effects, and alerts on a mismatch.
 */
export async function sweepBans(now = new Date()): Promise<{
  expired: number;
  started: number;
  resent: number;
  mismatches: number;
} | null> {
  // The cron runs every minute; this gate makes it work once per knob period (300 s).
  const seconds = Math.max(55, usersTimings().sweepSeconds);
  const free = await redis
    .set(SWEEP_KEY, now.toISOString(), 'EX', seconds - 5, 'NX')
    .catch(() => 'OK');
  if (free !== 'OK') return null;
  const due = await runAsSystem('ban sweep', (ctx) => repo.dueBans(ctx));
  // One ban at a time, so a backlog never takes the whole connection pool.
  const expired = await inTurn(due.expire, (ban) => expireBanNow(ban.id, null, now));
  const started = await inTurn(due.start, async (ban) => {
    if (ban.pendingCapAt && ban.pendingCapAt <= now) return startWaitingBan(ban.id, 'cap', now);
    const delivery = ban.startsAfterDeliveryId
      ? await runAsSystem('ban sweep', (ctx) =>
          repo.deliveryNow(ctx, ban.startsAfterDeliveryId ?? ''),
        )
      : null;
    return startWaitingBan(
      ban.id,
      delivery?.status === 'DELIVERED' ? 'delivered' : 'cancelled',
      now,
    );
  });
  const stuck = await runAsSystem('ban sweep', (ctx) => repo.stuckBans(ctx));
  const resend = await runAsSystem('ban sweep', (ctx) => repo.findBans(ctx, stuck));
  if (resend.length > 0) {
    logger.warn({ alert: 'ban-effects-stuck', count: resend.length }, 'ban effects still pending');
    // A fresh id: the first event was taken, so only a new one runs the pending effects again.
    await send(
      resend.map((ban) =>
        userBanned.create(
          { banId: ban.id, userId: ban.userId, at: now.toISOString() },
          { id: `user-banned-${ban.id}-${Math.floor(now.getTime() / 600_000)}` },
        ),
      ),
    );
  }
  const mismatches = await runAsSystem('ban sweep', (ctx) => repo.mirrorMismatches(ctx));
  if (mismatches > 0) {
    logger.error({ alert: 'ban-mirror-mismatch', count: mismatches }, 'ban mirror mismatch');
  }
  return {
    expired: expired.filter((r) => r === 'expired').length,
    started: started.filter((r) => r === 'started').length,
    resent: resend.length,
    mismatches,
  };
}

// ------------------------------------------------------------------ sessions ended without a ban (§10, §11)

/** Repeats the realtime cut; a courier signed out everywhere goes offline (A96). */
export async function afterSessionsEnded(data: {
  userId: string;
  cause: 'role' | 'sign-out-everywhere';
  partnerId: string | null;
  /** When the sessions ended, so a session made after it ignores the repeat. */
  at?: string;
}): Promise<void> {
  await announceSessionEnded(data.userId, data.partnerId, data.at ? new Date(data.at) : undefined);
  if (data.cause === 'sign-out-everywhere' && data.partnerId) {
    await takePartnerOffline(data.partnerId, 'signed-out');
  }
}
