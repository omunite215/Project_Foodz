import { resolveStoreTime, type WallTime } from '@/lib/store-time';
import {
  CAMPAIGN_LIMITS,
  type CampaignActions,
  type CampaignPlacement,
  type CampaignStatus,
  type ChangedField,
  type HiddenReason,
  PLACEMENT_LIMITS,
  type PromotionProblemCode,
  type SaveMode,
  type ScheduleInput,
} from './schema';

/*
 * Pure campaign rules (F12 §1.2, §3.3, §4): the status from the record, what each placement
 * takes, the schedule fences, what shows where and when, the order between neighbours, what a
 * save changed, and the undo window. The database functions repeat the ones that guard writes.
 */

export { PLACEMENT_LIMITS };

// ------------------------------------------------------------------ status (Z1.1)

export interface StatusFacts {
  publishedAt: Date | null;
  startsAt: Date | null;
  endsAt: Date | null;
  pausedAt: Date | null;
  endedEarlyAt: Date | null;
}

export function statusOf(row: StatusFacts, now: Date): CampaignStatus {
  if (!row.publishedAt) return 'draft';
  if (row.endedEarlyAt || (row.endsAt && row.endsAt <= now)) return 'ended';
  if (row.pausedAt) return 'paused';
  if (row.startsAt && row.startsAt > now) return 'scheduled';
  return 'live';
}

// ------------------------------------------------------------------ placement fields (§4.4)

export interface ContentShape {
  subtitle: string | null;
  couponId: string | null;
  dishIds: readonly string[];
  picture: unknown;
  button: unknown;
}

export interface FieldProblem {
  field: string;
  code: PromotionProblemCode;
  why?: string;
}

/** A field the placement doesn't use is refused, never dropped (A107.1, Z2.5). */
export function placementProblems(
  placement: CampaignPlacement,
  content: ContentShape,
): FieldProblem[] {
  const problems: FieldProblem[] = [];
  const refuse = (field: string) => problems.push({ field, code: 'PLACEMENT_FIELD_NOT_ALLOWED' });
  if (placement === 'ANNOUNCEMENT_BAR') {
    if (content.dishIds.length > 0) refuse('dishes');
    if (content.picture) refuse('picture');
    if (content.button) refuse('button');
  } else if (placement === 'MENU_TOP') {
    if (content.couponId) refuse('code');
    if (content.picture) refuse('picture');
    if (content.button) refuse('button');
  }
  return problems;
}

/** What the placement uses, for the form and the duplicate's left-out notes. */
export const PLACEMENT_FIELDS: Record<
  CampaignPlacement,
  { code: boolean; dishes: number; picture: boolean; button: boolean; subtitle: number }
> = {
  ANNOUNCEMENT_BAR: {
    code: true,
    dishes: 0,
    picture: false,
    button: false,
    subtitle: CAMPAIGN_LIMITS.barSubtitle,
  },
  HOME_CAROUSEL: {
    code: true,
    dishes: CAMPAIGN_LIMITS.homeDishes,
    picture: true,
    button: true,
    subtitle: CAMPAIGN_LIMITS.subtitle,
  },
  MENU_TOP: {
    code: false,
    dishes: CAMPAIGN_LIMITS.menuDishes,
    picture: false,
    button: false,
    subtitle: CAMPAIGN_LIMITS.subtitle,
  },
};

// ------------------------------------------------------------------ the schedule (§3.3)

export const MIN_WINDOW_MS = 15 * 60_000;

/** The CHECK's outer fence: a year and a day. */
export function latestEnd(start: Date): Date {
  const end = new Date(start);
  end.setUTCFullYear(end.getUTCFullYear() + 1);
  return new Date(end.getTime() + 86_400_000);
}

export interface StoredSchedule {
  publishedAt: Date | null;
  firstLiveAt: Date | null;
  startsAt: Date | null;
  endsAt: Date | null;
}

export type ScheduleProblem =
  | { field: 'schedule.start' | 'schedule.end'; code: 'SCHEDULE_INVALID'; why: ScheduleWhy }
  | {
      field: 'schedule.start' | 'schedule.end';
      code: 'TIME_DOES_NOT_EXIST';
      date: string;
      time: string;
      gapFrom: string;
      gapTo: string;
      firstValid: string;
    }
  | {
      field: 'schedule.start' | 'schedule.end';
      code: 'TIME_AMBIGUOUS';
      date: string;
      time: string;
      choices: { fold: 'first' | 'second'; at: Date; abbr: string }[];
    };

export type ScheduleWhy =
  | 'missing-start'
  | 'missing-end'
  | 'start-past'
  | 'end-too-soon'
  | 'end-too-far'
  | 'end-past';

