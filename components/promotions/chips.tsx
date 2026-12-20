import {
  CalendarClock,
  Check,
  CircleCheck,
  CirclePause,
  CircleStop,
  Clock,
  Eye,
  EyeOff,
  FilePenLine,
  GalleryHorizontal,
  Hourglass,
  ImageOff,
  Layers,
  Link2Off,
  type LucideIcon,
  PanelTop,
  PowerOff,
  Radio,
  Rows3,
  ShieldCheck,
  TicketX,
  Undo2,
  UserRoundCheck,
} from 'lucide-react';
import type {
  CampaignPlacement,
  CampaignRow,
  CampaignStatus,
  ShowingLine as ShowingLineData,
} from '@/server/modules/campaigns/schema';
import type { CouponStatus, StoreCreditRow, UseStatus } from '@/server/modules/coupons/schema';
import { cn } from '@/lib/utils';

/*
 * F12's chips (design 1.4, 5.3, 6.6, 6.7), in F11's look: a word and an icon on a fill, never a
 * colour alone; in a table cell a chip wraps inside its fill rather than run into the next column.
 * Every word comes from the server.
 */

const CHIP =
  'inline-flex h-auto min-h-7 max-w-full shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-body-5 font-medium whitespace-normal text-neutral-1';

const CAMPAIGN_STATUS: Record<
  CampaignStatus,
  { label: string; box: string; icon: LucideIcon; mark: string }
> = {
  live: { label: 'Live', box: 'bg-brand-soft', icon: Radio, mark: 'text-brand-strong' },
  scheduled: { label: 'Scheduled', box: 'bg-tag-8-bg', icon: CalendarClock, mark: 'text-tag-8' },
  paused: { label: 'Paused', box: 'bg-tag-6-bg', icon: CirclePause, mark: 'text-warning-strong' },
  draft: { label: 'Draft', box: 'bg-neutral-7', icon: FilePenLine, mark: 'text-neutral-3' },
  ended: { label: 'Ended', box: 'bg-neutral-7', icon: CircleStop, mark: 'text-neutral-3' },
};

export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  live: 'Live',
  scheduled: 'Scheduled',
  paused: 'Paused',
  draft: 'Draft',
  ended: 'Ended',
};

export function CampaignStatusChip({ status }: { status: CampaignStatus }) {
  const look = CAMPAIGN_STATUS[status];
  const Icon = look.icon;
  return (
    <span className={cn(CHIP, look.box)}>
      <Icon className={cn('size-3.5 shrink-0', look.mark)} aria-hidden />
      {look.label}
    </span>
  );
}

/** The chip and its words, read as one phrase: "Live, ends in 30 days" (A103.3). */
export function CampaignStatus({
  status,
  words,
  spoken,
  className,
}: {
  status: CampaignStatus;
  words: string;
  spoken?: string;
  className?: string;
}) {
  const shown = words && words !== CAMPAIGN_STATUS_LABELS[status];
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1', className)}>
      <span aria-hidden={spoken ? true : undefined} className="contents">
        <CampaignStatusChip status={status} />
        {shown ? <span className="text-body-5 text-neutral-1">{words}</span> : null}
      </span>
      {spoken ? <span className="sr-only">{spoken}</span> : null}
    </span>
  );
}

export const PLACEMENT_ICONS: Record<CampaignPlacement, LucideIcon> = {
  ANNOUNCEMENT_BAR: PanelTop,
  HOME_CAROUSEL: GalleryHorizontal,
  MENU_TOP: Rows3,
};

export const placementIcon = (placement: CampaignPlacement) => PLACEMENT_ICONS[placement];

export function PlacementChip({
  placement,
  words,
}: {
  placement: CampaignPlacement;
  words: string;
}) {
  const Icon = PLACEMENT_ICONS[placement];
  return (
    <span className={cn(CHIP, 'bg-neutral-7')}>
      <Icon className="size-3.5 shrink-0 text-neutral-3" aria-hidden />
      {words}
    </span>
  );
}

/**
 * A live campaign's second line (design 1.4): "On the site", or the "Hidden" (dashed) or "Not
 * showing" chip with its reason after it, so "Live" never lies.
 */
export function ShowingLine({
  showing,
  className,
}: {
  showing: ShowingLineData | null;
  className?: string;
}) {
  if (!showing) return null;
  if (showing.kind === 'shown') {
    return (
      <p className={cn('flex items-start gap-1.5 text-body-5 text-neutral-1', className)}>
        <Eye className="mt-0.5 size-3.5 shrink-0 text-brand-strong" aria-hidden />
        On the site
      </p>
    );
  }
  const hidden = showing.kind === 'hidden';
  const Icon = hidden ? EyeOff : Layers;
  return (
    <p
      className={cn(
        'flex flex-wrap items-center gap-x-2 gap-y-1 text-body-5 text-neutral-1 [overflow-wrap:anywhere]',
        className,
      )}
    >
      <span
        className={cn(
          CHIP,
          hidden ? 'border border-dashed border-warning-strong bg-white' : 'bg-neutral-7',
        )}
      >
        <Icon
          className={cn('size-3.5 shrink-0', hidden ? 'text-warning-strong' : 'text-neutral-3')}
          aria-hidden
        />
        {hidden ? 'Hidden' : 'Not showing'}
      </span>
      <span className="sr-only">: </span>
      <span className="min-w-0">{showing.words}</span>
    </p>
  );
}

