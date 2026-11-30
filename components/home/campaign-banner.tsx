'use client';

import { TimerOff } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { CampaignBanner as Campaign } from '@/server/modules/menu/schema';
import { dishHref } from '@/server/modules/menu/urls';
import { DishPlate } from '@/components/dish/dish-plate';
import { OfferCountdown, useCrossfade } from '@/components/dish/offer-countdown';
import { FavoriteButton } from '@/components/favorites/favorite-button';
import { Button } from '@/components/ui/button';
import { formatPrice, splitByCode } from '@/lib/format';
import { isSitePath } from '@/lib/navigation';
import { codeEndedWords, hasEnded } from '@/lib/offer-time';
import { useServerClock, useStoreZone } from '@/lib/server-clock';
import { cn } from '@/lib/utils';
import { CopyCodeButton } from './copy-code-button';

/** The coupon code as real text: one tap selects all of it. */
export function CouponCode({ code }: { code: string }) {
  return (
    <span className="mx-0.5 inline-flex h-8 items-center rounded-md border border-dashed border-brand-strong bg-white px-2 align-middle font-semibold tracking-wider whitespace-nowrap text-neutral-1 select-all">
      {code}
    </span>
  );
}

/**
 * The subtitle with its code: a chip where it names the code, else "Code KBBQ5" after it. Once the
 * offer has ended the code is plain text and an added "Code KBBQ5" goes (design 8.5).
 */
function Subtitle({
  text,
  code,
  ended,
}: {
  text: string | null;
  code: string | null;
  ended: boolean;
}) {
  if (!code) return text;
  const parts = text ? splitByCode(text, code) : [];
  const hasCode = parts.some((part) => part.isCode);
  return (
    <>
      {parts.map((part) =>
        part.isCode && !ended ? <CouponCode key={part.start} code={part.text} /> : part.text,
      )}
      {hasCode || ended ? null : (
        <>
          {text ? ' ' : null}Code <CouponCode code={code} />
        </>
      )}
    </>
  );
}

/** "KBBQ5 ended at 9:00 pm, so it can't be used any more." where "Copy code" was. */
function CodeEndedLine({
  code,
  endsAt,
  now,
  focusHere,
}: {
  code: string;
  endsAt: string;
  now: number;
  focusHere: boolean;
}) {
  const zone = useStoreZone();
  const ref = useRef<HTMLParagraphElement>(null);
  useCrossfade(ref, true);
  // S9.3: focus on "Copy code" moves to the sentence, which is then read once.
  useEffect(() => {
    if (focusHere) ref.current?.focus();
  }, [focusHere]);
  return (
    <p
      ref={ref}
      tabIndex={-1}
      className="flex min-h-11 items-center gap-1.5 text-body-4 text-neutral-1 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
    >
      <TimerOff className="size-4 shrink-0 text-neutral-3" aria-hidden />
      {codeEndedWords(code, endsAt, zone, now)}
    </p>
  );
}

/** The banner's own picture (U12): its space is reserved; one that fails is left out. */
function Picture({
  picture,
  eager,
  withDishes,
}: {
  picture: { src: string; alt: string };
  eager: boolean;
  withDishes: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    // Uploaded or allowed-host pictures, already checked by the server.
    // oxlint-disable-next-line nextjs/no-img-element
    <img
      src={picture.src}
      alt={picture.alt}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={cn(
        'mt-6 aspect-video w-full rounded-xl bg-white/60 object-cover lg:mt-0 lg:rounded-2xl',
        !withDishes && 'lg:aspect-[4/3]',
      )}
    />
  );
}

/**
 * A running campaign on Home (F1 3.2, F12 design 8.2): what it is, its code (selectable and
 * copyable), a way to order, its picture and the dishes it covers. At its known end the
 * countdown reads "Offer ended" and "Copy code" becomes a sentence, in place; the title, button
 * and dishes stay (the food can still be ordered). `preview`: the builder's stage, where nothing
 * copies or navigates (its container is inert).
 */
