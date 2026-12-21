import 'server-only';
import { parsePictureLink, parseSiteLink } from '@/lib/site-links';
import { clockChangesBetween, hoursBetween, toStoreWall } from '@/lib/store-time';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import { AppError, notFound } from '@/server/errors';
import { pictureHosts } from '@/server/modules/menu/catalog';
import { openingHoursSchema, type OpeningHours } from '@/server/modules/menu/schema';
import { getStoreStatus } from '@/server/modules/menu/service';
import { dayWords, maskName, toMinute, windowWords } from '@/server/modules/promotions/words';
import { publicUrl } from '@/server/storage/s3';
import * as repo from './repo';
import {
  type Candidate,
  campaignActions,
  type CampaignViewer,
  effectiveEnd,
  outrankedSpans,
  placementAt,
  saveBarOf,
  spanHiddenReason,
  statusOf,
  undoOpen,
} from './rules';
import {
  CAMPAIGN_PLACEMENTS,
  CAMPAIGN_TABS,
  type CampaignHistoryPage,
  type CampaignRow,
  type CampaignsPage,
  type CampaignView,
  type CampaignVersionView,
  type ChangedField,
  type HistoryEntry,
  HISTORY_KINDS,
  type HistoryKind,
  PLACEMENT_FILTER,
  type PlacementCard,
  type PlacementsNow,
  type ShowingLine,
  type Timeline,
  type TimelineLane,
  campaignHistoryInput,
  campaignsQueryInput,
  campaignVersionInput,
  timelineInput,
} from './schema';
import {
  atWords,
  captionWords,
  clockChangeLineWords,
  comesSecondShortWords,
  comesSecondWords,
  countWords,
  editorWords,
  FIELD_LABELS,
  hiddenCardWords,
  hiddenLine,
  historyWords,
  lastChangeWords,
  leftOutCodeWords,
  leftOutDishWords,
  nextWords,
  NOTHING_WORDS,
  outrankedLine,
  PART_HIDDEN_WORDS,
  PLACEMENT_WORDS,
  READ_ONLY_WORDS,
  RESTORE_NOTE,
  SHOWN_LINE,
  shownMetaWords,
  slideCountWords,
  startLockedWords,
  STATUS_NAMES,
  TIMELINE_PAUSED_WORDS,
  headerStatusWords,
  statusWords,
  summaryWords,
  versionLineWords,
} from './text';

/*
 * Campaign reads (contract §6): every DTO carries the server's clock; staff names are masked for
 * the demo admin except its own; what shows comes from the same rules as the storefront.
 */

// ------------------------------------------------------------------ who reads, and when

export function viewerOf(actor: UserActor): CampaignViewer {
  return {
    userId: actor.userId,
    isDemo: actor.isDemo,
    canUpdate: can(actor.role, { campaign: ['update'] }),
    canCreate: can(actor.role, { campaign: ['create'] }),
    canDelete: can(actor.role, { campaign: ['delete'] }),
  };
}

export function requireRead(actor: UserActor) {
  if (!can(actor.role, { campaign: ['read'] })) {
    throw new AppError('FORBIDDEN', 'You do not have access to this.', 403);
  }
}

export interface StoreClock {
  zone: string;
  openingHours: OpeningHours;
}

export async function storeClock(now: Date): Promise<StoreClock> {
  const status = await getStoreStatus(now);
  const hours: OpeningHours = {};
  for (const day of status.weeklyHours) hours[day.weekday] = day.hours;
  return { zone: status.timeZone, openingHours: openingHoursSchema.parse(hours) };
}

/** A staff name as this viewer may read it (the history keeps names as they were). */
export const nameFor = (
  viewer: { isDemo: boolean; userId: string },
  actorId: string | null,
  name: string | null,
) => (name === null ? null : viewer.isDemo && actorId !== viewer.userId ? maskName(name) : name);

// ------------------------------------------------------------------ candidates and showing lines

export function candidateOf(row: repo.CandidateRow, now: Date): Candidate | null {
  if (!row.startsAt || !row.endsAt) return null;
  const coupon = row.coupon;
  return {
    id: row.id,
    title: row.title,
    placement: row.placement,
    status: statusOf(row, now),
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    priority: row.priority,
    coupon: coupon
      ? {
          code: coupon.code,
          isActive: coupon.isActive && !coupon.isStoreCredit && coupon.ownerUserId === null,
          startsAt: coupon.startsAt,
          endsAt: coupon.endsAt,
          usageLimit: coupon.usageLimit,
          usedCount: coupon.usedCount,
        }
      : null,
    orderableDishes: row.menuItems.filter((dish) => dish.isAvailable).length,
  };
}