/** "Picture hidden: …" · "Button hidden: …" (A105.5). */
export function PartHiddenLines({
  parts,
  className,
}: {
  parts: CampaignRow['partHidden'];
  className?: string;
}) {
  if (parts.length === 0) return null;
  return (
    <ul className={cn('space-y-1', className)}>
      {parts.map((part) => {
        const Icon = part.kind === 'picture' ? ImageOff : Link2Off;
        return (
          <li key={part.kind} className="flex items-start gap-1.5 text-body-5 text-neutral-1">
            <Icon className="mt-0.5 size-3.5 shrink-0 text-warning-strong" aria-hidden />
            {part.words}
          </li>
        );
      })}
    </ul>
  );
}

// ------------------------------------------------------------------ coupons

const COUPON_STATUS: Record<
  CouponStatus,
  { label: string; box: string; icon: LucideIcon; mark: string }
> = {
  on: { label: 'On', box: 'bg-brand-soft', icon: CircleCheck, mark: 'text-brand-strong' },
  scheduled: { label: 'Scheduled', box: 'bg-tag-8-bg', icon: CalendarClock, mark: 'text-tag-8' },
  off: { label: 'Off', box: 'bg-neutral-7', icon: PowerOff, mark: 'text-neutral-3' },
  ended: { label: 'Ended', box: 'bg-neutral-7', icon: CircleStop, mark: 'text-neutral-3' },
  'used-up': { label: 'Used up', box: 'bg-neutral-7', icon: TicketX, mark: 'text-neutral-3' },
};

export function CouponStatusChip({ status }: { status: CouponStatus }) {
  const look = COUPON_STATUS[status];
  const Icon = look.icon;
  return (
    <span className={cn(CHIP, look.box)}>
      <Icon className={cn('size-3.5 shrink-0', look.mark)} aria-hidden />
      {look.label}
    </span>
  );
}

/** "On · ends Sun, Jan 3, 2027", spoken "On, ends Sunday, January 3, 2027". */
export function CouponStatus({
  status,
  words,
  spoken,
  className,
}: {
  status: CouponStatus;
  words: string;
  spoken?: string;
  className?: string;
}) {
  const shown = words && words !== COUPON_STATUS[status].label;
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1', className)}>
      <span aria-hidden={spoken ? true : undefined} className="contents">
        <CouponStatusChip status={status} />
        {shown ? <span className="text-body-5 text-neutral-1">{words}</span> : null}
      </span>
      {spoken ? <span className="sr-only">{spoken}</span> : null}
    </span>
  );
}

/** "First order only": a coupon's who, a neutral chip in tables and on its page (design 5.3). */
export function FirstOrderOnlyChip() {
  return (
    <span className={cn(CHIP, 'bg-neutral-7')}>
      <UserRoundCheck className="size-3.5 shrink-0 text-neutral-3" aria-hidden />
      First order only
    </span>
  );
}

/** "First order": a use's tag in Uses, the blue one (design 0, 6.6). */
export function FirstOrderTag() {
  return (
    <span className={cn(CHIP, 'bg-tag-3-bg')}>
      <UserRoundCheck className="size-3.5 shrink-0 text-tag-3" aria-hidden />
      First order
    </span>
  );
}

const USE_STATUS: Record<
  'used' | 'on-hold' | 'given-back',
  { box: string; icon: LucideIcon; mark: string }
> = {
  used: { box: 'bg-brand-soft', icon: CircleCheck, mark: 'text-brand-strong' },
  'on-hold': { box: 'bg-tag-6-bg', icon: Hourglass, mark: 'text-warning-strong' },
  'given-back': { box: 'bg-neutral-7', icon: Undo2, mark: 'text-neutral-3' },
};

/** "Used" · "On hold · unpaid order 1092" · "Given back · order cancelled" (words from the server). */
export function UseStatusChip({ status, words }: { status: UseStatus; words: string }) {
  const kind = status === 'used' ? 'used' : status === 'on-hold' ? 'on-hold' : 'given-back';
  const look = USE_STATUS[kind];
  const Icon = look.icon;
  return (
    <span className={cn(CHIP, look.box)}>
      <Icon className={cn('size-3.5 shrink-0', look.mark)} aria-hidden />
      {words}
    </span>
  );
}

const CREDIT_STATUS: Partial<
  Record<StoreCreditRow['status'], { box: string; icon: LucideIcon; mark: string }>
> = {
  available: { box: 'bg-brand-soft', icon: Check, mark: 'text-brand-strong' },
  'on-hold': { box: 'bg-tag-6-bg', icon: Clock, mark: 'text-warning-strong' },
};

/**
 * A store credit's status (design 5.7): "Available" and "On hold for order 1061" as chips, the
 * rest ("Used on order 1052", "Expired Nov 19", "Removed · Given by mistake") as words.
 */
export function CreditStatus({
  status,
  words,
}: {
  status: StoreCreditRow['status'];
  words: string;
}) {
  const look = CREDIT_STATUS[status];
  if (!look) return <span className="text-body-5 text-neutral-1">{words}</span>;
  const Icon = look.icon;
  return (
    <span className={cn(CHIP, look.box)}>
      <Icon className={cn('size-3.5 shrink-0', look.mark)} aria-hidden />
      {words}
    </span>
  );
}

/** "Code checked" on a coupon history entry (design 6.7). */
export function CodeCheckedChip() {
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-md bg-neutral-7 px-2 text-caption font-medium text-neutral-1">
      <ShieldCheck className="size-3 text-neutral-3" aria-hidden />
      Code checked
    </span>
  );
}
