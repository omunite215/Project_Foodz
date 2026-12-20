import 'server-only';
import { randomInt } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import {
  AppError,
  type AppErrorCode,
  demoReadOnly,
  forbidden,
  notFound,
  rateLimited,
} from '@/server/errors';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { countHourly } from '@/server/modules/partners/location-store';
import { promotionsTimings } from '@/server/modules/promotions/timings';
import { passStepUp, stepUpFreshUntilFor } from '@/server/modules/staff/service';
import { utcInstant } from '@/server/modules/users/text';
import { zoneAt } from './access';
import { changesOf, getCouponView, isPublic, termsOf } from './directory';
import { announceCoupon, announceShowing } from './live';
import * as repo from './repo';
import { type CouponTerms, givesMoreAway, isBig, madeUpCode, termsFromInput } from './rules';
import {
  type CouponDeleteResult,
  type CouponRefusalDetails,
  type CouponSwitchResult,
  type CouponWriteResult,
  createCouponInput,
  deleteCouponInput,
  switchCouponInput,
  undoCouponSwitchInput,
  updateCouponInput,
} from './schema';
import {
  campaignAlertWords,
  changeLines,
  COUPON_NOTICES,
  COUPON_REFUSALS,
  endedWords,
  termsProblemWords,
} from './text';

/*
 * Coupon writes (contract §11): non-demo ADMIN only; the code step before anything that gives
 * money away; one transaction through the database function with its audit; then the catalog,
 * realtime and the big-coupon alert after commit. Store credit and personal codes are refused.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : null);
const num = (value: unknown) => (typeof value === 'number' ? value : null);

/** A stored term as the audit keeps it. */
function jsonValue(value: unknown): string | number | boolean | null | string[] {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return value;
  if (Array.isArray(value))
    return value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));
  return JSON.stringify(value);
}

function requireWrite(actor: UserActor, permission: 'create' | 'update' | 'delete') {
  if (actor.isDemo) throw demoReadOnly('Read-only in the demo');
  if (!can(actor.role, { coupon: [permission] })) throw forbidden();
}

const refusal = (
  code: AppErrorCode,
  words: string,
  status = 409,
  extra: CouponRefusalDetails = {},
) => new AppError(code, words, status, { details: { words, closeOnly: true, ...extra } });

/** The code step for a change that gives more away (§12); records how it passed. */
async function codeStep(
  actor: UserActor,
  more: boolean,
  code: unknown,
  now: Date,
): Promise<'entered' | 'window' | 'none'> {
  if (!more) return 'none';
  if (await stepUpFreshUntilFor(actor, now)) return 'window';
  await passStepUp(actor, code, now, 'promotions');
  return 'entered';
}

