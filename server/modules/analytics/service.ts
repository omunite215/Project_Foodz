import 'server-only';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs, runAsSystem } from '@/server/db/context';
import { AppError } from '@/server/errors';
import { audit } from '@/server/modules/audit/service';
import { onlineSecondsWithin, reportFigures } from '@/server/modules/earnings/rules';
import { comparisonOf } from '@/lib/analytics/compare';
import {
  addDays,
  canReadFile,
  pointsOf,
  type RangeRefusal,
  resolveRange,
  SECTION_PERMISSION,
  type SectionId,
} from '@/lib/analytics/sections';
import { overviewFileName } from '@/lib/analytics/text';
import { addStoreDays, toStoreWall } from '@/lib/store-time';
import * as repo from './repo';
import { type CsvFile, overviewCsv } from './csv';
import {
  type Comparison,
  dishesInput,
  exportBody,
  rangeInput,
  type RangeQuery,
  type SectionOf,
  type TodaySoFar,
} from './schema';
import {
  campaignsSection,
  codesSection,
  type CourierFacts,
  couriersSection,
  deliverySection,
  dishesSection,
  type Frame,
  ordersSection,
  paymentsSection,
  refundsSection,
  salesSection,
  type Shape,
  shapeOf,
  sumDays,
  todaySoFar,
} from './shape';

/*
 * The overview (F16 brief §5): one read per section, each checked against its own permission
 * here as well as in the wrapper, each answering only the actor's scope. The reads run as the
 * platform (row-level security lets `system` read orders), so the scope comes from the actor:
 * the store's figures for real staff, sample and demo orders for the demo admin.
 */

const RANGE_WORDS: Record<RangeRefusal['code'], string> = {
  RANGE_INVALID: "We couldn't read those dates.",
  RANGE_TOO_LONG: 'These dates cover more than 366 days. Choose fewer dates.',
  RANGE_BEFORE_FIGURES: "Foodz doesn't have figures for those dates yet.",
};

function rangeRefused(refusal: RangeRefusal): AppError {
  const { code, ...details } = refusal;
  return new AppError(code, RANGE_WORDS[code], 422, { details });
}

export const sectionNotAllowed = () =>
  new AppError(
    'SECTION_NOT_ALLOWED',
    'Your access to these figures changed. Reload the page.',
    403,
  );

function requireSection(actor: UserActor, section: SectionId) {
  if (!can(actor.role, { analytics: [SECTION_PERMISSION[section]] })) throw sectionNotAllowed();
}

/** A section's frame plus the UTC bounds of its range and comparison, read once. */
interface ReadFrame extends Frame {
  window: repo.Window;
  earlier: repo.Window | null;
}

/**
 * The range, its comparison and its points, from the store's clock and first day. The windows
 * carry their store midnights as instants, so each read filters the indexed column on plain
 * values the planner can estimate.
 */
async function frameFor(
  ctx: DbContext,
  shape: Shape,
  query: Pick<RangeQuery, 'from' | 'to' | 'compare'>,
): Promise<ReadFrame> {
  const clock = await repo.storeClock(ctx);
  const first = await repo.firstDay(ctx, shape.demo);
  const resolved = resolveRange(query, first, clock.today);
  if (!resolved.ok) throw rangeRefused(resolved.refusal);
  const range = resolved.range;
  let comparison: Comparison = { from: null, to: null, kind: null, state: 'off' };
  if (query.compare === 'previous') {
    const earlier = comparisonOf(range);
    comparison = {
      ...earlier,
      state: first === null || earlier.from < first ? 'before-figures' : 'ok',
    };
  }
  const compared = comparison.state === 'ok' && comparison.from && comparison.to;
  const [start, end, earlierStart, earlierEnd] = await repo.midnights(ctx, [
    range.from,
    addDays(range.to, 1),
    comparison.from ?? range.from,
    addDays(comparison.to ?? range.to, 1),
  ]);
  if (!start || !end || !earlierStart || !earlierEnd) throw new Error('store days unavailable');
  return {
    range,
    comparison,
    points: pointsOf(range),
    comparePoints:
      comparison.from && comparison.to
        ? pointsOf({ from: comparison.from, to: comparison.to, by: range.by })
        : [],
    asOf: clock.now.toISOString(),
    shape,
    window: { from: range.from, to: range.to, start, end },
    earlier:
      compared && comparison.from && comparison.to
        ? { from: comparison.from, to: comparison.to, start: earlierStart, end: earlierEnd }
        : null,
  };
}

async function orderDays(ctx: DbContext, frame: ReadFrame) {
  const { earlier } = frame;
  // One query at a time: they share the transaction's connection.
  const days = await repo.dayFacts(ctx, frame.shape.demo, frame.window);
  const earlierDays = earlier ? await repo.dayFacts(ctx, frame.shape.demo, earlier) : [];
  return { days, earlier: earlierDays };
}