export interface ScheduleOutcome {
  startsAt: Date | null;
  endsAt: Date | null;
  problems: ScheduleProblem[];
  /** The start went live already and this save tries to move it (A117.3). */
  alreadyLive: boolean;
}

export const isPublishing = (mode: SaveMode, stored: StoredSchedule | null) =>
  mode === 'schedule' || mode === 'live-now' || Boolean(stored?.publishedAt);

/**
 * The instants a save means, and every rule it breaks, in §3.3's order. Drafts aren't fenced in
 * time until they're published, but a window that is shorter than 15 minutes or longer than a
 * year can't be stored at all.
 */
export function scheduleProblems(
  input: ScheduleInput | null,
  mode: SaveMode,
  stored: StoredSchedule | null,
  now: Date,
  zone: string,
): ScheduleOutcome {
  const problems: ScheduleProblem[] = [];
  const publishing = isPublishing(mode, stored);
  const startLocked = Boolean(
    stored?.publishedAt && (stored.firstLiveAt || (stored.startsAt && stored.startsAt <= now)),
  );

  const resolve = (
    field: 'schedule.start' | 'schedule.end',
    value: { date: string; time: string; fold?: 'first' | 'second' },
  ): Date | null => {
    const wall: WallTime = resolveStoreTime(value.date, value.time, zone, value.fold);
    if (wall.ok) return wall.at;
    if (wall.code === 'TIME_DOES_NOT_EXIST') {
      problems.push({ field, code: wall.code, date: value.date, time: value.time, ...pick(wall) });
    } else {
      problems.push({
        field,
        code: wall.code,
        date: value.date,
        time: value.time,
        choices: [
          { fold: 'first', ...wall.first },
          { fold: 'second', ...wall.second },
        ],
      });
    }
    return null;
  };

  let startsAt: Date | null = null;
  let endsAt: Date | null = null;
  if (input) {
    const start = input.start;
    if (mode === 'live-now' || start.kind === 'now') startsAt = now;
    else if (start.kind === 'keep') startsAt = stored?.startsAt ?? null;
    else startsAt = resolve('schedule.start', start);
    endsAt = resolve('schedule.end', input.end);
  }

  const alreadyLive =
    startLocked &&
    (mode === 'live-now' ||
      (input?.start.kind === 'at' &&
        startsAt !== null &&
        startsAt.getTime() !== stored?.startsAt?.getTime()));

  if (publishing) {
    if (!input || (startsAt === null && !problems.some((p) => p.field === 'schedule.start'))) {
      problems.push({ field: 'schedule.start', code: 'SCHEDULE_INVALID', why: 'missing-start' });
    }
    if (!input)
      problems.push({ field: 'schedule.end', code: 'SCHEDULE_INVALID', why: 'missing-end' });
    if (
      startsAt &&
      mode !== 'live-now' &&
      input?.start.kind !== 'now' &&
      !startLocked &&
      startsAt <= now &&
      startsAt.getTime() !== stored?.startsAt?.getTime()
    ) {
      problems.push({ field: 'schedule.start', code: 'SCHEDULE_INVALID', why: 'start-past' });
    }
  }
  if (startsAt && endsAt) {
    if (endsAt.getTime() < startsAt.getTime() + MIN_WINDOW_MS) {
      problems.push({ field: 'schedule.end', code: 'SCHEDULE_INVALID', why: 'end-too-soon' });
    } else if (endsAt > latestEnd(startsAt)) {
      problems.push({ field: 'schedule.end', code: 'SCHEDULE_INVALID', why: 'end-too-far' });
    }
  }
  if (publishing && endsAt && endsAt <= now) {
    problems.push({ field: 'schedule.end', code: 'SCHEDULE_INVALID', why: 'end-past' });
  }
  return { startsAt, endsAt, problems, alreadyLive };
}

function pick(wall: { gapFrom: string; gapTo: string; firstValid: string }) {
  return { gapFrom: wall.gapFrom, gapTo: wall.gapTo, firstValid: wall.firstValid };
}

// ------------------------------------------------------------------ what shows (§4.1)

export interface CandidateCoupon {
  code: string;
  isActive: boolean;
  startsAt: Date;
  endsAt: Date | null;
  usageLimit: number | null;
  usedCount: number;
}

export interface Candidate {
  id: string;
  title: string;
  placement: CampaignPlacement;
  status: CampaignStatus;
  startsAt: Date;
  endsAt: Date;
  priority: number;
  coupon: CandidateCoupon | null;
  /** Featured dishes available now (the top of the menu needs one). */
  orderableDishes: number;
}

