import 'server-only';
import { parseSiteLink } from '@/lib/site-links';
import { resolveStoreTime } from '@/lib/store-time';
import type { UserActor } from '@/server/auth/session';
import { runAs } from '@/server/db/context';
import { couponStatusOf } from '@/server/modules/coupons/rules';
import { givesWords, pickerWords, whoWords } from '@/server/modules/coupons/text';
import { verifySiteLink } from '@/server/modules/menu/links';
import { windowWords } from '@/server/modules/promotions/words';
import { candidateOf, requireRead, showingLineOf, storeClock } from './directory';
import * as repo from './repo';
import {
  type Candidate,
  effectiveEnd,
  outrankedSpans,
  placementAt,
  rankOrder,
  scheduleProblems,
  statusOf,
} from './rules';
import { type CampaignNotes, campaignNotesInput, type ScheduleInput } from './schema';
import { linkNoteFor } from './service';
import {
  BAR_NOTE_WORDS,
  codeWarningsFor,
  codeProblemWords,
  GONE_WORDS,
  HIDDEN_DISH_WORDS,
  hiddenLinkWords,
  oldAddressWords,
  overlapSentence,
  PLACEMENT_WORDS,
  scheduleProblemWords,
  sharedDishWords,
  slideWords,
  SOLD_OUT_WORDS,
  STATUS_NAMES,
  summaryWords,
  twiceWords,
  unknownPageWords,
} from './text';

/*
 * The builder's notes (§6.5): what the unsaved form would do, in words. Debounced by the page;
 * never refuses for content (problems come back as words).
 */

function scheduleOf(
  input: ReturnType<typeof campaignNotesInput.parse>['schedule'],
): ScheduleInput | null {
  const start = input?.start;
  const end = input?.end;
  if (!start || !end?.date || !end.time) return null;
  const endWall = { date: end.date, time: end.time, ...(end.fold && { fold: end.fold }) };
  if (start.kind === 'now' || start.kind === 'keep')
    return { start: { kind: start.kind }, end: endWall };
  if (!start.date || !start.time) return null;
  return {
    start: {
      kind: 'at',
      date: start.date,
      time: start.time,
      ...(start.fold && { fold: start.fold }),
    },
    end: endWall,
  };
}

const validWall = (date?: string, time?: string) =>
  Boolean(
    date && time && /^\d{4}-\d{2}-\d{2}$/.test(date) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time),
  );