const codeFactsOf = (row: repo.CandidateRow | undefined) =>
  row?.coupon
    ? {
        code: row.coupon.code,
        startsAt: row.coupon.startsAt,
        endsAt: row.coupon.endsAt,
        usageLimit: row.coupon.usageLimit,
        usedCount: row.coupon.usedCount,
      }
    : null;

/** The showing line of a live campaign at `now` (A103.4); null for any other status. */
export function showingLineOf(
  id: string,
  rows: readonly repo.CandidateRow[],
  now: Date,
  zone: string,
): ShowingLine | null {
  const row = rows.find((r) => r.id === id);
  if (!row) return null;
  const candidates = rows.flatMap((r) => candidateOf(r, now) ?? []);
  const self = candidates.find((c) => c.id === id);
  if (!self || self.status !== 'live') return null;
  const result = placementAt(
    self.placement,
    candidates.filter((c) => c.status === 'live'),
    now,
  );
  if (result.shown.some((c) => c.id === id)) return SHOWN_LINE;
  const hidden = result.hidden.find((h) => h.id === id);
  if (hidden) return hiddenLine(hidden.reason, codeFactsOf(row), now, zone);
  const out = result.outranked.find((o) => o.id === id);
  if (out) {
    const by = out.byId ? (candidates.find((c) => c.id === out.byId)?.title ?? null) : null;
    return outrankedLine(out.reason, by, out.untilAt, now, zone);
  }
  return null;
}

export function partHiddenOf(
  row: { ctaHref: string | null; imageUrl: string | null; imageUploadId: string | null },
  uploadReady: boolean | null,
): CampaignRow['partHidden'] {
  const parts: CampaignRow['partHidden'] = [];
  if (row.ctaHref && !parseSiteLink(row.ctaHref).ok) {
    parts.push({ kind: 'button', words: PART_HIDDEN_WORDS.button });
  }
  if (row.imageUrl && !parsePictureLink(row.imageUrl, pictureHosts()).ok) {
    parts.push({ kind: 'picture', words: PART_HIDDEN_WORDS.picture });
  }
  if (row.imageUploadId && uploadReady === false) {
    parts.push({ kind: 'picture', words: PART_HIDDEN_WORDS.pictureUpload });
  }
  return parts;
}

// ------------------------------------------------------------------ rows

interface RowFacts {
  rows: repo.CandidateRow[];
  names: Map<string, string>;
  latest: Map<string, repo.VersionRow>;
  undos: repo.EventRow[];
}

function rowOf(
  record: repo.CampaignRecord & { coupon?: { code: string; endsAt: Date | null } | null },
  code: { code: string; endsAt: Date | null } | null,
  facts: RowFacts,
  viewer: CampaignViewer,
  now: Date,
  zone: string,
): CampaignRow {
  const status = statusOf(record, now);
  const effective =
    record.endsAt && code?.endsAt && code.endsAt < record.endsAt ? code.endsAt : record.endsAt;
  // Masked for the demo admin like every other staff name (staff acceptance S5).
  const name = (id: string | null) =>
    id ? nameFor(viewer, id, facts.names.get(id) ?? null) : null;
  const pausedBy = record.pausedAt ? (name(record.pausedBy) ?? 'staff') : null;
  const endedEarly = record.endedEarlyAt
    ? { by: name(record.endedBy) ?? 'staff', at: record.endedEarlyAt.toISOString() }
    : null;
  const words = statusWords(
    {
      status,
      startsAt: record.startsAt,
      endsAt: record.endsAt,
      effectiveEndsAt: effective,
      pausedBy,
      pausedAt: record.pausedAt,
      endedEarly: endedEarly ? { by: endedEarly.by, at: record.endedEarlyAt ?? now } : null,
    },
    now,
    zone,
  );
  const latest = facts.latest.get(record.id);
  const editor = latest
    ? latest.actorKind === 'seed'
      ? 'the seed'
      : (nameFor(viewer, latest.actorId, latest.actorName) ?? 'staff')
    : editorWords(null);
  const undoEvent = facts.undos.find(
    (e) =>
      e.campaignId === record.id &&
      undoOpen(
        {
          actorId: e.actorId,
          undoUntil: e.undoUntil,
          scheduleVersion: e.scheduleVersion,
          undone: false,
        },
        viewer.userId,
        record.scheduleVersion,
        now,
      ),
  );
  return {
    id: record.id,
    title: record.title,
    placement: record.placement,
    placementWords: PLACEMENT_WORDS[record.placement].name,
    status,
    statusWords: words.words,
    statusSpoken: words.spoken,
    showing: status === 'live' ? showingLineOf(record.id, facts.rows, now, zone) : null,
    partHidden: partHiddenOf(record, null),
    code: code?.code ?? null,
    dishCount: record.menuItems.length,
    startsAt: record.startsAt?.toISOString() ?? null,
    endsAt: record.endsAt?.toISOString() ?? null,
    effectiveEndsAt: effective?.toISOString() ?? null,
    pausedBy,
    pausedAt: record.pausedAt?.toISOString() ?? null,
    endedEarly,
    editedBy: editor,
    editedAt: (latest?.at ?? record.updatedAt).toISOString(),
    version: record.version,
    scheduleVersion: record.scheduleVersion,
    actions: campaignActions(status, viewer),
    undo:
      undoEvent && undoEvent.undoUntil
        ? {
            eventId: undoEvent.id,
            until: undoEvent.undoUntil.toISOString(),
            step: undoEvent.kind === 'paused' ? 'pause' : 'end',
          }
        : null,
  };
}

