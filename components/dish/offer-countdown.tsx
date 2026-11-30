'use client';

import { Flame, TimerOff } from 'lucide-react';
import { useRef } from 'react';
import { offerTimeLeft } from '@/lib/format';
import { useMotion } from '@/lib/motion';
import { hasEnded } from '@/lib/offer-time';
import { useServerClock } from '@/lib/server-clock';
import { cn } from '@/lib/utils';

/**
 * Time left on a running offer, from its real end and the server's clock (F12 design 8.4):
 * "Ends in 29 days". Updated on the minute and at the end itself, never a live region, so screen
 * readers hear it only when they reach it. At the end it either goes (dish cards) or, with
 * `endedChip`, becomes "Offer ended" in the same space (the Home banner, design 8.5).
 */
export function OfferCountdown({
  endsAt,
  variant = 'outline',
  size = 'responsive',
  endedChip = false,
  className,
}: {
  endsAt: string;
  /** `outline` on white; `white` on tinted panels such as the campaign banner. */
  variant?: 'outline' | 'white';
  /** `responsive` grows at `xl` (cards, banners); `compact` keeps the small size (the cart). */
  size?: 'responsive' | 'compact';
  /** Keep the space at the end with "Offer ended" instead of going. */
  endedChip?: boolean;
  className?: string;
}) {
  const now = useServerClock(endsAt);
  const ended = hasEnded(endsAt, now);
  const text = offerTimeLeft(endsAt, now);
  const ref = useRef<HTMLParagraphElement>(null);
  useCrossfade(ref, ended);
  const compact = size === 'compact';
  if (ended && endedChip) {
    return (
      <p
        ref={ref}
        className={cn(
          'inline-flex shrink-0 items-center gap-1.5 rounded-md border border-neutral-4 bg-white px-2 text-body-5 font-semibold whitespace-nowrap text-neutral-1',
          compact ? 'h-7' : 'h-8 xl:text-body-4',
          className,
        )}
      >
        <TimerOff className={cn('size-4 text-neutral-3', !compact && 'xl:size-5')} aria-hidden />
        Offer ended
      </p>
    );
  }
  if (!text) return null;

  return (
    <p
      ref={ref}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-md border bg-white px-2 text-body-5 font-semibold whitespace-nowrap text-brand-strong',
        compact ? 'h-7' : 'h-8 xl:text-body-4',
        variant === 'outline' ? 'border-brand-strong' : 'border-white',
        className,
      )}
    >
      <Flame className={cn('size-4', !compact && 'xl:size-5')} aria-hidden />
      <span className="sr-only">Offer </span>
      {/* The server's and the browser's clocks can straddle a minute. */}
      <span suppressHydrationWarning>{text}</span>
    </p>
  );
}

/** The ended parts fade in over 150 ms; under reduced motion they swap (design 8.5). */
export function useCrossfade(ref: React.RefObject<HTMLElement | null>, ended: boolean) {
  const was = useRef(ended);
  useMotion(
    (motion) => {
      const changed = was.current !== ended;
      was.current = ended;
      if (!changed || !ended || !ref.current || motion.reduced) return;
      motion.fromTo(ref.current, { opacity: 0 }, { opacity: 1, duration: 0.15, ease: 'none' });
    },
    { scope: ref, dependencies: [ended] },
  );
}
