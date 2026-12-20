'use client';

import { Maximize2, Monitor, Smartphone } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CampaignPlacement } from '@/server/modules/campaigns/schema';
import type { CampaignBanner } from '@/server/modules/menu/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { CampaignBanner as BannerPart } from '@/components/home/campaign-banner';
import { AnnouncementBar } from '@/components/layout/announcement-bar';
import { MenuSpecials } from '@/components/menu/menu-specials';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { ServerClockProvider } from '@/lib/server-clock';

/*
 * The builder's preview (F12 design 2.11, A104.3): the storefront's own parts, drawn from the
 * form's values, at phone width 1:1 and at desktop width scaled to the stage. Its content is
 * inert: nothing in it is focusable, announced, copied, closed or followed. "Show as at" sets the
 * countdown's now. The line checks measure hidden copies at 375 and 320 once fonts are in.
 */

export type ShowAs = 'start' | 'hour' | 'minute' | 'after';

const SHOW_AS: { value: ShowAs; label: string }[] = [
  { value: 'start', label: 'The start' },
  { value: 'hour', label: '1 hour before the end' },
  { value: 'minute', label: 'The last minute' },
  { value: 'after', label: 'Just after the end' },
];

/**
 * The moment the countdown is drawn at. The start is taken to the minute, as the form's end is: a
 * start kept from "Now" carries seconds, and 31 days less a few seconds would read "30 days".
 */
function fixedNowOf(showAs: ShowAs, startsAt: string | null, endsAt: string | null) {
  if (!endsAt) return undefined;
  const end = Date.parse(endsAt);
  switch (showAs) {
    case 'start':
      return startsAt ? Math.floor(Date.parse(startsAt) / 60_000) * 60_000 : undefined;
    case 'hour':
      return end - 3_600_000;
    case 'minute':
      return end - 59_000;
    default:
      return end + 30_000;
  }
}

function Part({
  placement,
  banner,
  layout,
  countdown = true,
}: {
  placement: CampaignPlacement;
  banner: CampaignBanner;
  layout: 'phone' | 'desktop';
  /** No countdown before the campaign has an end ("Add a schedule to see the countdown"). */
  countdown?: boolean;
}) {
  if (placement === 'ANNOUNCEMENT_BAR') {
    return (
      <>
        <AnnouncementBar
          campaignId={banner.id}
          title={banner.title || ' '}
          subtitle={banner.subtitle}
          code={banner.coupon?.code ?? null}
          endsAt={banner.endsAt}
          preview
          layout={layout}
        />
        <div aria-hidden className="space-y-2 p-4">
          <div className="h-3 w-1/3 rounded bg-neutral-6" />
          <div className="h-3 w-2/3 rounded bg-neutral-6" />
        </div>
      </>
    );
  }
  if (placement === 'HOME_CAROUSEL') {
    return (
      <div className={layout === 'phone' ? 'space-y-4 p-4' : 'space-y-8 px-[72px] py-10'}>
        <div aria-hidden className="h-24 rounded-xl bg-neutral-6" />
        <BannerPart campaign={banner} layout={layout} countdown={countdown} />
      </div>
    );
  }
  return (
    <div className={layout === 'phone' ? 'p-4' : 'px-[72px] py-10'}>
      <MenuSpecials campaign={banner} layout={layout} />
      <div aria-hidden className="mt-6 flex gap-2">
        {[0, 1, 2].map((index) => (
          <div key={index} className="h-9 w-24 rounded-full bg-neutral-6" />
        ))}
      </div>
    </div>
  );
}

/** A 1440 px drawing scaled to the room it has, its wrapper taking the scaled height. */
function Scaled({
  width,
  children,
  onScale,
}: {
  width: number;
  children: React.ReactNode;
  /** Told the scale each time it's measured, for the caption. */
  onScale?: (scale: number) => void;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.37);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const box = outer.current;
    const content = inner.current;
    if (!box || !content) return undefined;
    const measure = () => {
      const next = Math.min(1, box.clientWidth / width);
      setScale(next);
      setHeight(content.offsetHeight * next);
      onScale?.(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(content);
    return () => observer.disconnect();
  }, [width, onScale]);
  return (
    <div ref={outer} className="w-full overflow-hidden" style={{ height: height || undefined }}>
      <div
        ref={inner}
        style={{ width, transform: `scale(${scale})`, transformOrigin: 'top left' }}
        className="bg-neutral-8"
      >
        {children}
      </div>
    </div>
  );
}

