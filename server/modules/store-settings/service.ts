import 'server-only';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { runAs, runAsSystem } from '@/server/db/context';
import { AppError, demoReadOnly, forbidden, invalidInput } from '@/server/errors';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { expireMenuCache } from '@/server/modules/menu/cache';
import { openState, pauseActive } from '@/server/modules/menu/hours';
import { openingHoursSchema } from '@/server/modules/menu/schema';
import { passStepUp, stepUpFreshUntilFor } from '@/server/modules/staff/service';
import { clockAt } from '@/server/security/rate-limit';
import * as repo from './repo';
import {
  changeLines,
  effectsFor,
  feeExamples,
  fromOpeningHours,
  hoursErrors,
  isRisky,
  missingTicks,
  MOVE_LIMIT_M,
  MOVE_TICK_M,
  moveMeters,
  savedWords,
  ticksFor,
  toOpeningHours,
} from './rules';
import {
  PAUSE_MINUTES,
  pauseOrdersInput,
  previewStoreChangeInput,
  resumeOrdersInput,
  saveStoreSectionInput,
  type OrdersNow,
  type SaveAnswer,
  type SectionChange,
  type StoreChangePreview,
  type StoreSettingsPage,
  type StoreValues,
} from './schema';

/*
 * F18 §9, §11: the store settings page, its review and save, and pausing new orders. ADMIN
 * only; the demo admin reads every value and changes nothing. The rule (open, closing, pause)
 * lives in TS; the definer functions check who, the version, the key and the bounds again.
 */

const MINUTE_MS = 60_000;

// ------------------------------------------------------------------ who

/** `settings: read`: ADMIN and the demo admin (A273). */
function requireSettingsReader(actor: UserActor) {
  if (!can(actor.role, { settings: ['read'] })) throw forbidden();
}

/** `settings: update`: a real ADMIN; the demo admin gets DEMO_READ_ONLY. */
function requireSettingsWriter(actor: UserActor) {
  if (!can(actor.role, { settings: ['update'] })) throw forbidden();
  if (actor.isDemo) throw demoReadOnly('Read-only in the demo.');
}

/** `settings: pause`: a real ADMIN, no code (U14). */
function requirePauser(actor: UserActor) {
  if (!can(actor.role, { settings: ['pause'] })) throw forbidden();
  if (actor.isDemo) throw demoReadOnly('Read-only in the demo.');
}

/** May this person pause new orders from the board and the settings page? */
export const canPauseOrders = (actor: UserActor) =>
  !actor.isDemo && can(actor.role, { settings: ['pause'] });

// ------------------------------------------------------------------ reading

function valuesOf(row: repo.StoreRow): StoreValues {
  const hours = openingHoursSchema.safeParse(row.openingHours);
  return {
    kitchen: {
      storeName: row.storeName,
      addressText: row.addressText,
      point: { lat: row.lat, lng: row.lng },
    },
    delivery: {
      deliveryRadiusKm: row.deliveryRadiusKm,
      baseDeliveryFeeCents: row.baseDeliveryFeeCents,
      perKmFeeCents: row.perKmFeeCents,
    },
    tax: { taxRateBps: row.taxRateBps },
    hours: fromOpeningHours(hours.success ? hours.data : {}),
  };
}

function openNow(row: repo.StoreRow, now: Date) {
  const hours = openingHoursSchema.safeParse(row.openingHours);
  const open = openState(hours.success ? hours.data : {}, row.timezone, now);
  const pause = row.ordersPausedUntil ? { until: row.ordersPausedUntil } : null;
  return { open, paused: pauseActive(pause, open, now) };
}

function ordersNowOf(row: repo.StoreRow, now: Date): OrdersNow {
  const { open, paused } = openNow(row, now);
  const zone = row.timezone;
  if (paused && row.ordersPausedUntil) {
    return {
      state: 'paused',
      words: row.ordersPausedUntilClosing
        ? 'New orders paused until closing'
        : `New orders paused until ${clockAt(row.ordersPausedUntil, zone)}`,
      closesAt: open.closesAt?.at ?? null,
      pausedUntil: row.ordersPausedUntil.toISOString(),
      untilClosing: row.ordersPausedUntilClosing,
    };
  }
  if (open.isOpen) {
    return {
      state: 'open',
      words: open.closesAt
        ? `Open · taking orders until ${clockAt(new Date(open.closesAt.at), zone)}`
        : 'Open · taking orders around the clock',
      closesAt: open.closesAt?.at ?? null,
      pausedUntil: null,
      untilClosing: false,
    };
  }
  return {
    state: 'closed',
    words: open.opensAt
      ? `Closed · opens ${open.opensAt.day === 'today' ? 'today' : open.opensAt.day === 'tomorrow' ? 'tomorrow' : 'later this week'} at ${clockAt(new Date(open.opensAt.at), zone)}`
      : 'Closed · no opening hours set',
    closesAt: null,
    pausedUntil: null,
    untilClosing: false,
  };
}

