import 'server-only';
import { formatPrice } from '@/lib/format';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import { notFound } from '@/server/errors';
import { normalizeCode } from '@/server/modules/cart/schema';
import { promoMessage } from '@/server/modules/cart/promo-text';
import { dayWords, maskName } from '@/server/modules/promotions/words';
import { stepUpFreshUntilFor } from '@/server/modules/staff/service';
import { PLACEMENT_WORDS } from '@/server/modules/campaigns/text';
import { requireCouponRead, zoneAt } from './access';
import { getStoreCredit } from './credits';
import * as repo from './repo';
import {
  type CouponTerms,
  couponStatusOf,
  givesMoreAway,
  guessable,
  locksFor,
  termsFromInput,
  termsToForm,
  usesParts,
} from './rules';
import {
  type CouponActions,
  type CouponCampaignRef,
  type CouponChangePreview,
  type CouponHistoryEntry,
  type CouponHistoryPage,
  type CouponRow,
  type CouponsPage,
  type CouponStatus,
  type CouponView,
  type CustomerWordsPreview,
  couponHistoryInput,
  couponsQueryInput,
  couponTermsInput,
  type PickableCoupon,
  previewCouponChangeInput,
  previewCustomerWordsInput,
  previewSwitchOffInput,
} from './schema';
import {
  type Change,
  campaignNamingWords,
  cartsGetWords,
  changeLines,
  COUPON_SORT_CAPTIONS,
  COUPON_STATUS_NAMES,
  COUPON_TAB_CAPTIONS,
  couponCountWords,
  couponHistoryWords,
  couponStatusWords,
  customerEndsWords,
  DEMO_READ_ONLY,
  endedWords,
  exampleCartWords,
  givesWords,
  GUESSING_WARNING,
  headerWords,
  lockWords,
  inProgressWords,
  minimumWords,
  pickerWords,
  SUPPORT_READ_ONLY,
  switchOffLines,
  termsSummary,
  usesWords,
  whoWords,
} from './text';

/*
 * Coupon reads (contract §10): the list, a coupon, its history, the campaign picker and the
 * previews. Store credit and personal codes never show here (their page answers 404).
 */

export interface CouponViewer {
  userId: string;
  isDemo: boolean;
  canWrite: boolean;
}

export const couponViewerOf = (actor: UserActor): CouponViewer => ({
  userId: actor.userId,
  isDemo: actor.isDemo,
  canWrite: !actor.isDemo && can(actor.role, { coupon: ['update'] }),
});

const isPublic = (row: { isStoreCredit: boolean; ownerUserId: string | null }) =>
  !row.isStoreCredit && row.ownerUserId === null;

export const termsOf = (row: repo.CouponRecord): CouponTerms => ({
  code: row.code,
  description: row.description,
  type: row.type,
  value: row.value,
  maxDiscountCents: row.maxDiscountCents,
  cuisines: row.cuisines,
  minSubtotalCents: row.minSubtotalCents,
  firstOrderOnly: row.firstOrderOnly,
  usageLimit: row.usageLimit,
  perUserLimit: row.perUserLimit,
  startsAt: row.startsAt,
  endsAt: row.endsAt,
});

const nameFor = (viewer: CouponViewer, actorId: string | null, name: string | null) =>
  name === null ? null : viewer.isDemo && actorId !== viewer.userId ? maskName(name) : name;

function actionsOf(status: CouponStatus, viewer: CouponViewer, deletable: boolean): CouponActions {
  const write = viewer.canWrite;
  return {
    switchOff: write && (status === 'on' || status === 'scheduled' || status === 'used-up'),
    switchOn: write && status === 'off',
    duplicate: write,
    delete: write && deletable,
    readOnly: !write,
  };
}