const readTooSlow = () =>
  new AppError('READ_TOO_SLOW', 'That took too long to add up. Try a shorter range.', 503);

/** Every overview read: as the platform, JIT off, each statement cancelled after 5 s. */
export async function analyticsRead<T>(work: (ctx: DbContext) => Promise<T>): Promise<T> {
  try {
    return await runAsSystem(
      'analytics-read',
      async (ctx) => {
        await repo.limitRead(ctx);
        return work(ctx);
      },
      { timeoutMs: 20_000 },
    );
  } catch (error) {
    if (repo.cancelledByTimeout(error)) throw readTooSlow();
    throw error;
  }
}

type Builder<S extends SectionId> = (
  ctx: DbContext,
  frame: ReadFrame,
  input: unknown,
) => Promise<SectionOf<S>>;

const BUILDERS: { [S in SectionId]: Builder<S> } = {
  sales: async (ctx, frame) => salesSection(frame, await orderDays(ctx, frame)),
  payments: async (ctx, frame) => paymentsSection(frame, await orderDays(ctx, frame)),
  orders: async (ctx, frame) => {
    const { earlier } = frame;
    const none = { customers: 0, returning: 0 };
    const days = await orderDays(ctx, frame);
    const customers = await repo.customerCounts(ctx, frame.shape.demo, frame.window);
    const earlierCustomers = earlier
      ? await repo.customerCounts(ctx, frame.shape.demo, earlier)
      : none;
    return ordersSection(frame, { ...days, customers, earlierCustomers });
  },
  refunds: async (ctx, frame) => {
    const days = await orderDays(ctx, frame);
    const cancelReasons = await repo.cancelReasons(ctx, frame.shape.demo, frame.window);
    return refundsSection(frame, { ...days, cancelReasons });
  },
  codes: async (ctx, frame) => {
    const { earlier } = frame;
    const days = await orderDays(ctx, frame);
    const codes = await repo.codeFacts(ctx, frame.shape.demo, frame.window);
    const earlierCodes = earlier ? await repo.codeFacts(ctx, frame.shape.demo, earlier) : [];
    return codesSection(frame, {
      codes,
      earlierCodes,
      totals: sumDays(days.days),
      earlierTotals: sumDays(days.earlier),
    });
  },
  campaigns: async (ctx, frame) =>
    campaignsSection(frame, {
      campaigns: await repo.campaignFacts(ctx, frame.shape.demo, frame.window),
      today: frame.range.includesToday ? frame.range.to : '',
    }),
  dishes: async (ctx, frame, input) => {
    const query = dishesInput.parse(input);
    return dishesSection(frame, {
      dishes: await repo.dishFacts(ctx, frame.shape.demo, frame.window),
      query,
    });
  },
  delivery: async (ctx, frame) => {
    const { earlier } = frame;
    const days = await orderDays(ctx, frame);
    const minutes = await repo.doorMinutes(ctx, frame.shape.demo, frame.window);
    const earlierMinutes = earlier ? await repo.doorMinutes(ctx, frame.shape.demo, earlier) : [];
    return deliverySection(frame, { ...days, minutes, earlierMinutes });
  },
  couriers: async (ctx, frame) => couriersSection(frame, await courierFigures(ctx, frame)),
};

/** Couriers in three reads over the range and its comparison together, split afterwards. */
async function courierFigures(ctx: DbContext, frame: ReadFrame) {
  const { earlier, window } = frame;
  const rows = await repo.courierRows(ctx, frame.shape.demo, {
    from: earlier?.from ?? window.from,
    to: window.to,
    start: earlier?.start ?? window.start,
    end: window.end,
  });
  const now = new Date(frame.asOf);
  const build = (part: repo.Window): CourierFacts[] => {
    const byId = new Map<string, CourierFacts>();
    const courier = (id: string, name: string) => {
      const found = byId.get(id);
      if (found) return found;
      const fresh: CourierFacts = {
        id,
        name,
        onlineSeconds: 0,
        deliveries: 0,
        roadSeconds: [],
        earned: 0,
      };
      byId.set(id, fresh);
      return fresh;
    };
    const sessionsBy = new Map<string, { startedAt: Date; endedAt: Date | null }[]>();
    for (const session of rows.sessions) {
      courier(session.partnerId, session.name);
      sessionsBy.set(session.partnerId, [...(sessionsBy.get(session.partnerId) ?? []), session]);
    }
    for (const [id, sessions] of sessionsBy) {
      courier(id, '').onlineSeconds = onlineSecondsWithin(sessions, part.start, part.end, now);
    }
    for (const delivery of rows.deliveries) {
      if (delivery.day < part.from || delivery.day > part.to) continue;
      const row = courier(delivery.partnerId, delivery.name);
      row.deliveries += 1;
      if (delivery.roadSeconds !== null) row.roadSeconds.push(delivery.roadSeconds);
    }
    for (const day of rows.ledger) {
      if (day.day < part.from || day.day > part.to) continue;
      // F9's own figure: delivery pay + tips + adjustments, never worked out again (C 172).
      courier(day.partnerId, day.name).earned += reportFigures(
        {
          deliveries: day.deliveries,
          deliveryPayCents: day.deliveryPayCents,
          tipsCents: day.tipsCents,
          adjustmentsCents: day.adjustmentsCents,
          cashCollectedCents: 0,
          cashHandedInCents: 0,
          paidOutCents: 0,
        },
        0,
      ).earnedCents;
    }
    return [...byId.values()];
  };
  const inPart = (part: repo.Window) =>
    rows.deliveries.filter((d) => d.day >= part.from && d.day <= part.to);
  return {
    couriers: build(window),
    earlierCouriers: earlier ? build(earlier) : [],
    deliveryDays: inPart(window),
    earlierDeliveryDays: earlier ? inPart(earlier) : [],
  };
}