export interface PlacementNow {
  shown: Candidate[];
  outranked: {
    id: string;
    reason: 'first-wins' | 'home-full';
    byId: string | null;
    untilAt: Date;
  }[];
  hidden: { id: string; reason: HiddenReason }[];
}

export const rankOrder = (a: Candidate, b: Candidate) =>
  b.priority - a.priority || +a.endsAt - +b.endsAt || a.id.localeCompare(b.id);

/** The earlier of the campaign's end and its code's (Z5.4). */
export const effectiveEnd = (c: Pick<Candidate, 'endsAt' | 'coupon'>) =>
  c.coupon?.endsAt && c.coupon.endsAt < c.endsAt ? c.coupon.endsAt : c.endsAt;

/** Why a candidate wouldn't show at `at`, first reason first; null when it would. */
export function hiddenReason(c: Candidate, at: Date): HiddenReason | null {
  const code = c.coupon;
  if (code) {
    if (!code.isActive) return 'code-off';
    if (code.startsAt > at) return 'code-not-started';
    if (code.endsAt && code.endsAt <= at) return 'code-ended';
    if (code.usageLimit !== null && code.usedCount >= code.usageLimit) return 'code-used-up';
  }
  if (c.placement === 'MENU_TOP' && c.orderableDishes === 0) return 'no-dish';
  return null;
}

/**
 * Why a campaign's span would be hidden, read where the span begins: now for one already running,
 * its start for one scheduled (design 1.9). A code that starts with the campaign hides nothing; one
 * that starts later, or is switched off, still does.
 */
export const spanHiddenReason = (c: Candidate, now: Date): HiddenReason | null =>
  hiddenReason(c, c.startsAt > now ? c.startsAt : now);

const inWindow = (c: Candidate, at: Date) => c.startsAt <= at && at < c.endsAt;

/**
 * What a placement shows at `at`: the live candidates in their window, the hidden ones taken out
 * first (a hidden campaign never outranks another), the rest in order, the first N shown.
 */
export function placementAt(
  placement: CampaignPlacement,
  candidates: readonly Candidate[],
  at: Date,
): PlacementNow {
  const limit = PLACEMENT_LIMITS[placement];
  const running = candidates.filter(
    (c) =>
      c.placement === placement &&
      (c.status === 'live' || c.status === 'scheduled') &&
      inWindow(c, at),
  );
  const hidden: PlacementNow['hidden'] = [];
  const eligible: Candidate[] = [];
  for (const c of running) {
    const reason = hiddenReason(c, at);
    if (reason) hidden.push({ id: c.id, reason });
    else eligible.push(c);
  }
  eligible.sort(rankOrder);
  const shown = eligible.slice(0, limit);
  const outranked = eligible.slice(limit).map((c) => {
    if (limit === 1) {
      const by = shown[0];
      return {
        id: c.id,
        reason: 'first-wins' as const,
        byId: by?.id ?? null,
        untilAt: by ? effectiveEnd(by) : c.endsAt,
      };
    }
    const soonest = shown.map(effectiveEnd).reduce((a, b) => (a < b ? a : b), c.endsAt);
    return { id: c.id, reason: 'home-full' as const, byId: null, untilAt: soonest };
  });
  return { shown, outranked, hidden };
}

/**
 * The spans of `window` when `target` wouldn't show because others rank above it (A107.2),
 * assuming every code stays as it is now. Swept over every start and end in the window.
 */
export function outrankedSpans(
  target: Candidate,
  others: readonly Candidate[],
  window: { from: Date; to: Date },
): { from: Date; to: Date; reason: 'first-wins' | 'home-full'; byId: string | null }[] {
  const from = Math.max(window.from.getTime(), target.startsAt.getTime());
  const to = Math.min(window.to.getTime(), effectiveEnd(target).getTime());
  if (from >= to) return [];
  const points = new Set<number>([from, to]);
  for (const c of others) {
    for (const t of [
      c.startsAt.getTime(),
      effectiveEnd(c).getTime(),
      c.coupon?.startsAt.getTime(),
    ]) {
      if (t !== undefined && t > from && t < to) points.add(t);
    }
  }
  const sorted = [...points].toSorted((a, b) => a - b);
  const spans: { from: Date; to: Date; reason: 'first-wins' | 'home-full'; byId: string | null }[] =
    [];
  // The target is judged as if it were published; the others as they are.
  const asLive: Candidate = { ...target, status: 'live' };
  const everyone = [asLive, ...others.filter((c) => c.id !== target.id)];
  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i] ?? from;
    const end = sorted[i + 1] ?? to;
    const at = new Date(start);
    const result = placementAt(target.placement, everyone, at);
    const out = result.outranked.find((o) => o.id === target.id);
    if (!out) continue;
    const last = spans.at(-1);
    if (
      last &&
      last.to.getTime() === start &&
      last.reason === out.reason &&
      last.byId === out.byId
    ) {
      last.to = new Date(end);
    } else {
      spans.push({ from: at, to: new Date(end), reason: out.reason, byId: out.byId });
    }
  }
  return spans;
}