function campaignRefs(
  rows: Awaited<ReturnType<typeof repo.campaignsShowing>>,
  couponId: string,
  now: Date,
): CouponCampaignRef[] {
  return rows
    .filter((c) => c.couponId === couponId)
    .map((c) => {
      const status = c.pausedAt ? 'paused' : c.startsAt && c.startsAt > now ? 'scheduled' : 'live';
      return {
        id: c.id,
        title: c.title,
        placementWords: PLACEMENT_WORDS[c.placement].short,
        statusWords: `${PLACEMENT_WORDS[c.placement].short} · ${status}`,
      };
    });
}

interface RowContext {
  uses: Map<string, { held: number; used: number; rows: number }>;
  campaigns: Awaited<ReturnType<typeof repo.campaignsShowing>>;
  names: Map<string, string>;
  undos: repo.CouponEventRow[];
  named: Set<string>;
}

async function rowContext(
  ctx: DbContext,
  rows: readonly repo.CouponRecord[],
  viewer: CouponViewer,
  now: Date,
): Promise<RowContext> {
  const ids = rows.map((r) => r.id);
  const uses = await repo.useCounts(ctx, ids);
  const campaigns = await repo.campaignsShowing(ctx, ids, now);
  const names = await repo.staffNames(
    ctx,
    rows.flatMap((r) => [r.disabledBy, r.createdBy]),
  );
  const undos = await repo.openUndos(ctx, ids, viewer.userId, now);
  // A coupon named by any campaign or version can't be deleted (open question 13).
  const named = await repo.namedCoupons(ctx, ids);
  return { uses, campaigns, names, undos, named };
}

function rowOf(
  row: repo.CouponRecord,
  context: RowContext,
  viewer: CouponViewer,
  now: Date,
  zone: string,
): CouponRow {
  const counts = context.uses.get(row.id) ?? { held: 0, used: 0, rows: 0 };
  const status = couponStatusOf(row, now);
  // Masked for the demo admin like every other staff name (staff acceptance S5).
  const disabledBy = row.disabledBy
    ? nameFor(viewer, row.disabledBy, context.names.get(row.disabledBy) ?? null)
    : null;
  const statusWords = couponStatusWords(
    {
      status,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      disabledAt: row.disabledAt,
      disabledBy,
      usedCount: row.usedCount,
      usageLimit: row.usageLimit,
    },
    now,
    zone,
  );
  const parts = usesParts({
    usedCount: row.usedCount,
    onHold: counts.held,
    used: counts.used,
    usageLimit: row.usageLimit,
  });
  const uses = usesWords(parts);
  const undo = context.undos.find(
    (e) => e.couponId === row.id && e.version === row.version && e.undoUntil,
  );
  const deletable = row.usedCount === 0 && counts.rows === 0 && !context.named.has(row.id);
  return {
    id: row.id,
    code: row.code,
    description: row.description,
    givesWords: givesWords(row),
    minimumWords: minimumWords(row),
    whoWords: whoWords(row),
    firstOrderOnly: row.firstOrderOnly,
    usedCount: row.usedCount,
    onHold: counts.held,
    usageLimit: row.usageLimit,
    usesWords: uses.words,
    usesSpoken: uses.spoken,
    status,
    statusWords: statusWords.words,
    statusSpoken: statusWords.spoken,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    campaigns: campaignRefs(context.campaigns, row.id, now),
    version: row.version,
    actions: actionsOf(status, viewer, deletable),
    undo: undo?.undoUntil ? { eventId: undo.id, until: undo.undoUntil.toISOString() } : null,
  };
}

// ------------------------------------------------------------------ the list (§10.1)

const TYPE_FILTER = { percent: 'PERCENT', amount: 'FIXED', freeDelivery: 'FREE_DELIVERY' } as const;