/** How many lines `selector` takes in a hidden copy `width` px wide (after fonts load). */
function useLineCount(root: React.RefObject<HTMLDivElement | null>, selector: string) {
  const [lines, setLines] = useState<number | null>(null);
  // Measured once per copy: the copies are keyed by their words, so new words measure again.
  useEffect(() => {
    let cancelled = false;
    const measure = async () => {
      await document.fonts.ready;
      if (cancelled) return;
      const element = root.current?.querySelector<HTMLElement>(selector);
      if (!element) {
        setLines(null);
        return;
      }
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || 20;
      setLines(Math.max(1, Math.round(element.getBoundingClientRect().height / lineHeight)));
    };
    void measure();
    return () => {
      cancelled = true;
    };
  }, [root, selector]);
  return lines;
}

/** The measured line warnings (design 2.11), never blocking a save. */
function LineChecks({
  placement,
  banner,
}: {
  placement: CampaignPlacement;
  banner: CampaignBanner;
}) {
  const at375 = useRef<HTMLDivElement>(null);
  const at320 = useRef<HTMLDivElement>(null);
  const selector = placement === 'ANNOUNCEMENT_BAR' ? '[data-bar-line]' : '[data-banner-title]';
  const lines375 = useLineCount(at375, selector);
  const lines320 = useLineCount(at320, selector);
  if (placement === 'MENU_TOP') return null;
  let warning: string | null = null;
  if (placement === 'ANNOUNCEMENT_BAR' && lines375 !== null && lines375 > 2) {
    warning = `The bar takes ${lines375} lines on a phone${lines320 && lines320 > lines375 ? ` (${lines320} on the smallest)` : ''}. Shorten the subtitle to keep it to 2.`;
  } else if (placement === 'HOME_CAROUSEL' && lines375 !== null && lines375 >= 3) {
    warning = `The title wraps to ${lines375} lines on a phone. Shorten it to keep the banner compact.`;
  } else if (placement === 'HOME_CAROUSEL' && lines320 !== null && lines320 >= 4) {
    warning = `The title wraps to ${lines320} lines on the smallest phones. Shorten it to keep the banner compact.`;
  }
  return (
    <>
      <div
        aria-hidden
        inert
        className="pointer-events-none invisible absolute top-0 left-0 -z-10 overflow-hidden"
        style={{ width: 0, height: 0 }}
      >
        <div ref={at375} style={{ width: 375 }}>
          <Part placement={placement} banner={banner} layout="phone" />
        </div>
        <div ref={at320} style={{ width: 320 }}>
          <Part placement={placement} banner={banner} layout="phone" />
        </div>
      </div>
      {warning ? <FormAlert variant="warning">{warning}</FormAlert> : null}
    </>
  );
}