async function rowFacts(
  ctx: DbContext,
  records: readonly repo.CampaignRecord[],
  viewer: CampaignViewer,
  now: Date,
): Promise<RowFacts & { codes: Map<string, { code: string; endsAt: Date | null }> }> {
  const rows = await repo.findCandidates(ctx, { from: now, to: new Date(now.getTime() + 1) });
  const ids = records.map((r) => r.id);
  const latest = new Map((await repo.latestVersions(ctx, ids)).map((v) => [v.campaignId, v]));
  const names = await repo.staffNames(
    ctx,
    records.flatMap((r) => [r.pausedBy, r.endedBy]),
  );
  const coupons = await repo.findCoupons(ctx, [
    ...new Set(records.flatMap((r) => (r.couponId ? [r.couponId] : []))),
  ]);
  const codes = new Map(coupons.map((c) => [c.id, { code: c.code, endsAt: c.endsAt }]));
  const undos = await repo.openUndos(ctx, ids, viewer.userId, now);
  return { rows, latest, names, undos, codes };
}

export async function getCampaignRows(
  actor: UserActor,
  ids: readonly string[],
  appNow = new Date(),
): Promise<CampaignRow[]> {
  requireRead(actor);
  const viewer = viewerOf(actor);
  const { zone } = await storeClock(appNow);
  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const records = await repo.findCampaigns(ctx, ids);
    const facts = await rowFacts(ctx, records, viewer, now);
    const byId = new Map(records.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const record = byId.get(id);
      if (!record) return [];
      return [
        rowOf(
          record,
          record.couponId ? (facts.codes.get(record.couponId) ?? null) : null,
          facts,
          viewer,
          now,
          zone,
        ),
      ];
    });
  });
}

const DEFAULT_SORT: Record<
  (typeof CAMPAIGN_TABS)[number],
  { sort: 'start' | 'end' | 'edited'; dir: 'asc' | 'desc' }
> = {
  live: { sort: 'end', dir: 'asc' },
  scheduled: { sort: 'start', dir: 'asc' },
  paused: { sort: 'edited', dir: 'desc' },
  drafts: { sort: 'edited', dir: 'desc' },
  ended: { sort: 'end', dir: 'desc' },
};

/** "kbbq 5" reads as the code KBBQ5. */
const codeOf = (q: string) =>
  q
    .normalize('NFKC')
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, '')
    .toUpperCase();

export async function getCampaignsPage(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<CampaignsPage> {
  requireRead(actor);
  const query = campaignsQueryInput.parse(input);
  const viewer = viewerOf(actor);
  const { zone } = await storeClock(appNow);
  const sort = query.sort ?? DEFAULT_SORT[query.tab].sort;
  const dir = query.dir ?? (query.sort ? 'asc' : DEFAULT_SORT[query.tab].dir);
  const pageSize = 50;
  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const code = codeOf(query.q);
    const page = await repo.findListPage(ctx, {
      tab: query.tab,
      q: query.q.length >= 2 ? query.q : '',
      codePrefix: query.q.length >= 2 && /^[A-Z0-9][A-Z0-9-]*$/.test(code) ? code : '',
      placement: query.placement === 'all' ? null : PLACEMENT_FILTER[query.placement],
      sort,
      dir,
      offset: (query.page - 1) * pageSize,
      limit: pageSize,
    });
    const statusCounts = await repo.countByStatus(ctx);
    const records = await repo.findCampaigns(ctx, page.ids);
    const facts = await rowFacts(ctx, records, viewer, now);
    const byId = new Map(records.map((r) => [r.id, r]));
    const rows = page.ids.flatMap((id) => {
      const record = byId.get(id);
      return record
        ? [
            rowOf(
              record,
              record.couponId ? (facts.codes.get(record.couponId) ?? null) : null,
              facts,
              viewer,
              now,
              zone,
            ),
          ]
        : [];
    });
    const counts = {
      live: statusCounts.get('live') ?? 0,
      scheduled: statusCounts.get('scheduled') ?? 0,
      paused: statusCounts.get('paused') ?? 0,
      drafts: statusCounts.get('draft') ?? 0,
      ended: statusCounts.get('ended') ?? 0,
    };
    return {
      serverNow: now.toISOString(),
      query,
      rows,
      total: page.total,
      page: query.page,
      pageCount: Math.max(1, Math.ceil(page.total / pageSize)),
      pageSize,
      counts,
      captionWords: captionWords(query.tab, sort, dir, page.total),
      countWords: countWords(page.total),
    };
  });
}

