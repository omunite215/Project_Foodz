import {
  Bike,
  ChefHat,
  CircleCheck,
  Eye,
  Flag,
  FlaskConical,
  Hourglass,
  Inbox,
  LifeBuoy,
  type LucideIcon,
  MailQuestionMark,
  PenLine,
  ShieldBan,
  ShieldCheck,
  ShieldOff,
  UserRound,
} from 'lucide-react';
import type { RoleKind, StatusKind, UserFlag } from '@/server/modules/users/schema';
import { flagsCountText, flagsSrText, keepNumberWithUnit } from '@/lib/admin/users-text';
import { cn } from '@/lib/utils';

/*
 * The user list's and account page's chips (F11 design 1.3): role chips stay neutral so only the
 * status chip carries colour (D4); flag tags carry a word, an icon and a border that keeps their
 * shape in forced colours (D23). Nothing is said by colour alone.
 */

const CHIP =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-body-5 font-medium whitespace-nowrap text-neutral-1';

const ROLE_ICONS: Record<RoleKind, LucideIcon> = {
  customer: UserRound,
  applicant: Inbox,
  'partner-approved': Bike,
  'partner-suspended': Bike,
  kitchen: ChefHat,
  support: LifeBuoy,
  'content-editor': PenLine,
  admin: ShieldCheck,
};

/** In a table cell a chip wraps inside its fill rather than run over the next column (design 1.4). */
const WRAP = 'h-auto min-h-7 max-w-full shrink py-1 whitespace-normal';

export function RoleChip({
  kind,
  words,
  wrap = false,
}: {
  kind: RoleKind;
  words: string;
  /** In a table cell: "Partner · Suspended" wraps rather than be cut (review S1). */
  wrap?: boolean;
}) {
  const Icon = ROLE_ICONS[kind];
  return (
    <span className={cn(CHIP, 'bg-neutral-7', wrap && WRAP)}>
      <Icon className="size-3.5 shrink-0 text-neutral-3" aria-hidden />
      {words}
    </span>
  );
}

const STATUS: Record<StatusKind, { box: string; icon: LucideIcon; mark: string }> = {
  active: { box: 'bg-brand-soft', icon: CircleCheck, mark: 'text-brand-strong' },
  unconfirmed: { box: 'bg-neutral-7', icon: MailQuestionMark, mark: 'text-neutral-3' },
  banned: { box: 'bg-tag-4-bg', icon: ShieldBan, mark: 'text-destructive' },
  pending: { box: 'bg-tag-6-bg', icon: Hourglass, mark: 'text-warning-strong' },
};

/** "Active", "Banned · ends in 12 min", "Ban starts after order 1073" (words from the server). */
export function AccountStatusChip({
  kind,
  words,
  spoken,
  wrap = false,
}: {
  kind: StatusKind;
  words: string;
  /** "Banned, ends in 12 minutes": read in place of the short form. */
  spoken?: string;
  /** In a table cell: a long status wraps inside its fill rather than overflow (design 1.4). */
  wrap?: boolean;
}) {
  const status = STATUS[kind];
  const Icon = status.icon;
  return (
    <span className={cn(CHIP, status.box, wrap && WRAP)}>
      <Icon className={cn('size-3.5 shrink-0', status.mark)} aria-hidden />
      {spoken && spoken !== words ? (
        <>
          <span aria-hidden>{keepNumberWithUnit(words)}</span>
          <span className="sr-only">{spoken}</span>
        </>
      ) : (
        keepNumberWithUnit(words)
      )}
    </span>
  );
}

const TAG =
  'inline-flex min-h-6 items-center gap-1 rounded-md border border-warning-strong bg-tag-6-bg px-2 py-0.5 text-caption font-medium text-neutral-1';

/** One flag as a tag: word, icon and border (A86.3). It wraps inside its border. */
export function FlagTag({ kind, words }: { kind: UserFlag; words: string }) {
  const Icon = kind === 'no-two-factor' ? ShieldOff : Flag;
  return (
    <span className={TAG}>
      <Icon className="size-3 shrink-0 text-warning-strong" aria-hidden />
      <span>{words}</span>
    </span>
  );
}

/** Every flag stacked (xl table, cards) or one "2 flags" chip (the lg table). */
export function FlagTags({
  flags,
  layout,
}: {
  flags: readonly { kind: UserFlag; words: string }[];
  layout: 'stacked' | 'wrap' | 'compact';
}) {
  if (flags.length === 0) return null;
  if (layout === 'compact') {
    return (
      <span className={TAG}>
        <Flag className="size-3 shrink-0 text-warning-strong" aria-hidden />
        <span aria-hidden>{flagsCountText(flags.length)}</span>
        <span className="sr-only">{flagsSrText(flags)}</span>
      </span>
    );
  }
  return (
    <ul
      className={cn(
        layout === 'stacked' ? 'flex flex-col items-start gap-1' : 'flex flex-wrap gap-1.5',
      )}
    >
      {flags.map((flag) => (
        <li key={flag.kind} className="flex">
          <FlagTag kind={flag.kind} words={flag.words} />
        </li>
      ))}
    </ul>
  );
}

const SMALL =
  'inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-neutral-7 px-2 text-caption font-medium text-neutral-1';

/** "Demo", "Sample" and "You" beside a name (design 1.3). */
export function AccountMarks({
  demo,
  sample,
  you,
}: {
  demo: boolean;
  sample: boolean;
  you: boolean;
}) {
  return (
    <>
      {demo ? (
        <span className={SMALL}>
          <Eye className="size-3 text-neutral-3" aria-hidden />
          Demo
        </span>
      ) : null}
      {sample ? (
        <span className={SMALL}>
          <FlaskConical className="size-3 text-neutral-3" aria-hidden />
          Sample
        </span>
      ) : null}
      {you ? <span className={SMALL}>You</span> : null}
    </>
  );
}
