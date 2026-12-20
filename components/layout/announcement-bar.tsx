'use client';

import { TimerOff, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { gsap } from 'gsap';
import { useCrossfade } from '@/components/dish/offer-countdown';
import { Button } from '@/components/ui/button';
import { closeBar } from '@/lib/closed-bars';
import { splitByCode } from '@/lib/format';
import { prefersReducedMotion } from '@/lib/motion';
import { barEndedWords, hasEnded } from '@/lib/offer-time';
import { useServerClock, useStoreZone } from '@/lib/server-clock';
import { cn } from '@/lib/utils';
import { PageContainer } from './page-container';
import { ANNOUNCEMENT_COOKIE } from './announcement';

export interface AnnouncementBarProps {
  campaignId: string;
  title: string;
  subtitle: string | null;
  code: string | null;
  /** The earlier of the campaign's and its code's end: the bar ends in place then (S3.3). */
  endsAt?: string | null;
  /** The builder's preview: closing does nothing and nothing is written. */
  preview?: boolean;
  /** The builder's preview draws one width whatever the screen (its stage isn't the viewport). */
  layout?: 'phone' | 'desktop';
}

function CodeChip({ code, live }: { code: string; live: boolean }) {
  return (
    <span
      className={cn(
        'font-semibold tracking-wider whitespace-nowrap',
        live ? 'text-brand select-all' : 'text-neutral-8',
      )}
    >
      {code}
    </span>
  );
}

/** A line with its code: the code is a chip where the line names it, else " Code THAI20" follows. */
function WithCode({ text, code }: { text: string; code: string | null }) {
  if (!code) return text;
  const parts = splitByCode(text, code);
  const named = parts.some((part) => part.isCode);
  return (
    <>
      {parts.map((part) =>
        part.isCode ? <CodeChip key={part.start} code={part.text} live /> : part.text,
      )}
      {named ? null : (
        <>
          {' '}
          Code <CodeChip code={code} live />
        </>
      )}
    </>
  );
}

/** The visitor's closed bars this visit (a session cookie of ids, newest 20). */
function rememberClosed(campaignId: string) {
  const current = document.cookie
    .split('; ')
    .find((part) => part.startsWith(`${ANNOUNCEMENT_COOKIE}=`))
    ?.slice(ANNOUNCEMENT_COOKIE.length + 1);
  const value = closeBar(current ? decodeURIComponent(current) : null, campaignId);
  const secure = window.location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `${ANNOUNCEMENT_COOKIE}=${encodeURIComponent(value)}; path=/; samesite=lax${secure}`;
}

/**
 * The site-wide offer strip (F1 1.2, F12 design 8.1). Rendered on the server with the page, so it
 * never pushes content down after load. Phones show the subtitle with its code (U16); wider
 * screens the title and the subtitle. Nothing is clamped and the code never splits. At its known
 * end it reads "Thai Friday flash ended at 9:00 pm." at the same height (U14). Closing it keeps
 * it closed for the visit, along with any other bar closed before.
 */
export function AnnouncementBar({
  campaignId,
  title,
  subtitle,
  code,
  endsAt = null,
  preview = false,
  layout,
}: AnnouncementBarProps) {
  const [open, setOpen] = useState(true);
  const barRef = useRef<HTMLElement>(null);
  const lineRef = useRef<HTMLParagraphElement>(null);
  const liveHeight = useRef<number | null>(null);
  const now = useServerClock(endsAt);
  const zone = useStoreZone();
  const ended = hasEnded(endsAt, now);
  useCrossfade(lineRef, ended);

  // Its live height becomes its least height once it ends, so nothing below it moves (8.5).
  const [lockedHeight, setLockedHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!ended && barRef.current) liveHeight.current = barRef.current.offsetHeight;
  });
  useLayoutEffect(() => {
    if (ended && liveHeight.current) setLockedHeight(liveHeight.current);
  }, [ended]);

  if (!open) return null;

  const close = () => {
    if (preview) return;
    rememberClosed(campaignId);
    // Focus would otherwise fall back to the top of the page.
    document.querySelector<HTMLElement>('header a')?.focus();
    const bar = barRef.current;
    if (!bar || prefersReducedMotion()) {
      setOpen(false);
      return;
    }
    gsap.to(bar, {
      opacity: 0,
      duration: 0.16,
      ease: 'power2.in',
      onComplete: () => setOpen(false),
    });
  };

  const phoneLine = subtitle ?? title;
  const desktopLine = subtitle ? (
    <>
      {title}
      {' · '}
      <WithCode text={subtitle} code={code} />
    </>
  ) : (
    <WithCode text={title} code={code} />
  );
  const Frame = layout ? 'div' : PageContainer;
  return (
    <section
      ref={barRef}
      aria-label="Announcement"
      className="bg-neutral-1 text-neutral-8"
      style={ended && lockedHeight ? { minHeight: lockedHeight } : undefined}
    >
      <Frame
        className={cn(
          'flex min-h-10 items-center gap-2 py-2',
          layout === 'phone' && 'px-6',
          layout === 'desktop' && 'mx-auto w-full max-w-[1440px] px-[72px]',
        )}
      >
        {ended && endsAt ? (
          <p
            ref={lineRef}
            className={cn(
              'flex flex-1 items-center gap-2 text-body-5',
              layout === 'desktop' ? 'justify-center' : !layout && 'md:justify-center',
            )}
          >
            <TimerOff className="size-4 shrink-0 text-neutral-5" aria-hidden />
            {barEndedWords(title, endsAt, zone, now)}
          </p>
        ) : (
          <p
            ref={lineRef}
            data-bar-line=""
            className={cn(
              'flex-1 text-body-5',
              layout === 'desktop' ? 'text-center' : !layout && 'md:text-center',
            )}
          >
            {layout === 'phone' ? (
              <WithCode text={phoneLine} code={code} />
            ) : layout === 'desktop' ? (
              desktopLine
            ) : (
              <>
                <span className="md:hidden">
                  <WithCode text={phoneLine} code={code} />
                </span>
                <span className="hidden md:inline">{desktopLine}</span>
              </>
            )}
          </p>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-touch"
          aria-label="Close announcement"
          onClick={close}
          className="shrink-0 text-neutral-8 hover:bg-neutral-2 hover:text-neutral-8 focus-visible:outline-neutral-8"
        >
          <X className="size-5" aria-hidden />
        </Button>
      </Frame>
    </section>
  );
}