export async function getCouponsPage(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<CouponsPage> {
  requireCouponRead(actor);
  const query = couponsQueryInput.parse(input);
  const viewer = couponViewerOf(actor);
  const zone = await zoneAt(appNow);
  const pageSize = 50;
  if (query.tab === 'credit') {
    const credit = await getStoreCredit(actor, { q: query.q, page: query.page }, appNow);
    const { counts, credits } = await runAs(actor, async (ctx) => ({
      counts: await repo.countByStatus(ctx),
      credits: await repo.countCredits(ctx),
    }));
    return {
      serverNow: appNow.toISOString(),
      query,
      rows: [],
      total: credit.total,
      page: credit.page,
      pageCount: credit.pageCount,
      pageSize,
      counts: countsOf(counts, credits),
      captionWords: `Store credit, newest first, ${credit.total === 1 ? '1 credit' : `${credit.total} credits`}`,
      countWords: credit.total === 1 ? '1 credit' : `${credit.total} credits`,
      credit,
    };
  }
  const tab = query.tab;
  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const code = normalizeCode(query.q);
    const page = await repo.findListPage(ctx, {
      tab,
      q: query.q,
      codePart: /^[A-Z0-9-]+$/.test(code) ? code : '',
      types: query.type.map((t) => TYPE_FILTER[t]),
      cuisines: query.cuisine.filter((c) => c !== 'every'),
      every: query.cuisine.includes('every'),
      first: query.first,
      campaign: query.campaign,
      sort: query.sort,
      offset: (query.page - 1) * pageSize,
      limit: pageSize,
    });
    const statusCounts = await repo.countByStatus(ctx);
    const credits = await repo.countCredits(ctx);
    const rows = await repo.findCoupons(ctx, page.ids);
    const context = await rowContext(ctx, rows, viewer, now);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
      serverNow: now.toISOString(),
      query,
      rows: page.ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [rowOf(row, context, viewer, now, zone)] : [];
      }),
      total: page.total,
      page: query.page,
      pageCount: Math.max(1, Math.ceil(page.total / pageSize)),
      pageSize,
      counts: countsOf(statusCounts, credits),
      captionWords: `${COUPON_TAB_CAPTIONS[tab]}, ${COUPON_SORT_CAPTIONS[query.sort]}, ${couponCountWords(page.total)}`,
      countWords: couponCountWords(page.total),
      credit: null,
    };
  });
}

/**
 * These coupons' rows as the list shows them, in the order asked, whatever their tab: a list
 * holding rows a change moved off its tab changes them in place (design 1.10). A missing id
 * is left out.
 */
export async function getCouponRows(
  actor: UserActor,
  ids: readonly string[],
  appNow = new Date(),
): Promise<CouponRow[]> {
  requireCouponRead(actor);
  const viewer = couponViewerOf(actor);
  const zone = await zoneAt(appNow);
  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const rows = await repo.findCoupons(ctx, ids);
    const context = await rowContext(ctx, rows, viewer, now);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [rowOf(row, context, viewer, now, zone)] : [];
    });
  });
}

function countsOf(counts: Map<string, number>, credit: number): CouponsPage['counts'] {
  return {
    on: counts.get('on') ?? 0,
    scheduled: counts.get('scheduled') ?? 0,
    off: counts.get('off') ?? 0,
    ended: (counts.get('ended') ?? 0) + (counts.get('used-up') ?? 0),
    credit,
  };
}

// ------------------------------------------------------------------ a coupon (§10.2)

