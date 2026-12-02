'use client';

import { ChevronLeft, ChevronRight, ClockArrowDown, ClockArrowUp } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Timeline, TimelineBar, TimelineLane } from '@/server/modules/campaigns/schema';
import { AddressLink } from '@/components/admin/list-kit';
import { BLOCKED_BUTTON_CLASS } from '@/components/forms/submit-button';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { campaignHref } from '@/lib/admin/promotions-url';
import { resolveStoreTime, toStoreWall, weekdayOfDate } from '@/lib/store-time';
import { cn } from '@/lib/utils';
import { CampaignStatusChip } from './chips';

/*
 * The timeline (F12 design 1.9, A103.5, A119.2): 8 weeks from a store date, "Earlier" and "Later"
 * by 4 weeks. The graph is a picture for pointer users (aria-hidden, nothing focusable in it); the
 * list under it always carries the same facts and exact times, and below lg it is the timeline.
 */

const DAY_MS = 86_400_000;
/** A bar is never drawn narrower than its `px-2` and border, however short it runs (px). */
const MIN_BAR_PX = 18;
/** A label's inset from where it can start (`px-2`, px). */
const LABEL_INSET_PX = 8;
/** A bar or the Now line over a label's first letters moves the label along, past it. */
const CLEAR_PX = 32;

/**
 * The store date the timeline starts on. The server draws from 14 hours before that date's UTC
 * midnight (so the first evening in Boston is in view); the date itself is 14 hours later.
 */
export const firstDayOf = (timeline: Pick<Timeline, 'from'>) =>
  new Date(Date.parse(timeline.from) + 14 * 3_600_000).toISOString().slice(0, 10);

/** A store date `days` later ("2027-01-01" + 28). */
export function addDays(date: string, days: number): string {
  const [y = 1970, m = 1, d = 1] = date.split('-').map(Number);
  const moved = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  return moved.toISOString().slice(0, 10);
}

const DAY_LABEL = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});
const dayLabel = (date: string) => DAY_LABEL.format(new Date(`${date}T12:00:00Z`));

function barLook(bar: TimelineBar): string {
  const hidden =
    bar.status === 'live' && bar.spans.length > 0 && bar.spans.every((s) => s.kind === 'hidden');
  if (hidden) return 'border border-dashed border-warning-strong bg-white';
  switch (bar.status) {
    case 'live':
      return 'border border-brand-strong bg-brand-soft';
    case 'scheduled':
      return 'border border-tag-8 bg-tag-8-bg';
    case 'paused':
      return 'border border-warning-strong bg-[repeating-linear-gradient(135deg,var(--color-tag-6-bg)_0_6px,color-mix(in_srgb,var(--color-warning-strong)_15%,var(--color-tag-6-bg))_6px_12px)]';
    default:
      return 'border border-neutral-4 bg-neutral-7';
  }
}