/** The lengths that end before the current opening's real end (§9.1). */
function pauseOptionsOf(ordersNow: OrdersNow, now: Date) {
  if (ordersNow.state !== 'open') return [];
  const closes = ordersNow.closesAt ? new Date(ordersNow.closesAt).getTime() : Infinity;
  return PAUSE_MINUTES.filter((minutes) => now.getTime() + minutes * MINUTE_MS <= closes);
}

async function readRow(actor: UserActor) {
  const row = await runAs(actor, (ctx) => repo.findStoreRow(ctx));
  if (!row) throw new Error('Store settings are missing. Run the seed.');
  return row;
}

/** The page's read (§9.1): never defaults; a failed read throws. */
export async function storeSettings(
  actor: UserActor,
  now = new Date(),
): Promise<StoreSettingsPage> {
  requireSettingsReader(actor);
  const row = await readRow(actor);
  const ordersNow = ordersNowOf(row, now);
  const fresh = actor.isDemo ? null : await stepUpFreshUntilFor(actor, now);
  return {
    version: row.storeVersion,
    values: valuesOf(row),
    timeZone: row.timezone,
    ordersNow,
    readOnly: actor.isDemo,
    canPause: canPauseOrders(actor),
    pauseOptions: pauseOptionsOf(ordersNow, now),
    untilClosingWords:
      ordersNow.state === 'open' && ordersNow.closesAt
        ? clockAt(new Date(ordersNow.closesAt), row.timezone)
        : null,
    stepUpFreshUntil: fresh?.toISOString() ?? null,
    serverNow: now.toISOString(),
  };
}

/** The board's store block (B16): the pause, and whether this person may change it. */
export async function boardPause(actor: UserActor, now = new Date()) {
  const row = await readRow(actor);
  const ordersNow = ordersNowOf(row, now);
  return {
    ordersNow,
    canPause: canPauseOrders(actor),
    pauseOptions: pauseOptionsOf(ordersNow, now),
    untilClosingWords:
      ordersNow.state === 'open' && ordersNow.closesAt
        ? clockAt(new Date(ordersNow.closesAt), row.timezone)
        : null,
  };
}
export type BoardPause = Awaited<ReturnType<typeof boardPause>>;

// ------------------------------------------------------------------ the review and the save

function checkHours(change: SectionChange) {
  if (change.section !== 'hours') return;
  const errors = hoursErrors(change.values);
  if (Object.keys(errors).length > 0) {
    throw invalidInput('Check the highlighted days.', errors);
  }
}

function moveRefusal(
  current: StoreValues,
  change: SectionChange,
  facts: { kitchenOpen: boolean; inProgress: number },
) {
  if (change.section !== 'kitchen') return null;
  const meters = moveMeters(current.kitchen.point, change.values.point);
  if (meters > MOVE_LIMIT_M) {
    return {
      code: 'MOVE_TOO_FAR' as const,
      message: `That's ${Math.round(meters / 1000)} km from the kitchen. Foodz has one kitchen, so a move this far needs a developer.`,
      details: { km: Math.round(meters / 100) / 10 },
    };
  }
  if (meters > MOVE_TICK_M && (facts.kitchenOpen || facts.inProgress > 0)) {
    const orders =
      facts.inProgress === 1
        ? '1 order is in progress.'
        : `${facts.inProgress} orders are in progress.`;
    return {
      code: 'MOVE_WHILE_OPEN' as const,
      message: `Moving the kitchen more than 1 km can only be saved while it's closed and no orders are in progress.${facts.inProgress > 0 ? ` ${orders}` : ' The kitchen is open now.'}`,
      details: { kitchenOpen: facts.kitchenOpen, inProgress: facts.inProgress },
    };
  }
  return null;
}