function outcomeError(
  outcome: repo.Outcome,
  facts: { code: string; now: Date; zone: string; actor: UserActor },
): AppError {
  const { now, zone } = facts;
  switch (outcome.outcome) {
    case 'not-allowed':
      return forbidden();
    case 'demo':
      return demoReadOnly('Read-only in the demo');
    case 'not-found':
      return notFound('That coupon');
    case 'not-yours':
      return refusal('FORBIDDEN', COUPON_REFUSALS.notYours, 403);
    case 'window-over':
      return refusal('UNDO_WINDOW_OVER', COUPON_REFUSALS.undoWindowOver);
    case 'store-credit':
      return refusal('STORE_CREDIT_READ_ONLY', COUPON_REFUSALS.storeCredit);
    case 'locked':
      return refusal('CODE_LOCKED_AFTER_USE', COUPON_REFUSALS.locked(num(outcome.uses) ?? 1), 409, {
        uses: num(outcome.uses) ?? 1,
      });
    case 'below-uses': {
      const uses = num(outcome.uses) ?? 0;
      const words = COUPON_REFUSALS.belowUses(uses);
      return new AppError('LIMIT_BELOW_USES', words, 409, {
        fieldErrors: { usageLimit: [words] },
        details: { words, closeOnly: false, uses } satisfies CouponRefusalDetails,
      });
    }
    case 'in-use':
      return refusal('COUPON_IN_USE', COUPON_REFUSALS.inUse);
    case 'ended':
      return refusal(
        'COUPON_ENDED',
        endedWords(
          text(outcome.code) ?? facts.code,
          text(outcome.endsAt) ? utcInstant(String(outcome.endsAt)) : now,
          now,
          zone,
        ),
      );
    case 'taken': {
      const code = text(outcome.code) ?? facts.code;
      const words =
        outcome.race === true
          ? COUPON_REFUSALS.takenRace(code, text(outcome.createdBy))
          : COUPON_REFUSALS.taken(
              code,
              text(outcome.status) ?? 'on',
              text(outcome.endsAt) ? utcInstant(String(outcome.endsAt)) : null,
              now,
              zone,
            );
      return new AppError('CODE_TAKEN', words, 409, {
        fieldErrors: { code: [words] },
        details: { words, closeOnly: false } satisfies CouponRefusalDetails,
      });
    }
    case 'rate-limited': {
      const retryAt = text(outcome.retryAt)
        ? utcInstant(String(outcome.retryAt))
        : new Date(now.getTime() + 3_600_000);
      const clock = retryAt
        .toLocaleString('en-US', {
          timeZone: zone,
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        })
        .replace(' AM', ' am')
        .replace(' PM', ' pm');
      const error = rateLimited(
        `You've created 20 coupons this hour. Try again at ${clock}, or ask another admin.`,
        Math.max(1, Math.ceil((retryAt.getTime() - now.getTime()) / 1000)),
      );
      return new AppError(error.code, error.message, error.status, {
        retryAfterSeconds: error.retryAfterSeconds,
        details: { retryAt: retryAt.toISOString() },
      });
    }
    case 'state':
      return refusal('STALE_VERSION', COUPON_REFUSALS.state(facts.code, outcome.isActive === true));
    case 'invalid': {
      const problems = Array.isArray(outcome.problems) ? outcome.problems.filter(isRecord) : [];
      return invalidProblems(
        problems.map((p) => {
          const field = text(p.field) ?? 'starts';
          const code = text(p.code) ?? 'SCHEDULE_INVALID';
          const why = text(p.why) ?? '';
          return {
            field,
            code,
            words:
              code === 'CODE_RESERVED'
                ? termsProblemWords({ field: 'code', code: 'CODE_RESERVED' })
                : termsProblemWords({
                    field: field === 'ends' ? 'ends' : 'starts',
                    code: 'SCHEDULE_INVALID',
                    why,
                  }),
          };
        }),
      );
    }
    default:
      logger.error({ outcome: outcome.outcome }, 'unexpected coupon outcome');
      return new AppError('CONFLICT', 'Something changed. Open the coupon again.', 409);
  }
}

function invalidProblems(problems: { field: string; code: string; words: string }[]) {
  const fieldErrors: Record<string, string[]> = {};
  for (const p of problems) (fieldErrors[p.field] ??= []).push(p.words);
  return new AppError('INVALID_INPUT', problems[0]?.words ?? 'Check the highlighted fields.', 422, {
    fieldErrors,
    details: { problems } satisfies CouponRefusalDetails,
  });
}

async function staleError(
  ctx: DbContext,
  actor: UserActor,
  couponId: string,
  type: string,
  now: Date,
  zone: string,
) {
  const [latest] = await repo.latestEvents(ctx, [couponId]);
  const lines = latest ? changeLines(changesOf(latest.changes), type, now, zone) : [];
  const by = latest
    ? latest.actorKind === 'system'
      ? 'Foodz'
      : actor.isDemo && latest.actorId !== actor.userId
        ? `${latest.actorName.charAt(0)}•••`
        : latest.actorName
    : 'Someone';
  const words = COUPON_REFUSALS.stale(by, latest?.at ?? now, lines, now, zone);
  return new AppError('STALE_VERSION', words, 409, {
    details: {
      words,
      closeOnly: false,
      latest: { version: latest?.version ?? 0, changes: lines },
    } satisfies CouponRefusalDetails,
  });
}