function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function Graph({ timeline, zone }: { timeline: Timeline; zone: string }) {
  const router = useRouter();
  const scaleRef = useRef<HTMLDivElement>(null);
  const width = useWidth(scaleRef);
  const from = Date.parse(timeline.from);
  const to = Date.parse(timeline.to);
  const span = Math.max(1, to - from);
  const at = (iso: string) => Math.min(100, Math.max(0, ((Date.parse(iso) - from) / span) * 100));
  const firstDate = firstDayOf(timeline);
  const days = Math.round(span / DAY_MS);
  const today = toStoreWall(new Date(timeline.serverNow), zone).date;
  const mondays = Array.from({ length: days }, (_, index) => addDays(firstDate, index)).filter(
    (date) => weekdayOfDate(date) === 'mon',
  );
  // A store date's midnight, as an instant on the same scale as the bars.
  const dayLeft = (date: string) => {
    const midnight = resolveStoreTime(date, '00:00', zone);
    return at(midnight.ok ? midnight.at.toISOString() : `${date}T05:00:00Z`);
  };
  const nowIn = Date.parse(timeline.serverNow) >= from && Date.parse(timeline.serverNow) <= to;
  const px = (percent: number) => (percent / 100) * width;
  const drawnRight = (item: TimelineBar) => {
    const left = px(at(item.startsAt));
    return left + Math.max(MIN_BAR_PX, px(Math.max(0.4, at(item.endsAt) - at(item.startsAt))));
  };

  /**
   * Where a bar's label can start, in px from the bar's left: after any bar drawn over its start
   * (a 3-hour flash over a month-long offer), then after the Now line when it would cross the
   * label's first letters (design 1.9).
   */
  const labelOffset = (item: TimelineBar, above: readonly TimelineBar[]) => {
    const left = px(at(item.startsAt));
    const right = drawnRight(item);
    const now = nowIn ? px(at(timeline.serverNow)) : null;
    let start = left;
    // Each step moves the start right, past one bar or the 2 px line, so this ends.
    for (let moved = true; moved;) {
      moved = false;
      for (const other of above) {
        const otherRight = drawnRight(other);
        const otherLeft = px(at(other.startsAt));
        if (otherLeft < start + CLEAR_PX && otherRight > start && otherRight < right) {
          start = otherRight;
          moved = true;
        }
      }
      if (now !== null && now + 2 > start && now < start + CLEAR_PX && now < right) {
        start = now + 2;
        moved = true;
      }
    }
    return { offset: start - left, room: right - start };
  };

  const bar = (
    item: TimelineBar,
    index: number,
    track: readonly TimelineBar[],
    layered: boolean,
  ) => {
    const left = at(item.startsAt);
    const right = at(item.endsAt);
    const percent = Math.max(0.4, right - left);
    // Bars earlier in a shared track are drawn above this one.
    const label = labelOffset(item, layered ? track.slice(0, index) : []);
    const wide = label.room >= 96;
    return (
      <Tooltip key={item.id}>
        <TooltipTrigger asChild>
          {/* The graph is a picture for pointer users (aria-hidden): its bars are not links, and
              the list under it carries the same campaigns as links (design 1.9). */}
          {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          <div
            onClick={() => router.push(campaignHref(item.id))}
            style={{
              left: `${left}%`,
              width: `${percent}%`,
              zIndex: layered ? 20 - index : undefined,
              ...(label.offset > 0 ? { paddingLeft: label.offset + LABEL_INSET_PX } : {}),
            }}
            className={cn(
              'absolute top-1 flex h-8 min-w-1.5 cursor-pointer items-center truncate rounded-md px-2 text-body-5 font-medium text-neutral-1',
              barLook(item),
            )}
          >
            {wide ? <span className="truncate">{item.labelWords}</span> : null}
          </div>
        </TooltipTrigger>
        <TooltipContent>{item.tooltipWords}</TooltipContent>
      </Tooltip>
    );
  };

  const lane = (item: TimelineLane) => {
    const home = item.placement === 'HOME_CAROUSEL';
    const tracks = home ? item.bars.map((one) => [one]) : [item.bars];
    return (
      <div
        key={item.placement}
        className="grid min-h-16 grid-cols-[160px_1fr] border-t border-neutral-6"
      >
        <div className="px-4 py-3">
          <p className="text-body-5 font-medium text-neutral-1">{item.nameWords}</p>
          <p className="text-caption text-neutral-3">{item.limitWords}</p>
        </div>
        <div className="py-2">
          {tracks.length === 0 || item.bars.length === 0 ? (
            <div className="h-10" />
          ) : (
            tracks.map((track) => (
              <div key={track.map((one) => one.id).join('-')} className="relative h-10">
                {track.map((one, index) => bar(one, index, track, !home))}
              </div>
            ))
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      aria-hidden
      className="relative mt-4 hidden overflow-hidden rounded-2xl border border-neutral-6 bg-white lg:block"
    >
      <div className="grid grid-cols-[160px_1fr]">
        <div />
        <div ref={scaleRef} className="relative h-9">
          {mondays.map((date) => (
            <span
              key={date}
              style={{ left: `${dayLeft(date)}%` }}
              className="absolute top-2 pl-1 text-caption whitespace-nowrap text-neutral-3"
            >
              {dayLabel(date)}
            </span>
          ))}
        </div>
      </div>
      <div className="relative">
        <div className="pointer-events-none absolute inset-y-0 right-0 left-[160px]">
          {today >= firstDate ? (
            <div
              style={{ left: `${dayLeft(today)}%`, width: `${100 / days}%` }}
              className="absolute inset-y-0 bg-neutral-8"
            />
          ) : null}
          {mondays.map((date) => (
            <div
              key={date}
              style={{ left: `${dayLeft(date)}%` }}
              className="absolute inset-y-0 w-px bg-neutral-6"
            />
          ))}
          {timeline.clockChanges.map((change) => (
            <div
              key={change.at}
              style={{ left: `${at(change.at)}%` }}
              className="absolute inset-y-0 border-l border-dashed border-neutral-4"
            >
              <span className="absolute top-1 left-1 flex items-center gap-1 bg-white text-caption whitespace-nowrap text-neutral-3">
                {change.direction === 'forward' ? (
                  <ClockArrowUp className="size-3" />
                ) : (
                  <ClockArrowDown className="size-3" />
                )}
                {change.direction === 'forward' ? 'Clocks go forward' : 'Clocks go back'}
              </span>
            </div>
          ))}
          {nowIn ? (
            <div
              style={{ left: `${at(timeline.serverNow)}%` }}
              className="absolute inset-y-0 z-30 w-0.5 bg-neutral-1"
            >
              <span className="absolute -top-0 left-1 rounded bg-neutral-1 px-1.5 text-caption font-medium text-white">
                Now
              </span>
            </div>
          ) : null}
        </div>
        {timeline.lanes.map(lane)}
      </div>
    </div>
  );
}

/** "Fri, Dec 4, 6:00 pm to 9:00 pm": the tooltip's middle part. */
const windowOf = (bar: TimelineBar) => bar.tooltipWords.split(' · ')[1] ?? bar.listWords;

function TimelineList({ timeline }: { timeline: Timeline }) {
  return (
    <div className="mt-6 space-y-6">
      {timeline.lanes.map((lane) => (
        <section key={lane.placement} aria-labelledby={`lane-${lane.placement}`}>
          <h3 id={`lane-${lane.placement}`} className="text-body-3 font-semibold text-neutral-1">
            {lane.nameWords}
          </h3>
          {lane.bars.length === 0 ? (
            <p className="mt-2 text-body-5 text-neutral-3">
              {lane.emptyWords ?? 'Nothing scheduled here in these 8 weeks.'}
            </p>
          ) : (
            <ol className="mt-2 divide-y divide-neutral-6 rounded-2xl border border-neutral-6 bg-white px-4">
              {lane.bars.map((bar) => (
                <li key={bar.id} className="py-3 text-body-4 text-neutral-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 [overflow-wrap:anywhere]">
                    <Link
                      href={campaignHref(bar.id)}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {bar.title}
                    </Link>
                    <span aria-hidden>·</span>
                    <span>{windowOf(bar)}</span>
                    <CampaignStatusChip status={bar.status} />
                  </p>
                  {bar.listLineWords ? (
                    <p className="mt-1 text-body-5 text-neutral-1">{bar.listLineWords}</p>
                  ) : null}
                  {bar.clockChangeWords ? (
                    <p className="mt-1 flex items-center gap-1.5 text-body-5 text-neutral-3">
                      {/forward/.test(bar.clockChangeWords) ? (
                        <ClockArrowUp className="size-3.5" aria-hidden />
                      ) : (
                        <ClockArrowDown className="size-3.5" aria-hidden />
                      )}
                      {bar.clockChangeWords}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </section>
      ))}
    </div>
  );
}

const LEGEND = [
  { label: 'Live', look: 'border border-brand-strong bg-brand-soft' },
  { label: 'Scheduled', look: 'border border-tag-8 bg-tag-8-bg' },
  {
    label: 'Paused',
    look: 'border border-warning-strong bg-[repeating-linear-gradient(135deg,var(--color-tag-6-bg)_0_3px,color-mix(in_srgb,var(--color-warning-strong)_15%,var(--color-tag-6-bg))_3px_6px)]',
  },
  { label: 'Live but hidden', look: 'border border-dashed border-warning-strong bg-white' },
];

export function CampaignTimeline({
  timeline,
  hrefFor,
  busy,
  zone,
}: {
  timeline: Timeline;
  /** The store's zone (the staff shell's). */
  zone: string;
  /** The address of the timeline from another first day (null: today). */
  hrefFor: (from: string | null) => Route;
  busy: boolean;
}) {
  const first = firstDayOf(timeline);
  return (
    <div aria-busy={busy || undefined}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body-4 font-medium text-neutral-1">{timeline.rangeWords}</p>
        <nav aria-label="Timeline weeks" className="flex flex-wrap gap-2">
          {timeline.earlierAllowed ? (
            <Button asChild variant="outline" size="touch" className="bg-white">
              <AddressLink href={hrefFor(addDays(first, -28))}>
                <ChevronLeft className="size-4" aria-hidden />
                Earlier
              </AddressLink>
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="touch"
              aria-disabled
              className={BLOCKED_BUTTON_CLASS}
            >
              <ChevronLeft className="size-4" aria-hidden />
              Earlier
            </Button>
          )}
          <Button asChild variant="ghost" size="touch">
            <AddressLink href={hrefFor(null)}>Today</AddressLink>
          </Button>
          <Button asChild variant="outline" size="touch" className="bg-white">
            <AddressLink href={hrefFor(addDays(first, 28))}>
              Later
              <ChevronRight className="size-4" aria-hidden />
            </AddressLink>
          </Button>
        </nav>
      </div>
      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-body-5 text-neutral-1">
        {LEGEND.map((item) => (
          <li key={item.label} className="flex items-center gap-2">
            <span aria-hidden className={cn('h-2.5 w-4 rounded-sm', item.look)} />
            {item.label}
          </li>
        ))}
      </ul>
      <Graph timeline={timeline} zone={zone} />
      <TimelineList timeline={timeline} />
    </div>
  );
}