export async function getCouponView(
  actor: UserActor,
  couponId: string,
  appNow = new Date(),
): Promise<CouponView> {
  requireCouponRead(actor);
  const viewer = couponViewerOf(actor);
  const zone = await zoneAt(appNow);
  const fresh = viewer.canWrite ? await stepUpFreshUntilFor(actor, appNow) : null;
  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const row = await repo.findCoupon(ctx, couponId);
    if (!row || !isPublic(row)) throw notFound('That coupon');
    const context = await rowContext(ctx, [row], viewer, now);
    const base = rowOf(row, context, viewer, now, zone);
    const counts = context.uses.get(row.id) ?? { held: 0, used: 0, rows: 0 };
    const locks = locksFor({ usedCount: row.usedCount, redemptions: counts.rows });
    const [latest] = await repo.latestEvents(ctx, [row.id]);
    // No creator: it came with the seed. A creator whose name can't be read is "someone".
    const createdBy = row.createdBy
      ? (nameFor(viewer, row.createdBy, context.names.get(row.createdBy) ?? null) ?? 'someone')
      : null;
    const status = base.status;
    const lastLines = latest ? changeLines(changesOf(latest.changes), row.type, now, zone) : [];
    const lastBy = latest
      ? latest.actorKind === 'system'
        ? 'Foodz'
        : nameFor(viewer, latest.actorId, latest.actorName)
      : null;
    return {
      serverNow: now.toISOString(),
      id: row.id,
      code: row.code,
      description: row.description,
      terms: termsToForm(termsOf(row), zone),
      status,
      statusWords: base.statusWords,
      firstOrderOnly: row.firstOrderOnly,
      headerWords: headerWords({
        counted: row.usedCount,
        limit: row.usageLimit,
        createdBy,
        createdAt: row.createdAt,
        version: row.version,
        now,
        zone,
      }),
      usedCount: row.usedCount,
      onHold: counts.held,
      redemptions: counts.rows,
      locked: {
        code: locks.code,
        type: locks.type,
        words: locks.code
          ? lockWords({
              usedCount: row.usedCount,
              orders: counts.rows,
              held: counts.held,
              givenBack: Math.max(0, counts.rows - counts.held - counts.used),
            })
          : null,
      },
      minUsageLimit: row.usedCount,
      lastChangeWords: latest
        ? `${lastBy ?? 'Someone'} saved changes at ${latest.at.toLocaleString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit', hour12: true }).replace(' AM', ' am').replace(' PM', ' pm')}${lastLines.length ? ` (${lastLines.map((l) => l.label.toLowerCase()).join(', ')})` : ''}.`
        : '',
      timeZone: zone,
      campaigns: base.campaigns,
      version: row.version,
      stepUpFreshUntil: fresh?.toISOString() ?? null,
      endedWords:
        status === 'ended' && row.endsAt ? endedWords(row.code, row.endsAt, now, zone) : null,
      actions: { ...base.actions, save: viewer.canWrite },
      readOnlyWords: viewer.isDemo ? DEMO_READ_ONLY : viewer.canWrite ? null : SUPPORT_READ_ONLY,
      undo: base.undo,
    };
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const EVENT_KINDS: readonly CouponHistoryEntry['kind'][] = [
  'created',
  'updated',
  'switched-off',
  'switched-on',
  'undone',
  'used-up',
];

const isCuisine = (value: unknown): value is CouponTerms['cuisines'][number] =>
  value === 'KOREAN' || value === 'THAI' || value === 'VIETNAMESE';

export function changesOf(value: unknown): Change[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item)) return [];
    return typeof item.field === 'string'
      ? [{ field: item.field, old: item.old ?? null, new: item.new ?? null }]
      : [];
  });
}

// ------------------------------------------------------------------ history (§10.4)