function payloadOf(terms: CouponTerms, extra: Record<string, unknown>) {
  return {
    code: terms.code,
    description: terms.description,
    type: terms.type,
    value: terms.value,
    maxDiscountCents: terms.maxDiscountCents,
    cuisines: terms.cuisines,
    minSubtotalCents: terms.minSubtotalCents,
    firstOrderOnly: terms.firstOrderOnly,
    usageLimit: terms.usageLimit,
    perUserLimit: terms.perUserLimit,
    startsAt: terms.startsAt.toISOString(),
    endsAt: terms.endsAt?.toISOString() ?? null,
    ...extra,
  };
}

/** Z16.1: the 6th big coupon an admin creates or opens up in an hour raises an alert. */
async function noteBig(actor: UserActor, terms: CouponTerms) {
  if (!isBig(terms)) return;
  try {
    const count = await countHourly('coupon-big', actor.userId);
    if (count >= 6)
      logger.warn(
        { alert: 'coupon-big-burst', userId: actor.userId, count },
        'many big coupons this hour',
      );
  } catch (error) {
    logger.warn({ err: error }, 'big coupon count unavailable');
  }
}

const MAX_GENERATED_TRIES = 5;

// ------------------------------------------------------------------ create (§11.2)

export async function createCoupon(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<CouponWriteResult> {
  const parsed = createCouponInput.parse(input);
  requireWrite(actor, 'create');
  const zone = await zoneAt(appNow);
  // "Now" is the database's clock, which reads the code's status: on as soon as it is saved.
  const now = await runAs(actor, (ctx) => repo.databaseNow(ctx));
  const { terms, problems } = termsFromInput(parsed.terms, null, now, zone);
  if (problems.length > 0 || !terms) {
    throw invalidProblems(
      problems.map((p) => ({ field: p.field, code: p.code, words: termsProblemWords(p) })),
    );
  }
  const stepUp = await codeStep(actor, true, parsed.stepUp, now);

  // A made-up code someone just took: make another and try again (A117.4).
  const insert = async (
    code: string,
    tries: number,
  ): Promise<{ outcome: repo.Outcome; code: string }> => {
    try {
      return {
        outcome: await insertCoupon(actor, parsed, { ...terms, code }, stepUp, now, zone),
        code,
      };
    } catch (error) {
      if (
        error instanceof AppError &&
        error.code === 'CODE_TAKEN' &&
        parsed.terms.code.generated &&
        tries < MAX_GENERATED_TRIES
      ) {
        return insert(await freeCode(actor), tries + 1);
      }
      throw error;
    }
  };
  const { outcome, code } = await insert(terms.code, 1);
  const couponId = String(outcome.couponId);
  if (outcome.outcome === 'done') {
    await announceCoupon({ id: couponId, kind: 'saved', version: 1 });
    await noteBig(actor, terms);
  }
  const view = await getCouponView(actor, couponId, now);
  return {
    coupon: view,
    noticeWords: COUPON_NOTICES.created(view.code),
    campaignAlert: null,
    codeNote: code !== terms.code ? COUPON_REFUSALS.generatedRetaken(view.code) : null,
    replayed: outcome.outcome === 'replayed',
  };
}

async function insertCoupon(
  actor: UserActor,
  parsed: ReturnType<typeof createCouponInput.parse>,
  terms: CouponTerms,
  stepUp: 'entered' | 'window' | 'none',
  now: Date,
  zone: string,
): Promise<repo.Outcome> {
  const box: { outcome: repo.Outcome | null } = { outcome: null };
  await runAs(actor, async (ctx) => {
    const outcome = await repo.saveCoupon(
      ctx,
      payloadOf(terms, {
        newId: uuidv7(),
        key: parsed.idempotencyKey,
        startKind: parsed.terms.starts.kind,
        on: parsed.on,
        stepUp,
      }),
    );
    box.outcome = outcome;
    if (outcome.outcome === 'replayed') return;
    if (outcome.outcome !== 'done')
      throw outcomeError(outcome, { code: terms.code, now, zone, actor });
    await audit(ctx, {
      action: 'coupon.created',
      targetType: 'coupon',
      targetId: String(outcome.couponId),
      data: {
        code: terms.code,
        version: 1,
        stepUp,
        terms: {
          type: terms.type,
          value: terms.value,
          maxDiscountCents: terms.maxDiscountCents,
          cuisines: terms.cuisines,
          minSubtotalCents: terms.minSubtotalCents,
          firstOrderOnly: terms.firstOrderOnly,
          usageLimit: terms.usageLimit,
          perUserLimit: terms.perUserLimit,
          startsAt: terms.startsAt.toISOString(),
          endsAt: terms.endsAt?.toISOString() ?? null,
          on: parsed.on,
          descriptionGiven: Boolean(terms.description),
        },
      },
    });
  });
  return box.outcome ?? { outcome: 'not-found' };
}

// ------------------------------------------------------------------ update (§11.2)

export async function updateCoupon(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<CouponWriteResult> {
  const parsed = updateCouponInput.parse(input);
  requireWrite(actor, 'update');
  const zone = await zoneAt(appNow);
  // The code's start and end are read against the database's clock, read with the row.
  const { stored, now } = await runAs(actor, async (ctx) => ({
    now: await repo.databaseNow(ctx),
    stored: await repo.findCoupon(ctx, parsed.couponId),
  }));
  if (!stored) throw notFound('That coupon');
  if (!isPublic(stored)) throw refusal('STORE_CREDIT_READ_ONLY', COUPON_REFUSALS.storeCredit);
  if (stored.version !== parsed.expectedVersion) {
    throw await runAs(actor, (ctx) => staleError(ctx, actor, stored.id, stored.type, now, zone));
  }
  const old = termsOf(stored);
  const { terms, problems } = termsFromInput(
    parsed.terms,
    { startsAt: stored.startsAt, endsAt: stored.endsAt },
    now,
    zone,
  );
  if (problems.length > 0 || !terms) {
    throw invalidProblems(
      problems.map((p) => ({ field: p.field, code: p.code, words: termsProblemWords(p) })),
    );
  }
  if (terms.usageLimit !== null && terms.usageLimit < stored.usedCount) {
    throw outcomeError(
      { outcome: 'below-uses', uses: stored.usedCount },
      { code: stored.code, now, zone, actor },
    );
  }
  const more = givesMoreAway(old, terms);
  const stepUp = await codeStep(actor, more.more, parsed.stepUp, now);
  const box: { outcome: repo.Outcome | null } = { outcome: null };
  await runAs(actor, async (ctx) => {
    const outcome = await repo.saveCoupon(
      ctx,
      payloadOf(terms, {
        couponId: stored.id,
        expectedVersion: parsed.expectedVersion,
        key: parsed.idempotencyKey,
        startKind: parsed.terms.starts.kind === 'keep' ? 'keep' : 'at',
        startsAt: terms.startsAt.toISOString(),
        stepUp,
      }),
    );
    box.outcome = outcome;
    if (outcome.outcome === 'replayed') return;
    if (outcome.outcome === 'stale')
      throw await staleError(ctx, actor, stored.id, stored.type, now, zone);
    if (outcome.outcome !== 'done')
      throw outcomeError(outcome, { code: terms.code, now, zone, actor });
    if (outcome.unchanged === true) return;
    const changes = changesOf(outcome.changes);
    await audit(ctx, {
      action: 'coupon.updated',
      targetType: 'coupon',
      targetId: stored.id,
      data: {
        code: terms.code,
        version: num(outcome.version),
        stepUp,
        changes: Object.fromEntries(
          changes
            .filter((c) => c.field !== 'description')
            .map((c) => [c.field, [jsonValue(c.old), jsonValue(c.new)]]),
        ),
        descriptionChanged: changes.some((c) => c.field === 'description'),
      },
    });
  });
  const outcome: repo.Outcome = box.outcome ?? { outcome: 'not-found' };
  if (outcome.outcome === 'done' && outcome.unchanged !== true) {
    await announceCoupon({
      id: stored.id,
      kind: 'saved',
      version: num(outcome.version) ?? stored.version + 1,
    });
    await announceToCampaigns(actor, stored.id, now);
    if (more.more) await noteBig(actor, terms);
  }
  const view = await getCouponView(actor, stored.id, now);
  const naming =
    view.campaigns.length > 0 ? await campaignAlert(actor, stored.id, old.code, now) : null;
  return {
    coupon: view,
    noticeWords: COUPON_NOTICES.saved(view.code),
    campaignAlert: naming,
    codeNote: null,
    replayed: outcome.outcome === 'replayed',
  };
}

async function campaignAlert(actor: UserActor, couponId: string, code: string, now: Date) {
  const campaigns = await runAs(actor, (ctx) => repo.campaignsShowing(ctx, [couponId], now));
  const naming = campaigns.find((c) => c.subtitle?.toUpperCase().includes(code));
  return naming?.subtitle
    ? { campaignId: naming.id, words: campaignAlertWords(naming.title, naming.subtitle) }
    : null;
}

/** Tells the campaigns showing this code that it changed (staff acceptance S4). */
async function announceToCampaigns(actor: UserActor, couponId: string, now: Date) {
  const campaigns = await runAs(actor, (ctx) => repo.campaignsShowing(ctx, [couponId], now));
  await announceShowing(campaigns);
}

// ------------------------------------------------------------------ switch, undo (§11.3)

export async function switchCoupon(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<CouponSwitchResult> {
  const parsed = switchCouponInput.parse(input);
  requireWrite(actor, 'update');
  const zone = await zoneAt(appNow);
  const { stored, now } = await runAs(actor, async (ctx) => ({
    now: await repo.databaseNow(ctx),
    stored: await repo.findCoupon(ctx, parsed.couponId),
  }));
  if (!stored) throw notFound('That coupon');
  if (!isPublic(stored)) throw refusal('STORE_CREDIT_READ_ONLY', COUPON_REFUSALS.storeCredit);
  if (parsed.on && stored.endsAt && stored.endsAt <= now) {
    throw refusal('COUPON_ENDED', endedWords(stored.code, stored.endsAt, now, zone));
  }
  // Switching on gives more away; switching off never asks (§12).
  const stepUp = await codeStep(actor, parsed.on, parsed.stepUp, now);
  const box: { outcome: repo.Outcome | null } = { outcome: null };
  await runAs(actor, async (ctx) => {
    const outcome = await repo.switchCoupon(
      ctx,
      stored.id,
      parsed.on,
      parsed.expectedVersion,
      parsed.idempotencyKey,
      stepUp,
      promotionsTimings().undoSeconds,
    );
    box.outcome = outcome;
    if (outcome.outcome === 'replayed') return;
    if (outcome.outcome === 'stale')
      throw await staleError(ctx, actor, stored.id, stored.type, now, zone);
    if (outcome.outcome !== 'done')
      throw outcomeError(outcome, { code: stored.code, now, zone, actor });
    await audit(ctx, {
      action: parsed.on ? 'coupon.switched-on' : 'coupon.switched-off',
      targetType: 'coupon',
      targetId: stored.id,
      data: { code: stored.code, version: num(outcome.version), stepUp },
    });
  });
  const outcome: repo.Outcome = box.outcome ?? { outcome: 'not-found' };
  if (outcome.outcome === 'done') {
    await announceCoupon({
      id: stored.id,
      kind: 'switched',
      version: num(outcome.version) ?? stored.version + 1,
    });
    await announceToCampaigns(actor, stored.id, now);
    if (parsed.on) await noteBig(actor, termsOf(stored));
  }
  const view = await getCouponView(actor, stored.id, now);
  const until = text(outcome.undoUntil);
  const eventId = text(outcome.eventId);
  // The deadline and the clock it was set by, read together (design 3.1: the screen counts the
  // time left from this pair, never from this server's clock).
  const dbNow = text(outcome.dbNow);
  return {
    coupon: view,
    noticeWords: parsed.on ? COUPON_NOTICES.on(view.code) : COUPON_NOTICES.off(view.code),
    undo:
      !parsed.on && until && eventId
        ? {
            eventId,
            until: utcInstant(until).toISOString(),
            at: utcInstant(dbNow ?? until).toISOString(),
          }
        : null,
    replayed: outcome.outcome === 'replayed',
  };
}

export async function undoCouponSwitch(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CouponSwitchResult> {
  const parsed = undoCouponSwitchInput.parse(input);
  requireWrite(actor, 'update');
  const zone = await zoneAt(now);
  const box: { outcome: repo.Outcome | null } = { outcome: null };
  await runAs(actor, async (ctx) => {
    const outcome = await repo.undoSwitch(ctx, parsed.eventId);
    box.outcome = outcome;
    if (outcome.outcome === 'replayed') return;
    if (outcome.outcome === 'state')
      throw refusal(
        'STALE_VERSION',
        'The coupon changed since it was switched off. Check it, then switch it on.',
      );
    if (outcome.outcome !== 'done')
      throw outcomeError(outcome, { code: text(outcome.code) ?? '', now, zone, actor });
    await audit(ctx, {
      action: 'coupon.switched-on',
      targetType: 'coupon',
      targetId: String(outcome.couponId),
      data: { code: text(outcome.code), version: num(outcome.version), undo: true },
    });
  });
  const outcome: repo.Outcome = box.outcome ?? { outcome: 'not-found' };
  const couponId = text(outcome.couponId) ?? '';
  if (outcome.outcome === 'done') {
    await announceCoupon({ id: couponId, kind: 'switched', version: num(outcome.version) ?? 1 });
    await announceToCampaigns(actor, couponId, now);
  }
  const view = await getCouponView(actor, couponId, now);
  return {
    coupon: view,
    noticeWords: COUPON_NOTICES.onAgain(view.code),
    undo: null,
    replayed: outcome.outcome === 'replayed',
  };
}

// ------------------------------------------------------------------ delete (§11.4)

export async function deleteCoupon(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CouponDeleteResult> {
  const parsed = deleteCouponInput.parse(input);
  requireWrite(actor, 'delete');
  const zone = await zoneAt(now);
  const box: { code: string } = { code: '' };
  await runAs(actor, async (ctx) => {
    const outcome = await repo.deleteCoupon(ctx, parsed.couponId, parsed.expectedVersion);
    if (outcome.outcome === 'stale') {
      throw refusal(
        'STALE_VERSION',
        'This coupon changed since you opened it. Check it, then try again.',
      );
    }
    if (outcome.outcome !== 'done') throw outcomeError(outcome, { code: '', now, zone, actor });
    box.code = text(outcome.code) ?? '';
    await audit(ctx, {
      action: 'coupon.deleted',
      targetType: 'coupon',
      targetId: parsed.couponId,
      data: { code: box.code, version: parsed.expectedVersion },
    });
  });
  await announceCoupon({ id: parsed.couponId, kind: 'deleted', version: parsed.expectedVersion });
  return { noticeWords: COUPON_NOTICES.deleted(box.code) };
}

// ------------------------------------------------------------------ make one up (§10.7)

async function freeCode(actor: UserActor, tries = MAX_GENERATED_TRIES): Promise<string> {
  if (tries <= 0)
    throw new AppError('CONFLICT', "We couldn't make up a free code. Try again.", 409);
  const code = madeUpCode((max) => randomInt(max));
  const taken = await runAs(actor, (ctx) => repo.findByCode(ctx, code));
  return taken ? freeCode(actor, tries - 1) : code;
}

export async function suggestCouponCode(actor: UserActor): Promise<{ code: string }> {
  requireWrite(actor, 'create');
  return { code: await freeCode(actor) };
}
