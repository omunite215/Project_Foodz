'use client';

import { CalendarClock, EyeOff, Layers, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import type { PlacementCard, PlacementsNow } from '@/server/modules/campaigns/schema';
import { useWash } from '@/components/admin/list-kit';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { campaignHref } from '@/lib/admin/promotions-url';
import { cn } from '@/lib/utils';
import { PLACEMENT_ICONS } from './chips';

/*
 * "On the site now" (F12 design 1.3, A103.2, A103.4): one card per placement with what a visitor
 * gets now, every live campaign that isn't showing and why, and the next to start. The minute
 * follows the server's clock; nothing here is announced.
 */

const LINE_ICONS: Record<
  PlacementCard['lines'][number]['kind'],
  { icon: LucideIcon; mark: string }
> = {
  outranked: { icon: Layers, mark: 'text-neutral-3' },
  hidden: { icon: EyeOff, mark: 'text-warning-strong' },
  next: { icon: CalendarClock, mark: 'text-tag-8' },
};

const TITLE_LINK =
  'text-body-4 font-medium text-neutral-1 underline-offset-4 [overflow-wrap:anywhere] hover:underline';

/** A number that moves each time `key` changes after the first render (0 until then). */
function useChangeStamp(key: string) {
  const [seen, setSeen] = useState(key);
  const [stamp, setStamp] = useState(0);
  if (key !== seen) {
    setSeen(key);
    setStamp(stamp + 1);
  }
  return stamp;
}

function Card({ card }: { card: PlacementCard }) {
  const Icon = PLACEMENT_ICONS[card.placement];
  const id = `now-${card.placement.toLowerCase()}`;
  const home = card.placement === 'HOME_CAROUSEL';
  // A card whose campaigns changed gets the rows' 600 ms wash (design, Motion); the minute alone
  // moving doesn't count.
  const ref = useRef<HTMLElement>(null);
  const stamp = useChangeStamp(
    JSON.stringify([card.shown, card.lines, card.countWords, card.nothingWords]),
  );
  useWash(ref, stamp);
  return (
    <article
      ref={ref}
      aria-labelledby={id}
      className="flex flex-col gap-4 rounded-2xl border border-neutral-6 bg-white p-5"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-neutral-7"
        >
          <Icon className="size-5 text-neutral-3" />
        </span>
        <div className="min-w-0">
          <h3 id={id} className="text-body-3 font-semibold text-neutral-1">
            {card.nameWords}
          </h3>
          <p className="text-caption text-neutral-3">{card.limitWords}</p>
        </div>
      </div>
      <div>
        {card.shown.length === 0 ? (
          <p className="text-body-4 text-neutral-3">
            {card.nothingWords ?? 'Nothing shows here now.'}
          </p>
        ) : home ? (
          <>
            {card.countWords ? (
              <p className="text-body-4 text-neutral-1">{card.countWords}</p>
            ) : null}
            <ol className="mt-2 list-decimal space-y-2 pl-5 marker:text-neutral-3">
              {card.shown.map((shown) => (
                <li key={shown.id}>
                  <Link href={campaignHref(shown.id)} className={TITLE_LINK}>
                    {shown.title}
                  </Link>
                  {shown.metaWords ? (
                    <p className="mt-0.5 text-body-5 text-neutral-3">{shown.metaWords}</p>
                  ) : null}
                </li>
              ))}
            </ol>
          </>
        ) : (
          card.shown.map((shown) => (
            <div key={shown.id}>
              <Link href={campaignHref(shown.id)} className={TITLE_LINK}>
                {shown.title}
              </Link>
              {shown.metaWords ? (
                <p className="mt-0.5 text-body-5 text-neutral-3">{shown.metaWords}</p>
              ) : null}
              {card.countWords ? (
                <p className="mt-0.5 text-body-5 text-neutral-3">{card.countWords}</p>
              ) : null}
            </div>
          ))
        )}
      </div>
      {card.lines.length > 0 ? (
        <ul className="space-y-2 border-t border-neutral-6 pt-3">
          {card.lines.map((line) => {
            const look = LINE_ICONS[line.kind];
            return (
              <li
                key={`${line.kind}-${line.campaignId}`}
                className="flex items-start gap-2 text-body-5 text-neutral-1 [overflow-wrap:anywhere]"
              >
                <look.icon className={cn('mt-0.5 size-4 shrink-0', look.mark)} aria-hidden />
                <span>
                  {line.title && line.words.startsWith(line.title) ? (
                    <>
                      <Link
                        href={campaignHref(line.campaignId)}
                        className="font-medium underline underline-offset-4"
                      >
                        {line.title}
                      </Link>
                      {line.words.slice(line.title.length)}
                    </>
                  ) : (
                    line.words
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </article>
  );
}

export function OnTheSiteNow({
  data,
  failed,
  loading,
  onRetry,
}: {
  data: PlacementsNow | null;
  failed: boolean;
  loading: boolean;
  onRetry: () => void;
}) {
  return (
    <section aria-labelledby="now-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="now-title" className="text-body-2 font-semibold text-neutral-1">
          On the site now
        </h2>
        {data ? <p className="text-body-5 text-neutral-3">{data.atWords}</p> : null}
      </div>
      {failed && !data ? (
        <FormAlert
          variant="error"
          className="mt-4"
          action={
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={onRetry}
            >
              Try again
            </Button>
          }
        >
          We couldn&apos;t check what the site shows. Try again.
        </FormAlert>
      ) : (
        <div className="mt-4 grid gap-4 xl:grid-cols-3" aria-busy={loading || undefined}>
          {data
            ? data.cards.map((card) => <Card key={card.placement} card={card} />)
            : Array.from({ length: 3 }, (_, index) => (
                <div
                  key={index}
                  aria-hidden
                  className="h-40 rounded-2xl bg-neutral-7 motion-safe:animate-skeleton"
                />
              ))}
        </div>
      )}
    </section>
  );
}