export async function previewStoreChange(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<StoreChangePreview> {
  requireSettingsWriter(actor);
  const input = previewStoreChangeInput.parse(rawInput);
  checkHours(input.change);
  const { row, inProgress } = await runAs(actor, async (ctx) => ({
    row: await repo.findStoreRow(ctx),
    inProgress: input.change.section === 'kitchen' ? await repo.ordersInProgress(ctx) : 0,
  }));
  if (!row) throw new Error('Store settings are missing. Run the seed.');
  const current = valuesOf(row);
  const changes = changeLines(current, input.change);
  const risky = isRisky(current, input.change);
  const refusal = moveRefusal(current, input.change, {
    kitchenOpen: openNow(row, now).open.isOpen,
    inProgress,
  });
  return {
    section: input.change.section,
    currentVersion: row.storeVersion,
    nothingChanged: changes.length === 0,
    changes,
    examples: feeExamples(current, input.change),
    effects: effectsFor(input.change),
    ticks: ticksFor(current, input.change),
    stepUpRequired: risky && !(await stepUpFreshUntilFor(actor, now)),
    refusal: refusal ? { code: refusal.code, message: refusal.message } : null,
  };
}

const storeError = (code: string): AppError => {
  switch (code) {
    case 'STALE_VERSION':
      return new AppError(
        'STALE_VERSION',
        'Someone changed the store settings since you opened this page. Review the change, then save again.',
        409,
      );
    case 'DEMO_READ_ONLY':
      return demoReadOnly('Read-only in the demo.');
    case 'MOVE_TOO_FAR':
      return new AppError(
        'MOVE_TOO_FAR',
        'That point is more than 25 km from the kitchen. Foodz has one kitchen, so a move this far needs a developer.',
        422,
      );
    case 'STEP_UP_REQUIRED':
      return new AppError(
        'STEP_UP_REQUIRED',
        'Enter a code from your authenticator app to continue.',
        403,
        { details: { action: 'settings', windowMinutes: 10 } },
      );
    case 'INVALID_STATE':
      return new AppError('INVALID_STATE', 'That has already changed. Refresh to see it.', 409);
    case 'INVALID_INPUT':
      return invalidInput('Check the highlighted fields.');
    default:
      return forbidden();
  }
};

/** Runs a definer call, turning its raised codes into the shipped errors (§20). */
async function definer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const code = repo.storeFailure(error);
    if (code) throw storeError(code);
    throw error;
  }
}