// ------------------------------------------------------------------ on the site now (§6.2)

export async function getPlacementsNow(
  actor: UserActor,
  appNow = new Date(),
): Promise<PlacementsNow> {
  requireRead(actor);
  const { zone } = await storeClock(appNow);
  const { now, rows } = await runAs(actor, async (ctx) => {
    const at = await repo.databaseNow(ctx);
    return {
      now: at,
      rows: await repo.findCandidates(ctx, {
        from: at,
        to: new Date(at.getTime() + 400 * 86_400_000),
      }),
    };
  });
  const candidates = rows.flatMap((r) => candidateOf(r, now) ?? []);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const cards: PlacementCard[] = CAMPAIGN_PLACEMENTS.map((placement) => {
    const live = candidates.filter((c) => c.placement === placement && c.status === 'live');
    const result = placementAt(placement, live, now);
    const shown = result.shown.map((c) => {
      const row = byId.get(c.id);
      return {
        id: c.id,
        title: c.title,
        metaWords: shownMetaWords(
          {
            code: c.coupon?.code ?? null,
            effectiveEndsAt: effectiveEnd(c),
            dishes: row?.menuItems.map((d) => ({ title: d.title, available: d.isAvailable })) ?? [],
          },
          placement,
          now,
          zone,
        ),
      };
    });
    const lines: PlacementCard['lines'] = [];
    for (const out of result.outranked) {
      const c = live.find((x) => x.id === out.id);
      if (c)
        lines.push({
          kind: 'outranked',
          campaignId: c.id,
          words: comesSecondWords(c.title, out.untilAt, now, zone),
          title: null,
        });
    }
    for (const hidden of result.hidden) {
      const c = live.find((x) => x.id === hidden.id);
      if (c) {
        const sentence = hiddenLine(hidden.reason, codeFactsOf(byId.get(c.id)), now, zone).words;
        lines.push({
          kind: 'hidden',
          campaignId: c.id,
          words: hiddenCardWords(c.title, sentence),
          title: c.title,
        });
      }
    }
    const next = candidates
      .filter((c) => c.placement === placement && c.status === 'scheduled')
      .toSorted((a, b) => +a.startsAt - +b.startsAt)[0];
    if (next) {
      const at = next.startsAt;
      const running = candidates.filter(
        (c) => c.placement === placement && (c.status === 'live' || c.status === 'scheduled'),
      );
      const then = placementAt(placement, running, at);
      const position = Math.max(
        1,
        then.shown.findIndex((c) => c.id === next.id) + 1 || then.shown.length + 1,
      );
      lines.push({
        kind: 'next',
        campaignId: next.id,
        words: nextWords(next.title, next.startsAt, next.endsAt, position, placement, now, zone),
        title: null,
      });
    }
    return {
      placement,
      nameWords: PLACEMENT_WORDS[placement].name,
      limitWords: PLACEMENT_WORDS[placement].limit,
      shown,
      countWords: placement === 'HOME_CAROUSEL' ? slideCountWords(shown.length) : null,
      lines,
      nothingWords: shown.length === 0 ? NOTHING_WORDS : null,
    };
  });
  return { serverNow: now.toISOString(), atWords: atWords(now, zone), cards };
}

// ------------------------------------------------------------------ timeline (§6.3)

const DAY_MS = 86_400_000;

