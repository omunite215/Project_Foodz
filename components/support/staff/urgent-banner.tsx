'use client';

import { Siren } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import type { SupportBadge } from '@/server/modules/support/schema';
import { Banner } from '@/components/admin/banners';
import { Button } from '@/components/ui/button';
import { announce } from '@/lib/announce';
import { audioContext, playChime } from '@/lib/board/sound';
import { readSwitch } from '@/lib/board/preferences';
import { urgentBannerRows } from '@/lib/admin/support-text';
import { isSitePath } from '@/lib/navigation';
import { useMinuteClock } from '@/lib/use-minute-clock';
import { useSupportBadge } from './use-support-badge';

/*
 * The urgent banner (F10 design 3.2): first in the banner stack on every SUPPORT and ADMIN page
 * while an urgent case waits for someone to take it. Assertive once; F7's chime once when the
 * board's sound is on; never pulses; leaves within 2 s of someone taking the case.
 */

export const URGENT_BANNER_ID = 'urgent-alert';

const caseHref = (caseId: string): Route => {
  const href = `/admin/support/${caseId}`;
  return isSitePath(href) ? href : '/admin/support';
};

/** "just now" under a minute, then "2 min ago" (refreshed each minute, never re-announced). */
export function agoWords(at: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ago`;
}

const NO_URGENT: SupportBadge['urgent'] = [];

export function UrgentCaseBanner() {
  const badge = useSupportBadge();
  const now = useMinuteClock();
  const urgent = badge?.urgent ?? NO_URGENT;
  const heard = useRef(new Set<string>());

  // Only a case not heard before speaks or chimes, so a fresh read of the same cases is quiet.
  useEffect(() => {
    const fresh = urgent.filter((item) => !heard.current.has(item.caseId));
    if (fresh.length === 0) return;
    for (const item of fresh) heard.current.add(item.caseId);
    announce(urgent.length === 1 && urgent[0] ? urgent[0].words : `${urgent.length} urgent cases`, {
      assertive: true,
    });
    if (readSwitch('sound')) {
      const context = audioContext();
      if (context) playChime(context);
    }
  }, [urgent]);

  if (urgent.length === 0) return null;
  const { shown, more } = urgentBannerRows(urgent);
  const first = shown[0];
  if (urgent.length === 1 && first) {
    return (
      <div id={URGENT_BANNER_ID} tabIndex={-1} className="focus:outline-none">
        <Banner
          variant="error"
          icon={Siren}
          announceOnShow={false}
          action={
            <Button asChild variant="outline" size="kitchen" className="bg-white text-button-2">
              <Link href={caseHref(first.caseId)} aria-label={`Open case: ${first.words}`}>
                Open
              </Link>
            </Button>
          }
        >
          {first.words} · {agoWords(first.at, now)}
        </Banner>
      </div>
    );
  }
  return (
    <div id={URGENT_BANNER_ID} tabIndex={-1} className="focus:outline-none">
      <Banner variant="error" icon={Siren} announceOnShow={false}>
        <p className="font-semibold">{urgent.length} urgent cases</p>
        <ul className="mt-1 space-y-1 text-body-5">
          {shown.map((item) => (
            <li key={item.caseId}>
              <Link
                href={caseHref(item.caseId)}
                className="inline-flex min-h-11 items-center underline underline-offset-4"
              >
                {item.words} · {agoWords(item.at, now)}
              </Link>
            </li>
          ))}
          {more > 0 ? (
            <li>
              <Link
                href="/admin/support"
                className="inline-flex min-h-11 items-center underline underline-offset-4"
              >
                and {more} more
              </Link>
            </li>
          ) : null}
        </ul>
      </Banner>
    </div>
  );
}

/** "Skip to urgent alert" (design 3.2): the first skip link, only while the banner shows. */
export function UrgentSkipLink() {
  const badge = useSupportBadge();
  if (!badge || badge.urgent.length === 0) return null;
  return (
    <a
      href={`#${URGENT_BANNER_ID}`}
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:h-12 focus:items-center focus:rounded-lg focus:bg-neutral-1 focus:px-4 focus:text-button-1 focus:font-medium focus:text-neutral-8"
    >
      Skip to urgent alert
    </a>
  );
}