export function CampaignPreview({
  placement,
  banner,
  startsAt,
  endsAt,
  timeZone,
  lines,
}: {
  placement: CampaignPlacement | null;
  /** The form's values as the storefront part's data. */
  banner: CampaignBanner | null;
  startsAt: string | null;
  /** The earlier of the campaign's and its code's end (A108.5). */
  endsAt: string | null;
  timeZone: string;
  /** Info lines under the stage ("At the start this is slide 2 of 3 on Home…"). */
  lines: string[];
}) {
  const id = useId();
  const [width, setWidth] = useState<'phone' | 'desktop'>('phone');
  const [showAs, setShowAs] = useState<ShowAs>('start');
  const [full, setFull] = useState(false);
  const [desktopScale, setDesktopScale] = useState(0.37);
  const fullRef = useRef<HTMLButtonElement>(null);
  const hasSchedule = Boolean(endsAt);
  const fixedNow = fixedNowOf(showAs, startsAt, endsAt);
  const countdowns = placement === 'ANNOUNCEMENT_BAR' || placement === 'HOME_CAROUSEL';

  const stage = (layout: 'phone' | 'desktop') =>
    banner && placement ? (
      <ServerClockProvider
        serverNow={null}
        timeZone={timeZone}
        {...(fixedNow === undefined ? {} : { fixedNow })}
      >
        <Part placement={placement} banner={banner} layout={layout} countdown={hasSchedule} />
      </ServerClockProvider>
    ) : null;

  return (
    <aside
      aria-labelledby={`${id}-title`}
      className="rounded-2xl border border-neutral-6 bg-white p-4 md:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={`${id}-title`} className="text-body-3 font-semibold text-neutral-1">
          Preview
        </h2>
        <ToggleGroup
          type="single"
          aria-label="Preview width"
          value={width}
          onValueChange={(value) => {
            if (value === 'phone' || value === 'desktop') setWidth(value);
          }}
          className="rounded-lg border border-neutral-5 p-0.5"
        >
          <ToggleGroupItem value="phone" className="h-11 gap-2 px-3 text-body-5">
            <Smartphone className="size-4" aria-hidden />
            Phone (375)
          </ToggleGroupItem>
          <ToggleGroupItem value="desktop" className="h-11 gap-2 px-3 text-body-5">
            <Monitor className="size-4" aria-hidden />
            Desktop (1440)
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {countdowns ? (
        <div className="mt-3">
          <label htmlFor={`${id}-when`} className="block text-body-5 font-medium text-neutral-2">
            Show as at
          </label>
          <select
            id={`${id}-when`}
            value={showAs}
            disabled={!hasSchedule}
            aria-describedby={hasSchedule ? undefined : `${id}-when-hint`}
            onChange={(event) => {
              const next = SHOW_AS.find((item) => item.value === event.target.value);
              if (next) setShowAs(next.value);
            }}
            className="mt-1.5 h-11 w-full rounded-xl border border-input bg-white px-3 text-body-4 text-neutral-2 disabled:cursor-not-allowed disabled:border-neutral-6 disabled:bg-neutral-7 disabled:text-neutral-3 disabled:opacity-60 md:w-72"
          >
            {SHOW_AS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          {hasSchedule ? null : (
            <p id={`${id}-when-hint`} className="mt-1 text-body-5 text-neutral-3">
              Add a schedule to see the countdown.
            </p>
          )}
        </div>
      ) : null}
      <div className="relative mt-4 overflow-hidden rounded-xl bg-neutral-7 p-4">
        {banner && placement ? (
          <section
            aria-label={width === 'phone' ? 'Preview, phone width' : 'Preview, desktop width'}
          >
            <p className="sr-only">
              A picture of the banner as customers will see it. Its words are the words in the form.
            </p>
            <div inert aria-hidden>
              {width === 'phone' ? (
                <div className="mx-auto max-w-[375px]">
                  <Scaled width={375}>
                    <div className="overflow-hidden rounded-lg shadow-card">{stage('phone')}</div>
                  </Scaled>
                </div>
              ) : (
                <Scaled width={1440} onScale={setDesktopScale}>
                  {stage('desktop')}
                </Scaled>
              )}
            </div>
          </section>
        ) : (
          <p className="text-body-4 text-neutral-3">Choose where it shows to start.</p>
        )}
      </div>
      {banner && placement && width === 'desktop' ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-caption text-neutral-3">
            Desktop, 1440 px wide, shown at {Math.round(desktopScale * 100)}%
          </p>
          <Button
            ref={fullRef}
            type="button"
            variant="ghost"
            size="touch"
            onClick={() => setFull(true)}
          >
            <Maximize2 className="size-4" aria-hidden />
            See full width
          </Button>
        </div>
      ) : null}
      {banner && placement ? (
        <div className="mt-4 space-y-2">
          <LineChecks
            key={`${placement}|${banner.title}|${banner.subtitle ?? ''}|${banner.coupon?.code ?? ''}`}
            placement={placement}
            banner={banner}
          />
          {lines.map((line) => (
            <FormAlert key={line} variant="info">
              {line}
            </FormAlert>
          ))}
        </div>
      ) : null}
      <Dialog open={full} onOpenChange={setFull}>
        <DialogContent
          className="max-w-[calc(100vw-2rem)] bg-white p-4 sm:max-w-[calc(100vw-2rem)]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            fullRef.current?.focus();
          }}
        >
          <DialogTitle className="text-body-3 font-semibold text-neutral-1">
            Preview, desktop width
          </DialogTitle>
          <DialogDescription className="sr-only">
            The banner as customers on a 1440 px screen will see it.
          </DialogDescription>
          <div inert aria-hidden className="mt-2 overflow-hidden rounded-xl bg-neutral-7 p-2">
            <Scaled width={1440}>{stage('desktop')}</Scaled>
          </div>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