/** One section of the overview for the actor's role and scope (A214-A226). */
export async function overviewSection<S extends SectionId>(
  actor: UserActor,
  section: S,
  input: unknown,
): Promise<SectionOf<S>> {
  requireSection(actor, section);
  const query = section === 'dishes' ? dishesInput.parse(input) : rangeInput.parse(input);
  const shape = shapeOf(actor.role, actor.isDemo);
  return analyticsRead(async (ctx) => {
    const frame = await frameFor(ctx, shape, query);
    return BUILDERS[section](ctx, frame, query);
  });
}

/**
 * Today so far (A215): today's orders against the same weekday a week earlier, up to the same
 * time of day on the store's clock (F12's store time keeps the wall clock across a change).
 */
export async function overviewToday(actor: UserActor): Promise<TodaySoFar> {
  if (!can(actor.role, { analytics: ['read-service'] })) throw sectionNotAllowed();
  const shape = shapeOf(actor.role, actor.isDemo);
  return analyticsRead(async (ctx) => {
    const clock = await repo.storeClock(ctx);
    const wall = toStoreWall(clock.now, clock.zone);
    const compareDay = addDays(clock.today, -7);
    const moved = addStoreDays(clock.today, wall.time, -7, clock.zone, 'first');
    const until = moved.ok ? moved.at : new Date(clock.now.getTime() - 7 * 86_400_000);
    const [start, end, earlierStart, earlierEnd] = await repo.midnights(ctx, [
      clock.today,
      addDays(clock.today, 1),
      compareDay,
      addDays(compareDay, 1),
    ]);
    if (!start || !end || !earlierStart || !earlierEnd) throw new Error('store days unavailable');
    const today = { from: clock.today, to: clock.today, start, end };
    const days = await repo.dayFacts(ctx, shape.demo, today);
    const earlier = await repo.dayFacts(ctx, shape.demo, {
      from: compareDay,
      to: compareDay,
      start: earlierStart,
      end: until < earlierEnd ? until : earlierEnd,
    });
    const minutes = await repo.doorMinutes(ctx, shape.demo, today);
    return todaySoFar({
      day: clock.today,
      asOf: clock.now.toISOString(),
      today: sumDays(days),
      minutes,
      compareDay,
      until: until.toISOString(),
      earlier: sumDays(earlier),
      shape,
    });
  });
}

/**
 * `POST /admin/overview/export` (A231): one file for the range, built from the same reads as
 * the page, audited before it is sent. The route checks `export`; this checks the file's read.
 */
export async function exportOverviewFile(actor: UserActor, input: unknown): Promise<CsvFile> {
  const body = exportBody.parse(input);
  if (!canReadFile(actor.role, body.file)) throw sectionNotAllowed();
  const shape = shapeOf(actor.role, actor.isDemo);
  const query = { from: body.from, to: body.to, compare: 'none' as const };
  const csv = await analyticsRead(async (ctx) => {
    const frame = await frameFor(ctx, shape, query);
    return overviewCsv(body.file, frame, {
      days: () => repo.dayFacts(ctx, shape.demo, frame.window),
      minutes: () => repo.doorMinutes(ctx, shape.demo, frame.window),
      section: (section, extra) => BUILDERS[section](ctx, frame, { ...query, ...extra }),
    });
  });
  const fileName = overviewFileName(body.file, csv.from, csv.to, actor.isDemo);
  await runAs(actor, (ctx) =>
    audit(ctx, {
      action: 'report.exported',
      targetType: 'report',
      targetId: `overview-${body.file}`,
      data: { kind: 'overview', file: body.file, from: csv.from, to: csv.to, rows: csv.rows },
    }),
  );
  return { fileName, body: csv.body, rows: csv.rows };
}