/** A store date `days` later ("2026-12-04" + 56 is "2027-01-29"). */
const addStoreDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export async function getTimeline(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<Timeline> {
  requireRead(actor);
  const parsed = timelineInput.parse(input);
  const { zone } = await storeClock(appNow);
  const today = toStoreWall(appNow, zone).date;
  const fromDate = parsed.from && parsed.from > today ? parsed.from : today;
  const from = new Date(`${fromDate}T00:00:00Z`);
  const fromAt = new Date(from.getTime() - 14 * 3_600_000);
  // Eight whole weeks on the scale (design 1.9: "Fri, Dec 4 to Fri, Jan 29"), read with a margin.
  const toDate = addStoreDays(fromDate, 56);
  const toAt = new Date(Date.parse(`${toDate}T00:00:00Z`) + 14 * 3_600_000);
  const placements =
    parsed.placement && parsed.placement !== 'all'
      ? [PLACEMENT_FILTER[parsed.placement]]
      : [...CAMPAIGN_PLACEMENTS];
  const { now, rows } = await runAs(actor, async (ctx) => ({
    now: await repo.databaseNow(ctx),
    rows: await repo.findCandidates(ctx, { placements, from: fromAt, to: toAt }),
  }));
  const candidates = rows
    .flatMap((r) => candidateOf(r, now) ?? [])
    .filter((c) => c.status !== 'ended');
  const lanes: TimelineLane[] = placements.map((placement) => {
    const inLane = candidates.filter((c) => c.placement === placement);
    const bars = inLane.map((c) => {
      const others = inLane.filter((o) => o.id !== c.id && o.status !== 'paused');
      const out =
        c.status === 'paused' ? [] : outrankedSpans(c, others, { from: fromAt, to: toAt });
      // Read at the span's start: a scheduled flash whose code starts with it "shows first".
      const reason = spanHiddenReason(c, now);
      const spans: Timeline['lanes'][number]['bars'][number]['spans'] = [];
      let cursor = Math.max(c.startsAt.getTime(), fromAt.getTime());
      const end = Math.min(effectiveEnd(c).getTime(), toAt.getTime());
      for (const span of out) {
        if (span.from.getTime() > cursor) {
          spans.push({
            from: new Date(cursor).toISOString(),
            to: span.from.toISOString(),
            kind: reason ? 'hidden' : 'shows',
          });
        }
        spans.push({ from: span.from.toISOString(), to: span.to.toISOString(), kind: 'outranked' });
        cursor = span.to.getTime();
      }
      if (cursor < end)
        spans.push({
          from: new Date(cursor).toISOString(),
          to: new Date(end).toISOString(),
          kind: reason ? 'hidden' : 'shows',
        });
      const window = windowWords(c.startsAt, c.endsAt, zone, now);
      // A paused campaign shows nowhere: it never "shows first" (design 1.9).
      const paused = c.status === 'paused';
      const first = !paused && out.length === 0 && !reason;
      const line = paused
        ? TIMELINE_PAUSED_WORDS
        : reason
          ? `Hidden: ${hiddenLine(reason, codeFactsOf(rows.find((r) => r.id === c.id)), now, zone).words}`
          : first
            ? 'shows first'
            : comesSecondShortWords(out[0]?.to ?? c.endsAt, now, zone);
      const changes = clockChangesBetween(c.startsAt, c.endsAt, zone);
      const change = changes[0];
      return {
        id: c.id,
        title: c.title,
        status: c.status,
        startsAt: c.startsAt.toISOString(),
        endsAt: c.endsAt.toISOString(),
        spans,
        labelWords: `${c.title} · ${STATUS_NAMES[c.status]}`,
        tooltipWords: `${c.title} · ${window} · ${STATUS_NAMES[c.status]}${first ? ', shows first' : ''}`,
        listWords: `${PLACEMENT_WORDS[placement].name}: ${c.title}, ${window}, ${line}`,
        listLineWords: line,
        clockChangeWords: change
          ? clockChangeLineWords(
              change.direction,
              change.date,
              hoursBetween(toMinute(c.startsAt), toMinute(c.endsAt)),
            )
          : null,
      };
    });
    return {
      placement,
      nameWords: PLACEMENT_WORDS[placement].name,
      limitWords: PLACEMENT_WORDS[placement].limit,
      bars,
      emptyWords: bars.length === 0 ? 'Nothing scheduled here in these 8 weeks.' : null,
    };
  });
  const changes = clockChangesBetween(fromAt, toAt, zone).map((change) => ({
    at: change.at.toISOString(),
    direction: change.direction,
    words: change.direction === 'forward' ? 'Clocks go forward' : 'Clocks go back',
  }));
  return {
    serverNow: now.toISOString(),
    from: fromDate,
    to: toDate,
    rangeWords: `${dayWords(from, 'UTC', new Date(0))} to ${dayWords(new Date(`${toDate}T00:00:00Z`), 'UTC', new Date(0))}`,
    earlierAllowed: fromDate > today,
    lanes,
    clockChanges: changes,
  };
}

// ------------------------------------------------------------------ one campaign (§6.4)

async function pictureView(
  ctx: DbContext,
  record: repo.CampaignRecord,
): Promise<{ picture: CampaignView['content']['picture']; uploadReady: boolean | null }> {
  if (record.imageUploadId) {
    const upload = await repo.findUpload(ctx, record.imageUploadId);
    const ready = Boolean(
      upload &&
      upload.status === 'READY' &&
      upload.purpose === 'BANNER' &&
      upload.bucket === 'PUBLIC',
    );
    return {
      picture: {
        kind: 'upload',
        uploadId: record.imageUploadId,
        src: ready && upload ? publicUrl(upload.key) : null,
        alt: record.imageAlt,
        decorative: record.imageDecorative,
      },
      uploadReady: ready,
    };
  }
  if (record.imageUrl) {
    const parsed = parsePictureLink(record.imageUrl, pictureHosts());
    return {
      picture: {
        kind: 'url',
        url: record.imageUrl,
        src: parsed.ok ? parsed.link.href : null,
        alt: record.imageAlt,
        decorative: record.imageDecorative,
      },
      uploadReady: null,
    };
  }
  return { picture: null, uploadReady: null };
}

const wall = (at: Date | null, zone: string) => {
  if (!at) return null;
  const w = toStoreWall(at, zone);
  return { date: w.date, time: w.time, fold: w.fold, abbr: w.abbr };
};

export async function getCampaignView(
  actor: UserActor,
  campaignId: string,
  appNow = new Date(),
): Promise<CampaignView> {
  requireRead(actor);
  const viewer = viewerOf(actor);
  const clock = await storeClock(appNow);
  const zone = clock.zone;
  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const record = await repo.findCampaign(ctx, campaignId);
    if (!record) throw notFound('That campaign');
    const facts = await rowFacts(ctx, [record], viewer, now);
    const code = record.couponId ? (facts.codes.get(record.couponId) ?? null) : null;
    const row = rowOf(record, code, facts, viewer, now, zone);
    const { picture, uploadReady } = await pictureView(ctx, record);
    const latest = facts.latest.get(record.id);
    const status = row.status;
    const startLocked = Boolean(
      record.publishedAt && (record.firstLiveAt || (record.startsAt && record.startsAt <= now)),
    );
    const button =
      record.ctaLabel && record.ctaHref
        ? (() => {
            const parsed = parseSiteLink(record.ctaHref);
            return {
              label: record.ctaLabel,
              href: record.ctaHref,
              link: parsed.ok ? parsed.link : null,
              problemWords: parsed.ok ? null : PART_HIDDEN_WORDS.button,
            };
          })()
        : null;
    const lastEditor = latest
      ? {
          actorName: nameFor(viewer, latest.actorId, latest.actorName),
          actorKind: latest.actorKind,
          kind: latest.kind,
          at: latest.at,
        }
      : { actorName: null, actorKind: 'seed', kind: 'seeded', at: record.createdAt };
    const fields = (latest?.changedFields ?? []).filter(
      (f): f is ChangedField => f in FIELD_LABELS,
    );
    const readOnly = viewer.isDemo || !viewer.canUpdate;
    const header = headerStatusWords(
      {
        status,
        words: row.statusWords,
        spoken: row.statusSpoken,
        endsAt: row.effectiveEndsAt ? new Date(row.effectiveEndsAt) : null,
      },
      now,
      zone,
    );
    return {
      serverNow: now.toISOString(),
      id: record.id,
      placement: record.placement,
      placementWords: PLACEMENT_WORDS[record.placement].name,
      status,
      statusWords: header.words,
      statusSpoken: header.spoken,
      showing: row.showing,
      partHidden: partHiddenOf(record, uploadReady),
      content: {
        title: record.title,
        subtitle: record.subtitle,
        couponId: record.couponId,
        dishIds: record.menuItems.map((d) => d.id),
        picture,
        button,
      },
      schedule: {
        start: wall(record.startsAt, zone),
        end: wall(record.endsAt, zone),
        startsAt: record.startsAt?.toISOString() ?? null,
        endsAt: record.endsAt?.toISOString() ?? null,
        effectiveEndsAt: row.effectiveEndsAt,
        summaryWords: summaryWords(record.startsAt, record.endsAt, zone),
        startLocked,
        startLockedWords:
          startLocked && record.startsAt
            ? startLockedWords(record.firstLiveAt ?? record.startsAt, now, zone)
            : null,
      },
      priority: record.priority,
      version: record.version,
      scheduleVersion: record.scheduleVersion,
      publishedAt: record.publishedAt?.toISOString() ?? null,
      firstLiveAt: record.firstLiveAt?.toISOString() ?? null,
      versionLineWords: versionLineWords(record.version, lastEditor, now, zone),
      lastChangeWords: lastChangeWords({ ...lastEditor, fields }, now, zone),
      timeZone: zone,
      openingHours: clock.openingHours,
      save: saveBarOf(status, readOnly),
      actions: row.actions,
      readOnlyWords: viewer.isDemo
        ? READ_ONLY_WORDS.demo
        : status === 'ended'
          ? READ_ONLY_WORDS.ended
          : null,
      undo: row.undo,
    };
  });
}

