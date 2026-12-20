import {
  Ban,
  Copyright,
  EyeOff,
  FilePenLine,
  Hourglass,
  ImageOff,
  type LucideIcon,
  Star,
  UserPen,
  UtensilsCrossed,
} from 'lucide-react';
import type {
  DishFlag,
  DishFlagKind,
  DishState,
  HiddenView,
  SoldOutView,
} from '@/server/modules/dishes/schema';
import { PlaceholderPlate } from '@/components/dish/dish-plate';
import { cn } from '@/lib/utils';

/*
 * The menu admin's chips (F12.5 design 1.4): a word and an icon on a fill, never a colour alone,
 * with a transparent border for forced colours. Every word beside them comes from the server.
 */

const CHIP =
  'inline-flex h-auto min-h-7 max-w-full shrink-0 items-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-body-5 font-medium whitespace-normal text-neutral-1';

const STATE: Record<DishState, { label: string; box: string; icon: LucideIcon; mark: string }> = {
  on: {
    label: 'On the menu',
    box: 'bg-brand-soft',
    icon: UtensilsCrossed,
    mark: 'text-brand-strong',
  },
  hidden: { label: 'Hidden', box: 'bg-neutral-7', icon: EyeOff, mark: 'text-neutral-3' },
  draft: { label: 'Draft', box: 'bg-neutral-7', icon: FilePenLine, mark: 'text-neutral-3' },
};

export function DishStateChip({ state }: { state: DishState }) {
  const look = STATE[state];
  const Icon = look.icon;
  return (
    <span className={cn(CHIP, look.box)}>
      <Icon className={cn('size-3.5 shrink-0', look.mark)} aria-hidden />
      {look.label}
    </span>
  );
}

export function SoldOutChip() {
  return (
    <span className={cn(CHIP, 'bg-tag-4-bg')}>
      <Ban className="size-3.5 shrink-0 text-destructive" aria-hidden />
      Sold out
    </span>
  );
}

export function CoverChip() {
  return (
    <span className={cn(CHIP, 'bg-brand-soft')}>
      <Star className="size-3.5 shrink-0 text-brand-strong" aria-hidden />
      Cover
    </span>
  );
}

/** "since 6:10 pm · Alex Kim (Kitchen)" from the server's full words. */
const sinceOf = (words: string, lead: string) =>
  words.startsWith(lead) ? `since${words.slice(lead.length)}` : words;

/**
 * A row's state (design 1.4): the chips with their words, read as one phrase (`spoken`). An old
 * sold-out mark is said by its flag line instead of the words beside the chip.
 */
export function DishStateLines({
  state,
  soldOut,
  hidden,
  spoken,
  className,
}: {
  state: DishState;
  soldOut: SoldOutView | null;
  hidden: HiddenView | null;
  spoken: string;
  className?: string;
}) {
  return (
    <div className={cn('space-y-1', className)}>
      <span className="sr-only">{spoken}</span>
      <div aria-hidden className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <DishStateChip state={state} />
        {state === 'on' && soldOut ? <SoldOutChip /> : null}
        {state === 'hidden' && hidden ? (
          <span className="text-body-5 text-neutral-1 [overflow-wrap:anywhere]">
            {sinceOf(hidden.words, 'Hidden since')}
          </span>
        ) : state === 'draft' ? (
          <span className="text-body-5 text-neutral-1">never on the menu</span>
        ) : state === 'on' && soldOut && !soldOut.beforeToday ? (
          <span className="text-body-5 text-neutral-1 [overflow-wrap:anywhere]">
            {sinceOf(soldOut.words, 'Sold out since')}
          </span>
        ) : null}
      </div>
      {state === 'hidden' && soldOut ? (
        <div aria-hidden className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <SoldOutChip />
          <span className="text-body-5 text-neutral-1 [overflow-wrap:anywhere]">
            {sinceOf(soldOut.words, 'Sold out since')}
          </span>
        </div>
      ) : null}
    </div>
  );
}

const FLAG_ICONS: Record<DishFlagKind, LucideIcon> = {
  noPhoto: ImageOff,
  creditMissing: Copyright,
  creditMissingNew: Copyright,
  oldSoldOut: Hourglass,
};

/** Flags (A121.3): short words in the table with the sentence for screen readers; sentences elsewhere. */
export function FlagLines({
  flags,
  short = false,
  only,
  className,
}: {
  flags: readonly DishFlag[];
  short?: boolean;
  only?: readonly DishFlagKind[];
  className?: string;
}) {
  const shown = only ? flags.filter((flag) => only.includes(flag.kind)) : flags;
  if (shown.length === 0) return null;
  return (
    <ul className={cn('space-y-1', className)}>
      {shown.map((flag) => {
        const Icon = FLAG_ICONS[flag.kind];
        return (
          <li
            key={`${flag.kind}-${flag.words}`}
            className="flex items-start gap-1.5 text-body-5 text-neutral-1"
          >
            <Icon
              className={cn('mt-0.5 shrink-0 text-warning-strong', short ? 'size-3.5' : 'size-4')}
              aria-hidden
            />
            {short ? (
              <>
                <span aria-hidden>{flag.short}</span>
                <span className="sr-only">{flag.words}</span>
              </>
            ) : (
              <span className="[overflow-wrap:anywhere]">{flag.words}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** "Changed by Taylor Brooks just now" for a minute after someone else's change (A121.4). */
export function ChangedJustNow({ byName }: { byName: string }) {
  return (
    <p className="mt-1 flex items-center gap-1.5 text-body-5 text-neutral-1">
      <UserPen className="size-3.5 shrink-0 text-neutral-3" aria-hidden />
      Changed by {byName} just now
    </p>
  );
}

/**
 * A dish photo on its plate. Photos come from storage (public cut-outs, or a 5-minute private
 * preview), so they are drawn as they are, never through the image optimizer. Decorative: the
 * dish's name is always beside it.
 */
export function PhotoPlate({ src, className }: { src: string | null; className?: string }) {
  if (!src) return <PlaceholderPlate className={className} />;
  return (
    <span
      aria-hidden
      className={cn(
        'relative block aspect-square shrink-0 overflow-hidden rounded-full bg-white shadow-card ring-1 ring-neutral-6',
        className,
      )}
    >
      {/* oxlint-disable-next-line nextjs/no-img-element */}
      <img
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        loading="lazy"
        className="absolute inset-[6%] size-[88%] object-contain"
      />
    </span>
  );
}