export async function saveStoreSection(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<SaveAnswer> {
  requireSettingsWriter(actor);
  const input = saveStoreSectionInput.parse(rawInput);
  const { change } = input;
  checkHours(change);

  // The code step, before the transaction (it has its own, as built).
  const live = await readRow(actor);
  const risky = isRisky(valuesOf(live), change);
  let codeChecked = false;
  if (risky) {
    codeChecked = true;
    if (!(await stepUpFreshUntilFor(actor, now))) {
      await passStepUp(actor, input.stepUp, now, 'settings');
    }
  }

  const result = await definer(() =>
    runAs(actor, async (ctx) => {
      const row = await repo.findStoreRow(ctx);
      if (!row) throw new Error('Store settings are missing. Run the seed.');
      const current = valuesOf(row);
      const replay = row.storeVersion === input.baseVersion + 1;
      if (row.storeVersion !== input.baseVersion && !replay) throw storeError('STALE_VERSION');
      if (!replay) {
        const inProgress = change.section === 'kitchen' ? await repo.ordersInProgress(ctx) : 0;
        const refusal = moveRefusal(current, change, {
          kitchenOpen: openNow(row, now).open.isOpen,
          inProgress,
        });
        if (refusal) {
          throw new AppError(
            refusal.code,
            refusal.message,
            refusal.code === 'MOVE_TOO_FAR' ? 422 : 409,
            { details: refusal.details },
          );
        }
        const missing = missingTicks(ticksFor(current, change), input.ticks);
        if (missing.length > 0) {
          throw new AppError('CONFIRM_REQUIRED', 'Tick each check in the review, then save.', 422, {
            details: { ticks: missing },
          });
        }
      }
      const values =
        change.section === 'hours'
          ? { openingHours: toOpeningHours(change.values) }
          : (change.values as Record<string, unknown>);
      const saved = await repo.saveSection(ctx, {
        section: change.section,
        values,
        baseVersion: input.baseVersion,
        key: input.key,
        codeChecked,
      });
      if (!saved.replayed) {
        const lines = changeLines(current, change);
        await audit(ctx, {
          action: 'settings.changed',
          targetType: 'store_settings',
          targetId: '1',
          data: {
            version: saved.version,
            section: change.section,
            fields: lines.map((line) => line.label),
            from: Object.fromEntries(lines.map((line) => [line.label, line.from])),
            to: Object.fromEntries(lines.map((line) => [line.label, line.to])),
            codeChecked,
          },
        });
      }
      return saved;
    }),
  );
  await expireMenuCache();
  logger.info({ version: result.version, section: change.section }, 'store settings saved');
  return { version: result.version, replayed: result.replayed, words: savedWords(change) };
}

// ------------------------------------------------------------------ pausing new orders (§11)

export async function pauseOrders(actor: UserActor, rawInput: unknown, now = new Date()) {
  requirePauser(actor);
  const input = pauseOrdersInput.parse(rawInput);
  const answer = await definer(() =>
    runAs(actor, async (ctx) => {
      const row = await repo.findStoreRow(ctx);
      if (!row) throw new Error('Store settings are missing. Run the seed.');
      const { open, paused } = openNow(row, now);
      if (paused) throw new AppError('INVALID_STATE', 'New orders are already paused.', 409);
      if (!open.isOpen) {
        throw new AppError(
          'STORE_CLOSED',
          "The kitchen isn't taking orders now, so there's nothing to pause.",
          409,
        );
      }
      const closesAt = open.closesAt ? new Date(open.closesAt.at) : null;
      let until: Date;
      if ('untilClosing' in input) {
        // Around the clock: a day at most.
        until = closesAt ?? new Date(now.getTime() + 24 * 60 * MINUTE_MS - MINUTE_MS);
      } else {
        until = new Date(now.getTime() + input.minutes * MINUTE_MS);
        if (closesAt && until > closesAt) {
          const message = `The kitchen closes at ${clockAt(closesAt, row.timezone)}, so choose Until closing.`;
          throw invalidInput(message, { minutes: [message] });
        }
      }
      const untilClosing = 'untilClosing' in input;
      const saved = await repo.pauseOrders(ctx, until, untilClosing);
      await audit(ctx, {
        action: 'orders.paused',
        targetType: 'store_settings',
        targetId: '1',
        data: { until: saved.until.toISOString(), untilClosing },
      });
      return {
        until: saved.until.toISOString(),
        untilClosing,
        words: untilClosing
          ? 'New orders are paused until closing.'
          : `New orders are paused until ${clockAt(saved.until, row.timezone)}.`,
      };
    }),
  );
  await expireMenuCache();
  return answer;
}

export async function resumeOrders(actor: UserActor, rawInput: unknown, now = new Date()) {
  requirePauser(actor);
  resumeOrdersInput.parse(rawInput);
  const answer = await definer(() =>
    runAs(actor, async (ctx) => {
      const row = await repo.findStoreRow(ctx);
      if (!row) throw new Error('Store settings are missing. Run the seed.');
      if (!openNow(row, now).paused) {
        throw new AppError('INVALID_STATE', "New orders aren't paused.", 409);
      }
      const saved = await repo.resumeOrders(ctx);
      const minutesEarly = saved.pausedUntil
        ? Math.max(0, Math.round((saved.pausedUntil.getTime() - now.getTime()) / MINUTE_MS))
        : 0;
      await audit(ctx, {
        action: 'orders.resumed',
        targetType: 'store_settings',
        targetId: '1',
        data: { early: minutesEarly > 0, minutesEarly },
      });
      return { words: 'Taking new orders again.' };
    }),
  );
  await expireMenuCache();
  return answer;
}

// ------------------------------------------------------------------ checkout's check (S1)

/** STORE_PAUSED (409): nothing was charged, and the cart is kept. */
export function storePaused(
  pause: { until: Date; untilClosing: boolean },
  timeZone: string,
): AppError {
  const message = pause.untilClosing
    ? "We've paused new orders for the rest of today while the kitchen catches up. Nothing was charged, and your cart is saved."
    : `We've paused new orders until ${clockAt(pause.until, timeZone)} while the kitchen catches up. Nothing was charged, and your cart is saved.`;
  return new AppError('STORE_PAUSED', message, 409, {
    details: { until: pause.until.toISOString(), untilClosing: pause.untilClosing },
  });
}

/** The pause in force now, read fresh from the database (checkout's first check), or null. */
export async function currentOrdersPause(now = new Date()) {
  const row = await runAsSystem('checkout pause', (ctx) => repo.findOrdersPause(ctx));
  if (!row?.ordersPausedUntil || row.ordersPausedUntil.getTime() <= now.getTime()) return null;
  return {
    until: row.ordersPausedUntil,
    untilClosing: row.ordersPausedUntilClosing,
    timeZone: row.timezone,
  };
}