export async function getCampaignNotes(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<CampaignNotes> {
  requireRead(actor);
  const parsed = campaignNotesInput.parse(input);
  const { zone } = await storeClock(appNow);
  const placement = parsed.placement ?? 'HOME_CAROUSEL';
  const empty: CampaignNotes = {
    serverNow: appNow.toISOString(),
    scheduleProblem: null,
    summaryWords: null,
    order: null,
    overlaps: [],
    codeWarnings: [],
    code: null,
    dishes: [],
    hiddenNow: null,
    slideWords: null,
    linkNoteWords: null,
    linkCurrentHref: null,
    barNoteWords: null,
  };

  return runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const stored = parsed.campaignId ? await repo.findCampaign(ctx, parsed.campaignId) : null;
    const notes: CampaignNotes = { ...empty, serverNow: now.toISOString() };

    // The schedule, as the save would read it.
    const startWall = parsed.schedule?.start;
    const endWall = parsed.schedule?.end;
    const schedule =
      (startWall?.kind !== 'at' || validWall(startWall.date, startWall.time)) &&
      validWall(endWall?.date, endWall?.time)
        ? scheduleOf(parsed.schedule)
        : null;
    let startsAt: Date | null = stored?.startsAt ?? null;
    let endsAt: Date | null = stored?.endsAt ?? null;
    if (schedule) {
      const outcome = scheduleProblems(
        schedule,
        stored?.publishedAt ? 'save' : 'schedule',
        stored
          ? {
              publishedAt: stored.publishedAt,
              firstLiveAt: stored.firstLiveAt,
              startsAt: stored.startsAt,
              endsAt: stored.endsAt,
            }
          : null,
        now,
        zone,
      );
      startsAt = outcome.startsAt;
      endsAt = outcome.endsAt;
      const problem = outcome.problems[0];
      if (problem) {
        notes.scheduleProblem = {
          code: problem.code,
          words: scheduleProblemWords(problem),
          ...(problem.code === 'TIME_AMBIGUOUS' && { choices: twiceWords(problem).choices }),
        };
      }
    } else if (startWall?.kind === 'at' && validWall(startWall.date, startWall.time)) {
      const wall = resolveStoreTime(
        startWall.date ?? '',
        startWall.time ?? '',
        zone,
        startWall.fold,
      );
      startsAt = wall.ok ? wall.at : null;
    }
    notes.summaryWords = summaryWords(startsAt, endsAt, zone);

    // The code: what it is, whether it shows, and how its dates sit against the campaign's.
    const couponId = parsed.content?.couponId ?? null;
    const coupon = couponId ? ((await repo.findCoupons(ctx, [couponId]))[0] ?? null) : null;
    if (coupon && !coupon.isStoreCredit && coupon.ownerUserId === null) {
      const status = couponStatusOf(coupon, now);
      const picker = pickerWords(
        {
          code: coupon.code,
          description: coupon.description,
          status: status === 'scheduled' ? 'scheduled' : 'on',
          startsAt: coupon.startsAt,
          endsAt: coupon.endsAt,
        },
        now,
        zone,
      );
      notes.code = {
        optionWords: picker.option,
        whatWords: givesWords(coupon),
        whoWords: whoWords(coupon),
        datesWords: picker.dates,
        status,
        statusWords:
          status === 'used-up' ? 'Used up' : status.charAt(0).toUpperCase() + status.slice(1),
        problemWords: codeProblemWords(coupon.code, status),
      };
      if (startsAt && endsAt) {
        notes.codeWarnings.push(...codeWarningsFor(coupon, startsAt, endsAt, now, zone));
      }
    }

    // Dishes: sold out today, gone from the menu, or also in a campaign that ends sooner.
    const dishIds = parsed.content?.dishIds ?? [];
    const dishes = await repo.findDishes(ctx, dishIds);
    const liveRows = await repo.findCandidates(ctx, { from: now, to: new Date(now.getTime() + 1) });
    const featured = new Set(stored?.menuItems.map((d) => d.id) ?? []);
    notes.dishes = dishIds.map((id) => {
      const found = dishes.find((d) => d.id === id);
      // A draft is never a dish here; a hidden one may stay only if it was featured already.
      const dish =
        found && (found.onMenu || (found.publishedAt && featured.has(id))) ? found : null;
      const other = liveRows.find(
        (r) =>
          r.id !== parsed.campaignId &&
          r.menuItems.some((m) => m.id === id) &&
          r.endsAt &&
          endsAt &&
          r.endsAt < endsAt,
      );
      return {
        id,
        title: dish?.title ?? null,
        soldOutWords: dish?.onMenu && !dish.isAvailable ? SOLD_OUT_WORDS : null,
        sharedWords:
          dish && other
            ? sharedDishWords(dish.title, other.title, other.coupon?.code ?? null)
            : null,
        goneWords: dish ? null : GONE_WORDS,
        hiddenWords: dish && !dish.onMenu ? HIDDEN_DISH_WORDS : null,
      };
    });

    // The order and what outranks it, over the window.
    if (startsAt && endsAt) {
      const rows = await repo.findCandidates(ctx, {
        placements: [placement],
        from: startsAt,
        to: endsAt,
      });
      const others = rows
        .filter((r) => r.id !== parsed.campaignId)
        .flatMap((r) => candidateOf(r, now) ?? [])
        .filter((c) => c.status !== 'ended');
      const self: Candidate = {
        id: parsed.campaignId ?? 'this-campaign',
        title: parsed.content?.title?.trim() || stored?.title || 'This campaign',
        placement,
        status: 'live',
        startsAt,
        endsAt,
        priority: stored?.priority ?? Math.min(0, ...others.map((o) => o.priority)) - 1024,
        coupon: coupon
          ? {
              code: coupon.code,
              isActive: coupon.isActive,
              startsAt: coupon.startsAt,
              endsAt: coupon.endsAt,
              usageLimit: coupon.usageLimit,
              usedCount: coupon.usedCount,
            }
          : null,
        orderableDishes: dishes.filter((d) => d.isAvailable).length,
      };
      if (others.length > 0) {
        const ordered = [self, ...others].toSorted(rankOrder);
        // Its own row gives a status like the others (2.10): a published campaign's own, with the
        // form's dates; an unpublished one what those dates make it once it's out.
        const ownStatus = stored?.publishedAt
          ? statusOf(
              {
                publishedAt: stored.publishedAt,
                startsAt,
                endsAt,
                pausedAt: stored.pausedAt,
                endedEarlyAt: stored.endedEarlyAt,
              },
              now,
            )
          : startsAt > now
            ? 'scheduled'
            : 'live';
        notes.order = {
          titleWords: PLACEMENT_WORDS[placement].orderTitle,
          leadWords: PLACEMENT_WORDS[placement].orderLead,
          items: ordered.map((c) => ({
            id: c.id,
            title: c.title,
            isThis: c.id === self.id,
            metaWords: `${windowWords(c.startsAt, c.endsAt, zone, now)} · ${STATUS_NAMES[c.id === self.id ? ownStatus : c.status]}`,
          })),
          seen: others.map((o) => o.id),
        };
        const titles = new Map(others.map((o) => [o.id, o.title]));
        notes.overlaps = outrankedSpans(
          self,
          others.filter((o) => o.status !== 'paused'),
          { from: startsAt, to: effectiveEnd(self) },
        ).map((span) =>
          overlapSentence(
            {
              byTitle: span.byId ? (titles.get(span.byId) ?? null) : null,
              from: span.from,
              to: span.to,
              reason: span.reason,
            },
            placement,
            now,
            zone,
          ),
        );
        if (placement === 'HOME_CAROUSEL') {
          const atStart = placementAt(
            placement,
            [self, ...others.filter((o) => o.status !== 'paused')],
            startsAt,
          );
          const index = atStart.shown.findIndex((c) => c.id === self.id);
          if (index >= 0) {
            notes.slideWords = slideWords(
              index + 1,
              atStart.shown.length,
              index > 0 ? (atStart.shown[index - 1]?.title ?? null) : null,
            );
          }
        }
      }
    }

    if (stored && stored.publishedAt) {
      notes.hiddenNow = showingLineOf(stored.id, liveRows, now, zone);
      if (placement === 'ANNOUNCEMENT_BAR' && notes.hiddenNow) notes.barNoteWords = BAR_NOTE_WORDS;
    }
    const href = parsed.content?.button?.href;
    const unknown = linkNoteFor(href);
    notes.linkNoteWords = unknown ? unknownPageWords(unknown) : null;
    // A dish's old address or a hidden dish is accepted with a note (F12.5 §18.9).
    const link = href ? parseSiteLink(href) : null;
    if (link?.ok && link.link.kind === 'dish') {
      const checked = await verifySiteLink(ctx, link.link);
      const dish = checked.ok ? checked.dish : null;
      if (dish && (dish.oldAddress || dish.hidden)) {
        const typed = `/menu/${link.link.slug}`;
        notes.linkNoteWords = [
          dish.oldAddress ? oldAddressWords(typed, dish.current) : null,
          dish.hidden ? hiddenLinkWords(dish.title) : null,
        ]
          .filter((words) => words !== null)
          .join(' ');
        notes.linkCurrentHref = dish.oldAddress ? dish.current : null;
      }
    }
    return notes;
  });
}