// ------------------------------------------------------------------ order (§4.3)

export const PRIORITY_STEP = 1024;

/** The priority between two neighbours, or null when there is no whole number left (re-space). */
export function priorityBetween(above: number | null, below: number | null): number | null {
  if (above !== null && below !== null) {
    return above - below >= 2 ? Math.floor((above + below) / 2) : null;
  }
  if (above !== null) return above - PRIORITY_STEP;
  if (below !== null) return below + PRIORITY_STEP;
  return null;
}

/** Re-spaced priorities in today's order, highest first: n×1024 down to 1024. */
export function respaced(
  rows: readonly { id: string; priority: number; endsAt: Date | null }[],
): Map<string, number> {
  const ordered = rows.toSorted(
    (a, b) =>
      b.priority - a.priority ||
      (a.endsAt?.getTime() ?? Number.POSITIVE_INFINITY) -
        (b.endsAt?.getTime() ?? Number.POSITIVE_INFINITY) ||
      a.id.localeCompare(b.id),
  );
  return new Map(ordered.map((row, index) => [row.id, (ordered.length - index) * PRIORITY_STEP]));
}

// ------------------------------------------------------------------ what a save changed (A110)

export interface ContentSnapshot {
  title: string;
  subtitle: string | null;
  couponId: string | null;
  dishIds: readonly string[];
  picture: {
    uploadId: string | null;
    url: string | null;
    alt: string | null;
    decorative: boolean;
  } | null;
  button: { label: string; href: string } | null;
  startsAt: Date | null;
  endsAt: Date | null;
  priority: number;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function changedFields(before: ContentSnapshot, after: ContentSnapshot): ChangedField[] {
  const changed: ChangedField[] = [];
  if (before.title !== after.title) changed.push('title');
  if (before.subtitle !== after.subtitle) changed.push('subtitle');
  if (before.couponId !== after.couponId) changed.push('code');
  if (!same(before.dishIds.toSorted(), after.dishIds.toSorted())) changed.push('dishes');
  if (!same(before.picture, after.picture)) changed.push('picture');
  if (!same(before.button, after.button)) changed.push('button');
  if (
    before.startsAt?.getTime() !== after.startsAt?.getTime() ||
    before.endsAt?.getTime() !== after.endsAt?.getTime()
  ) {
    changed.push('schedule');
  }
  if (before.priority !== after.priority) changed.push('order');
  return changed;
}

// ------------------------------------------------------------------ actions and undo (A109)

export interface CampaignViewer {
  userId: string;
  canUpdate: boolean;
  canCreate: boolean;
  canDelete: boolean;
  isDemo: boolean;
}

export function campaignActions(status: CampaignStatus, viewer: CampaignViewer): CampaignActions {
  const writes = !viewer.isDemo && viewer.canUpdate;
  return {
    pause: writes && (status === 'live' || status === 'scheduled'),
    resume: writes && status === 'paused',
    endNow: writes && status === 'live',
    duplicate: !viewer.isDemo && viewer.canCreate,
    deleteDraft: !viewer.isDemo && viewer.canDelete && status === 'draft',
    readOnly: viewer.isDemo || !viewer.canUpdate,
  };
}

export interface UndoFacts {
  actorId: string | null;
  undoUntil: Date | null;
  scheduleVersion: number;
  undone: boolean;
}

/** The viewer's own pause or end now, inside its window, with nothing changed since (U9). */
export function undoOpen(
  event: UndoFacts,
  viewerId: string,
  currentScheduleVersion: number,
  now: Date,
): boolean {
  return (
    event.actorId === viewerId &&
    !event.undone &&
    event.undoUntil !== null &&
    now <= event.undoUntil &&
    event.scheduleVersion === currentScheduleVersion
  );
}

/** The save bar's buttons (design 2.12); null when it has ended or the viewer can't save. */
export function saveBarOf(
  status: CampaignStatus,
  readOnly: boolean,
): 'draft-or-publish' | 'save' | 'save-live' | null {
  if (readOnly || status === 'ended') return null;
  if (status === 'draft') return 'draft-or-publish';
  return status === 'live' ? 'save-live' : 'save';
}
