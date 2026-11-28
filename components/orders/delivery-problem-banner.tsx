'use client';

import { Headset, Phone } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { announce } from '@/lib/announce';
import { useMotion } from '@/lib/motion';
import { telOf } from '@/lib/order-text';

/*
 * F11 6.5 (S6.2): the courier was signed out mid-delivery, so Foodz Kitchen finishes it. The
 * banner takes the map's, the courier's and the arrival row's place, never says why, never names
 * the courier, and is amber, never red (red on this page means a cancellation). It never takes
 * focus: she may be reading her code. Read once when it arrives while the page is open.
 */

export const PROBLEM_TITLE = "We're sorting out a problem with your delivery.";
export const PROBLEM_LINE = 'Foodz support will call you shortly.';

export function DeliveryProblemBanner({
  phone,
  animateIn,
}: {
  /** The store's phone as shown ("(617) 555-0142"). */
  phone: string;
  /** It arrived live (not in the server's HTML): crossfade in and read it once. */
  animateIn: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (animateIn) announce(`${PROBLEM_TITLE} ${PROBLEM_LINE}`);
  }, [animateIn]);
  useMotion(
    (motion) => {
      if (!ref.current || !animateIn || motion.reduced) return;
      motion.from(ref.current, { opacity: 0, duration: 0.2, ease: 'power2.out' });
    },
    { scope: ref },
  );
  return (
    <section
      ref={ref}
      aria-labelledby="problem-title"
      className="mt-4 rounded-2xl border border-l-4 border-neutral-6 border-l-warning-strong bg-white p-5"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-tag-6-bg"
        >
          <Headset className="size-5 text-warning-strong" />
        </span>
        <div>
          <h2 id="problem-title" className="text-body-3 font-semibold text-neutral-1">
            {PROBLEM_TITLE}
          </h2>
          <p className="mt-1 text-body-4 text-neutral-2">{PROBLEM_LINE}</p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button asChild variant="outline" size="touch" className="bg-white">
          <a href={`tel:${telOf(phone)}`} aria-label={`Call Foodz Kitchen, ${phone}`}>
            <Phone className="size-4" aria-hidden />
            Call Foodz Kitchen
          </a>
        </Button>
        <span className="text-body-4 text-neutral-1 tabular-nums">{phone}</span>
      </div>
    </section>
  );
}
