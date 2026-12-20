'use client';

import { Flame, TimerOff } from 'lucide-react';
import { useRef } from 'react';
import { offerTimeLeft } from '@/lib/format';
import { dishOfferEndedWords, hasEnded } from '@/lib/offer-time';
import { useServerClock, useStoreZone } from '@/lib/server-clock';
import { useCrossfade } from './offer-countdown';

/**
 * The dish page's offer (F3 S4.12, design 3.3): the F1 countdown look grown to name what ends,
 * "KBBQ5 · $5 off Korean dishes over $25 · Ends in 29 days". On the server's clock, updated on the
 * minute, never a live region; it wraps rather than truncating. At its end it reads "KBBQ5 ended
 * at 9:00 pm." in the "Offer ended" look, in the same place (F12 design 8.5).
 */
export function OfferBadge({
  code,
  description,
  endsAt,
}: {
  code: string;
  description: string | null;
  endsAt: string;
}) {
  const now = useServerClock(endsAt);
  const zone = useStoreZone();
  const ref = useRef<HTMLParagraphElement>(null);
  const ended = hasEnded(endsAt, now);
  useCrossfade(ref, ended);
  const left = offerTimeLeft(endsAt, now);
  if (ended) {
    return (
      <p
        ref={ref}
        className="inline-flex min-h-8 max-w-full items-start gap-1.5 rounded-md border border-neutral-4 bg-white px-2 py-1 text-body-5 font-semibold text-neutral-1 xl:text-body-4"
      >
        <TimerOff className="mt-0.5 size-4 shrink-0 text-neutral-3 xl:size-5" aria-hidden />
        <span>{dishOfferEndedWords(code, endsAt, zone, now)}</span>
      </p>
    );
  }
  if (!left) return null;
  const spoken = [`Offer: ${code}`, description, left.replace(/^Ends/, 'ends')]
    .filter(Boolean)
    .join(', ');

  return (
    <p
      ref={ref}
      className="inline-flex min-h-8 max-w-full items-start gap-1.5 rounded-md border border-brand-strong bg-white px-2 py-1 text-body-5 font-semibold text-brand-strong xl:text-body-4"
    >
      {/* Beside the first line, with the text wrapping next to it (never alone on a line). */}
      <Flame className="mt-0.5 size-4 shrink-0 xl:size-5" aria-hidden />
      {/* The server's and the browser's clocks can straddle a minute. */}
      <span aria-hidden suppressHydrationWarning>
        <span className="tracking-wider">{code}</span>
        {description ? ` · ${description}` : ''} · {left}
      </span>
      <span className="sr-only" suppressHydrationWarning>
        {spoken}
      </span>
    </p>
  );
}