// ------------------------------------------------------------------ history (§6.6)

const PAGE = 50;
const HISTORY_KIND_SET: readonly HistoryKind[] = HISTORY_KINDS;

export async function getCampaignHistory(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CampaignHistoryPage> {
  requireRead(actor);
  const parsed = campaignHistoryInput.parse(input);
  const viewer = viewerOf(actor);
  const { zone } = await storeClock(now);
  const before = parsed.cursor ? new Date(parsed.cursor) : null;
  if (before && Number.isNaN(before.getTime()))
    throw new AppError('INVALID_INPUT', 'That page of history is gone.', 422);
  return runAs(actor, async (ctx) => {
    const record = await repo.findCampaign(ctx, parsed.campaignId);
    if (!record) throw notFound('That campaign');
    const versions = await repo.versionsPage(ctx, parsed.campaignId, before, PAGE + 1);
    const events = await repo.eventsPage(ctx, parsed.campaignId, before, PAGE + 1);
    const duplicatedFrom = await repo.titlesOf(
      ctx,
      versions.flatMap((v) => (v.duplicatedFrom ? [v.duplicatedFrom] : [])),
    );
    const titles = new Map(duplicatedFrom.map((t) => [t.id, t.title]));
    type Item = { at: Date; id: string; entry: () => HistoryEntry };
    const versionItems: Item[] = versions.map((v) => ({
      at: v.at,
      id: v.id,
      entry: (): HistoryEntry => {
        const kind: HistoryKind =
          v.kind === 'saved' ||
          v.kind === 'created' ||
          v.kind === 'duplicated' ||
          v.kind === 'seeded'
            ? v.kind
            : 'saved';
        const current = v.version === record.version;
        const words = historyWords(
          {
            kind,
            version: v.version,
            actorName: nameFor(viewer, v.actorId, v.actorName),
            actorKind: v.actorKind,
            at: v.at,
            changedFields: v.changedFields.filter((f): f is ChangedField => f in FIELD_LABELS),
            restoredFrom: v.restoredFrom,
            duplicatedFromTitle: v.duplicatedFrom ? (titles.get(v.duplicatedFrom) ?? null) : null,
            data: {},
            current,
          },
          now,
          zone,
        );
        return entryOf(v.id, v.at, kind, words, v.version, current, now, zone);
      },
    }));
    const eventItems: Item[] = events.map((e) => ({
      at: e.at,
      id: e.id,
      entry: (): HistoryEntry => {
        const kind = HISTORY_KIND_SET.find((k) => k === e.kind) ?? 'saved';
        const data =
          typeof e.data === 'object' && e.data !== null && !Array.isArray(e.data)
            ? (e.data as Record<string, unknown>)
            : {};
        const words = historyWords(
          {
            kind,
            version: null,
            actorName: nameFor(viewer, e.actorId, e.actorName),
            actorKind: e.actorKind,
            at: e.at,
            changedFields: [],
            restoredFrom: null,
            duplicatedFromTitle: null,
            data,
            current: false,
          },
          now,
          zone,
        );
        return entryOf(e.id, e.at, kind, words, null, false, now, zone);
      },
    }));
    const items = mergeNewestFirst(versionItems, eventItems);
    const page = items.slice(0, PAGE);
    const more = items.length > PAGE;
    return {
      entries: page.map((item) => item.entry()),
      nextCursor: more && page.length > 0 ? (page.at(-1)?.at.toISOString() ?? null) : null,
    };
  });
}

/**
 * Two newest-first lists as one, by time, with each list keeping its own order: a version never
 * reads above a later one, even when the database clock stepped back between the two saves.
 */
function mergeNewestFirst<T extends { at: Date; id: string }>(a: readonly T[], b: readonly T[]) {
  const merged: T[] = [];
  let i = 0;
  let j = 0;
  for (;;) {
    const left = a[i];
    const right = b[j];
    if (left && (!right || (+left.at - +right.at || left.id.localeCompare(right.id)) >= 0)) {
      merged.push(left);
      i += 1;
    } else if (right) {
      merged.push(right);
      j += 1;
    } else {
      return merged;
    }
  }
}

function entryOf(
  id: string,
  at: Date,
  kind: HistoryKind,
  words: { sentence: string; details: string[] },
  version: number | null,
  current: boolean,
  now: Date,
  zone: string,
): HistoryEntry {
  return {
    id,
    at: at.toISOString(),
    dayWords: dayWords(at, zone, new Date(0)),
    timeWords: at
      .toLocaleString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit', hour12: true })
      .replace(' AM', ' am')
      .replace(' PM', ' pm'),
    kind,
    sentence: words.sentence,
    details: words.details,
    version,
    current,
  };
}

// ------------------------------------------------------------------ versions, compare and restore (§6.6)

const pictureWords = (p: {
  imageUploadId: string | null;
  imageUrl: string | null;
  imageAlt: string | null;
  imageDecorative: boolean;
}) =>
  p.imageUploadId || p.imageUrl
    ? `Picture${p.imageAlt ? `: ${p.imageAlt}` : p.imageDecorative ? ' (decorative)' : ''}`
    : 'No picture';

const buttonWords = (b: { ctaLabel: string | null; ctaHref: string | null }) =>
  b.ctaLabel && b.ctaHref ? `${b.ctaLabel} → ${b.ctaHref}` : 'No button';

const quote = (value: string | null) => (value ? `'${value}'` : 'None');

const linkOf = (href: string) => {
  const parsed = parseSiteLink(href);
  return parsed.ok ? parsed.link : null;
};

export async function getCampaignVersion(
  actor: UserActor,
  input: unknown,
): Promise<CampaignVersionView> {
  requireRead(actor);
  const parsed = campaignVersionInput.parse(input);
  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const record = await repo.findCampaign(ctx, parsed.campaignId);
    if (!record) throw notFound('That campaign');
    const version = await repo.findVersion(ctx, parsed.campaignId, parsed.version);
    if (!version) throw notFound('That version');
    const dishes = await repo.findDishes(ctx, [
      ...new Set([...version.dishIds, ...record.menuItems.map((d) => d.id)]),
    ]);
    const dishTitle = new Map(dishes.map((d) => [d.id, d.title]));
    const couponIds = [version.couponId, record.couponId].filter((id): id is string => Boolean(id));
    const coupons = await repo.findCoupons(ctx, couponIds);
    const couponById = new Map(coupons.map((c) => [c.id, c]));
    const codeWords = (id: string | null) =>
      id ? (couponById.get(id)?.code ?? 'a code that is gone') : 'No code';
    const dishWords = (ids: readonly string[]) =>
      ids.length
        ? ids.map((id) => dishTitle.get(id) ?? 'a dish that is gone').join(', ')
        : 'No dishes';
    const compare: CampaignVersionView['compare'] = [];
    const push = (field: ChangedField, then: string, current: string) => {
      // The contract names the field `then`; these objects are never awaited.
      // oxlint-disable-next-line unicorn/no-thenable
      if (then !== current) compare.push({ field, label: FIELD_LABELS[field], then, now: current });
    };
    push('title', quote(version.title), quote(record.title));
    push('subtitle', quote(version.subtitle), quote(record.subtitle));
    push('code', codeWords(version.couponId), codeWords(record.couponId));
    push('dishes', dishWords(version.dishIds), dishWords(record.menuItems.map((d) => d.id)));
    push('picture', pictureWords(version), pictureWords(record));
    push('button', buttonWords(version), buttonWords(record));

    // What can come back: dishes still on the menu, a code still usable on a campaign.
    const leftOut: string[] = [];
    // A dish featured now may stay while hidden; one the restore features anew must be on the menu.
    const featured = new Set(record.menuItems.map((d) => d.id));
    const keptDishes = version.dishIds.filter((id) => {
      const dish = dishes.find((d) => d.id === id);
      if (dish && (dish.onMenu || (dish.publishedAt !== null && featured.has(id)))) return true;
      leftOut.push(leftOutDishWords(dish?.title ?? 'A dish'));
      return false;
    });
    let couponId = version.couponId;
    const vc = couponId ? couponById.get(couponId) : undefined;
    if (
      couponId &&
      (!vc ||
        vc.isStoreCredit ||
        vc.ownerUserId !== null ||
        (actor.role === 'content_editor' &&
          couponId !== record.couponId &&
          !(
            vc.isActive &&
            (vc.endsAt === null || vc.endsAt > now) &&
            (vc.usageLimit === null || vc.usedCount < vc.usageLimit)
          )))
    ) {
      leftOut.push(leftOutCodeWords(vc?.code ?? 'Its code'));
      couponId = null;
    }
    const picture = version.imageUploadId
      ? {
          kind: 'upload' as const,
          uploadId: version.imageUploadId,
          alt: version.imageAlt,
          decorative: version.imageDecorative,
        }
      : version.imageUrl
        ? {
            kind: 'url' as const,
            url: version.imageUrl,
            alt: version.imageAlt,
            decorative: version.imageDecorative,
          }
        : null;
    const content: CampaignVersionView['restorable']['content'] = {
      title: version.title,
      subtitle: version.subtitle,
      couponId,
      dishIds: keptDishes,
      picture,
      button:
        version.ctaLabel && version.ctaHref
          ? { label: version.ctaLabel, href: version.ctaHref }
          : null,
    };
    return {
      version: version.version,
      content: {
        title: version.title,
        subtitle: version.subtitle,
        couponId: version.couponId,
        dishIds: version.dishIds,
        picture: picture
          ? picture.kind === 'upload'
            ? { ...picture, src: null }
            : {
                ...picture,
                src: parsePictureLink(picture.url, pictureHosts()).ok ? picture.url : null,
              }
          : null,
        button: content.button
          ? {
              ...content.button,
              link: linkOf(content.button.href),
              problemWords: null,
            }
          : null,
      },
      // Empty: no differences from now (the panel reads NO_DIFFERENCES).
      compare,
      restorable: { content, leftOut, noteWords: RESTORE_NOTE(version.version) },
    };
  });
}