export function CampaignBanner({
  campaign,
  headingLevel: Heading = 'h2',
  eagerPicture = true,
}: {
  campaign: Campaign;
  headingLevel?: 'h2' | 'h3';
  /** The first slide's picture loads at once; the others lazily. */
  eagerPicture?: boolean;
}) {
  const code = campaign.coupon?.code ?? null;
  const cta = campaign.cta && isSitePath(campaign.cta.href) ? campaign.cta : null;
  const now = useServerClock(campaign.endsAt);
  const ended = hasEnded(campaign.endsAt, now);
  // S9.3: whether focus is on "Copy code" when the offer ends.
  const [copyFocused, setCopyFocused] = useState(false);
  const picture = campaign.picture ?? (campaign.image ? { src: campaign.image, alt: '' } : null);
  const hasDishes = campaign.dishes.length > 0;

  const dishes = hasDishes ? (
    <ul
      className={cn(
        'grid grid-cols-2 gap-4 md:grid-cols-4 md:gap-6 lg:grid-cols-2 xl:grid-cols-4',
        picture ? 'mt-6' : 'mt-8 lg:mt-0',
      )}
    >
      {campaign.dishes.map((dish) => (
        <li key={dish.id} className="relative">
          <Link
            href={dishHref(dish.slug)}
            className="flex min-h-11 flex-col items-center gap-2 rounded-xl p-1 text-center outline-offset-2 hover:bg-white/60"
          >
            <DishPlate src={dish.image} sizes="120px" className="w-22 max-w-full md:w-24 xl:w-30" />
            <span className="sr-only">{`${dish.title}, ${formatPrice(dish.priceCents)}`}</span>
            <span
              aria-hidden
              className="line-clamp-2 text-body-5 font-medium text-neutral-1 md:text-body-4"
            >
              {dish.title}
            </span>
            <span aria-hidden className="text-body-5 font-semibold text-neutral-2 tabular-nums">
              {formatPrice(dish.priceCents)}
            </span>
          </Link>
          <FavoriteButton
            dish={{ id: dish.id, title: dish.title }}
            className="absolute -top-1 -right-1 z-10"
          />
        </li>
      ))}
    </ul>
  ) : null;

  return (
    <div className="w-full rounded-2xl bg-brand-soft p-6 md:rounded-3xl md:p-8 lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-center lg:gap-12 xl:p-12">
      <div>
        <OfferCountdown endsAt={campaign.endsAt} variant="white" endedChip />
        <Heading className="mt-4 font-heading text-h4 text-balance text-neutral-1 [overflow-wrap:anywhere] md:text-h3">
          {campaign.title}
        </Heading>
        <p className="mt-3 text-body-4 leading-loose text-neutral-2 [overflow-wrap:anywhere] md:text-body-2">
          <Subtitle text={campaign.subtitle} code={code} ended={ended} />
        </p>
        {cta || code ? (
          <div className="mt-6 flex flex-wrap items-start gap-3">
            {cta ? (
              <Button asChild size="touch" className="uppercase">
                {/* S4.5: the visible words first, then the offer it is for. */}
                <Link href={cta.href} aria-label={`${cta.label}, ${campaign.title}`}>
                  {cta.label}
                </Link>
              </Button>
            ) : null}
            {code ? (
              ended ? (
                <CodeEndedLine
                  code={code}
                  endsAt={campaign.endsAt}
                  now={now}
                  focusHere={copyFocused}
                />
              ) : (
                <div onFocus={() => setCopyFocused(true)} onBlur={() => setCopyFocused(false)}>
                  <CopyCodeButton code={code} />
                </div>
              )
            ) : null}
          </div>
        ) : null}
      </div>
      {/* Base and md: after the actions; lg: the right column (design 8.2). */}
      {picture ? (
        <div className="lg:self-start">
          <Picture picture={picture} eager={eagerPicture} withDishes={hasDishes} />
          {dishes}
        </div>
      ) : (
        dishes
      )}
    </div>
  );
}