export async function getCouponHistory(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CouponHistoryPage> {
  requireCouponRead(actor);
  const parsed = couponHistoryInput.parse(input);
  const viewer = couponViewerOf(actor);
  const zone = await zoneAt(now);
  const before = parsed.cursor ? new Date(parsed.cursor) : null;
  return runAs(actor, async (ctx) => {
    const row = await repo.findCoupon(ctx, parsed.couponId);
    if (!row || !isPublic(row)) throw notFound('That coupon');
    const events = await repo.eventsPage(
      ctx,
      parsed.couponId,
      before && !Number.isNaN(before.getTime()) ? before : null,
      51,
    );
    const page = events.slice(0, 50);
    const entries: CouponHistoryEntry[] = page.map((event) => {
      const kind = EVENT_KINDS.find((k) => k === event.kind) ?? 'updated';
      const changes = changesOf(event.changes);
      const lines = changeLines(changes, row.type, now, zone);
      const created = kind === 'created' ? summaryOfCreated(changes, zone, now) : null;
      const words = couponHistoryWords({
        kind,
        actorName: nameFor(viewer, event.actorId, event.actorName),
        actorKind: event.actorKind,
        stepUp: event.stepUp,
        lines,
        summary: created,
      });
      return {
        id: event.id,
        at: event.at.toISOString(),
        dayWords: dayWords(event.at, zone, new Date(0)),
        timeWords: event.at
          .toLocaleString('en-US', {
            timeZone: zone,
            hour: 'numeric',
            minute: '2-digit',
            hour12: true,
          })
          .replace(' AM', ' am')
          .replace(' PM', ' pm'),
        kind,
        lines: words.lines,
        details: words.details,
        codeChecked: words.codeChecked,
      };
    });
    return {
      entries,
      nextCursor: events.length > 50 ? (page.at(-1)?.at.toISOString() ?? null) : null,
    };
  });
}

function summaryOfCreated(changes: readonly Change[], zone: string, now: Date): string | null {
  const get = (field: string) => changes.find((c) => c.field === field)?.new ?? null;
  const type = get('type');
  if (typeof type !== 'string') return null;
  const startsAt = get('startsAt');
  const endsAt = get('endsAt');
  const terms: CouponTerms = {
    code: (() => {
      const value = get('code');
      return typeof value === 'string' ? value : '';
    })(),
    description: null,
    type: type === 'PERCENT' || type === 'FIXED' || type === 'FREE_DELIVERY' ? type : 'FIXED',
    value: Number(get('value') ?? 0),
    maxDiscountCents:
      typeof get('maxDiscountCents') === 'number' ? Number(get('maxDiscountCents')) : null,
    cuisines: (() => {
      const value = get('cuisines');
      return Array.isArray(value) ? value.filter(isCuisine) : [];
    })(),
    minSubtotalCents: Number(get('minSubtotalCents') ?? 0),
    firstOrderOnly: get('firstOrderOnly') === true,
    usageLimit: typeof get('usageLimit') === 'number' ? Number(get('usageLimit')) : null,
    perUserLimit: typeof get('perUserLimit') === 'number' ? Number(get('perUserLimit')) : null,
    startsAt: typeof startsAt === 'string' ? new Date(startsAt) : now,
    endsAt: typeof endsAt === 'string' ? new Date(endsAt) : null,
  };
  return termsSummary(terms, now, zone);
}

// ------------------------------------------------------------------ the campaign builder's picker (§10.6)

export async function getPickableCoupons(
  actor: UserActor,
  appNow = new Date(),
): Promise<PickableCoupon[]> {
  requireCouponRead(actor, 'pick');
  const zone = await zoneAt(appNow);
  const { now, rows } = await runAs(actor, async (ctx) => {
    const at = await repo.databaseNow(ctx);
    return { now: at, rows: await repo.pickable(ctx, at) };
  });
  return rows.flatMap((row) => {
    const status = couponStatusOf(row, now);
    if (status !== 'on' && status !== 'scheduled') return [];
    const words = pickerWords(
      {
        code: row.code,
        description: row.description,
        status,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
      },
      now,
      zone,
    );
    return [
      {
        id: row.id,
        code: row.code,
        optionWords: words.option,
        whatWords: givesWords(row),
        whoWords: whoWords(row),
        datesWords: words.dates,
        status,
        statusWords: COUPON_STATUS_NAMES[status],
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt?.toISOString() ?? null,
      },
    ];
  });
}

// ------------------------------------------------------------------ previews (§10.7)

/** The terms a preview reads, or null when the unsaved form can't be read yet. */
function previewTerms(
  raw: unknown,
  stored: CouponTerms | null,
  now: Date,
  zone: string,
): CouponTerms | null {
  const parsed = couponTermsInput.safeParse(raw);
  if (!parsed.success) return null;
  return termsFromInput(
    parsed.data,
    stored ? { startsAt: stored.startsAt, endsAt: stored.endsAt } : null,
    now,
    zone,
  ).terms;
}

/** A112.2: F3's real sentences for the rules these terms can trigger, for an example cart. */
export async function previewCustomerWords(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<CustomerWordsPreview> {
  requireCouponRead(actor);
  const parsed = previewCustomerWordsInput.parse(input);
  const zone = await zoneAt(appNow);
  const { stored, now } = await runAs(actor, async (ctx) => {
    const at = await repo.databaseNow(ctx);
    if (!parsed.couponId) return { stored: null, now: at };
    const row = await repo.findCoupon(ctx, parsed.couponId);
    if (!row || !isPublic(row)) throw notFound('That coupon');
    return { stored: termsOf(row), now: at };
  });
  const terms = previewTerms(parsed.terms, stored, now, zone);
  const empty: CustomerWordsPreview = {
    serverNow: now.toISOString(),
    offerWords: null,
    cartLineWords: null,
    freeDeliveryWords: null,
    exampleWords: null,
    refusals: [],
    warnings: [],
  };
  if (!terms) return empty;
  const code = terms.code;
  const refusals: string[] = [];
  const example = Math.max(0, Math.round(terms.minSubtotalCents / 2));
  if (terms.minSubtotalCents > 0) {
    refusals.push(
      promoMessage(
        code,
        {
          code: 'minimumNotReached',
          rule: 'R9',
          minSubtotalCents: terms.minSubtotalCents,
          eligibleCents: example,
          shortfallCents: terms.minSubtotalCents - example,
          cuisines: terms.cuisines,
        },
        { timeZone: zone },
      ),
    );
  }
  if (terms.firstOrderOnly) {
    refusals.push(`Sign in to use ${code}. It's for a first order, so we need to know it's you.`);
    refusals.push(
      `${code} is for a first order, and you've ordered with us before. Try another code.`,
    );
  } else if (terms.perUserLimit !== null) {
    refusals.push(
      promoMessage(
        code,
        { code: 'signInRequired', rule: 'R5', perCustomer: terms.perUserLimit },
        { timeZone: zone },
      ),
    );
  }
  if (terms.startsAt > now) {
    refusals.push(
      promoMessage(
        code,
        { code: 'notStarted', rule: 'R2', startsAt: terms.startsAt.toISOString() },
        { timeZone: zone },
      ),
    );
  }
  if (terms.cuisines.length > 0) {
    refusals.push(
      promoMessage(
        code,
        { code: 'notForTheseDishes', rule: 'R8', cuisines: terms.cuisines },
        { timeZone: zone },
      ),
    );
  }
  refusals.push(`${code} isn't available any more, so it can't be used.`);
  const lineCents =
    terms.type === 'FIXED'
      ? terms.value
      : terms.type === 'PERCENT'
        ? Math.min(
            Math.round((Math.max(terms.minSubtotalCents, 3000) * terms.value) / 100),
            terms.maxDiscountCents ?? Number.POSITIVE_INFINITY,
          )
        : 0;
  return {
    serverNow: now.toISOString(),
    offerWords: {
      code,
      description: terms.description,
      endsWords: customerEndsWords(terms.endsAt, now),
    },
    cartLineWords:
      terms.type === 'FREE_DELIVERY' ? null : `Promo · ${code} −${formatPrice(lineCents)}`,
    freeDeliveryWords:
      terms.type === 'FREE_DELIVERY'
        ? 'Free delivery is on us. Your courier is still paid in full.'
        : null,
    exampleWords: exampleCartWords(terms),
    refusals,
    warnings: guessable(terms) ? [GUESSING_WARNING] : [],
  };
}

/** A112.6: what a terms change does, before it is saved. */
export async function previewCouponChange(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<CouponChangePreview> {
  requireCouponRead(actor);
  const parsed = previewCouponChangeInput.parse(input);
  const zone = await zoneAt(appNow);
  const fresh = await stepUpFreshUntilFor(actor, appNow);
  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const row = parsed.couponId ? await repo.findCoupon(ctx, parsed.couponId) : null;
    if (parsed.couponId && (!row || !isPublic(row))) throw notFound('That coupon');
    const stored = row ? termsOf(row) : null;
    const next = previewTerms(parsed.terms, stored, now, zone);
    if (!next)
      return {
        changes: [],
        givesMoreAway: false,
        stepUpRequired: false,
        effects: [],
        campaignsNaming: [],
      };
    const more = givesMoreAway(stored, next);
    const before: Record<string, unknown> = stored ? flat(stored) : {};
    const after = flat(next);
    const changes = Object.keys(after)
      .filter(
        (field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null),
      )
      .map((field) => ({ field, old: before[field] ?? null, new: after[field] ?? null }));
    const lines = changeLines(changes, next.type, now, zone);
    const effects: string[] = [];
    if (stored && changes.some((c) => c.field !== 'description')) {
      effects.push(cartsGetWords(givesWords(next, 'full')));
      const orders = row ? await repo.ordersInProgress(ctx, row.id) : [];
      effects.push(
        inProgressWords(
          next.code,
          orders.map((o) => ({
            number: o.number,
            cents: o.discountCents + o.deliveryDiscountCents,
          })),
        ),
      );
    }
    const campaigns = row ? await repo.campaignsShowing(ctx, [row.id], now) : [];
    const naming = campaigns
      .filter((c) => c.subtitle && stored && c.subtitle.toUpperCase().includes(stored.code))
      .map((c) => ({
        id: c.id,
        title: c.title,
        words: campaignNamingWords(c.title, c.subtitle ?? ''),
      }));
    return {
      changes: lines,
      givesMoreAway: more.more,
      stepUpRequired: more.more && !fresh,
      effects: [...effects, ...naming.map((n) => n.words)],
      campaignsNaming: naming,
    };
  });
}

const flat = (terms: CouponTerms): Record<string, unknown> => ({
  code: terms.code,
  type: terms.type,
  value: terms.value,
  maxDiscountCents: terms.maxDiscountCents,
  cuisines: [...terms.cuisines].toSorted(),
  minSubtotalCents: terms.minSubtotalCents,
  firstOrderOnly: terms.firstOrderOnly,
  usageLimit: terms.usageLimit,
  perUserLimit: terms.perUserLimit,
  startsAt: terms.startsAt.toISOString(),
  endsAt: terms.endsAt?.toISOString() ?? null,
  description: terms.description,
});

/** A114.1: what switching a code off does. */
export async function previewSwitchOff(
  actor: UserActor,
  input: unknown,
): Promise<{ lines: string[] }> {
  requireCouponRead(actor);
  const parsed = previewSwitchOffInput.parse(input);
  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const row = await repo.findCoupon(ctx, parsed.couponId);
    if (!row || !isPublic(row)) throw notFound('That coupon');
    const campaigns = await repo.campaignsShowing(ctx, [row.id], now);
    const held = await repo.findUses(ctx, {
      couponId: row.id,
      status: 'on-hold',
      from: null,
      to: null,
      first: false,
      q: '',
      offset: 0,
      limit: 10,
    });
    return {
      lines: switchOffLines({
        code: row.code,
        campaigns: campaigns.map((c) => ({
          title: c.title,
          placementShort: PLACEMENT_WORDS[c.placement].short,
          statusWord: c.pausedAt ? 'paused' : c.startsAt && c.startsAt > now ? 'scheduled' : 'live',
        })),
        heldOrders: held.rows.map((r) => r.order_number),
        usedCount: row.usedCount,
      }),
    };
  });
}

export { isPublic };
