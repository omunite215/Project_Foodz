import {
  AlarmClock,
  CircleAlert,
  Clock,
  Hourglass,
  MessageCircleQuestion,
  PauseCircle,
  TriangleAlert,
} from 'lucide-react';
import type { DueView } from '@/server/modules/support/schema';
import { dueParts } from '@/lib/admin/support-text';
import { cn } from '@/lib/utils';

/*
 * The due timer (F10 design 0): the server's words in F5's TimeBlock look, with an icon shape
 * and an edge colour per tone, so a state is never told by colour alone. Never a live region.
 */

const TONES: Record<DueView['tone'], { bg: string; icon: typeof Clock; iconClass: string }> = {
  ok: { bg: 'bg-neutral-7', icon: Clock, iconClass: 'text-neutral-3' },
  soon: { bg: 'bg-tag-6-bg', icon: AlarmClock, iconClass: 'text-warning-strong' },
  late: { bg: 'bg-tag-4-bg', icon: TriangleAlert, iconClass: 'text-destructive' },
  paused: { bg: 'bg-neutral-7', icon: PauseCircle, iconClass: 'text-neutral-3' },
  waiting: { bg: 'bg-neutral-7', icon: MessageCircleQuestion, iconClass: 'text-neutral-3' },
  hold: { bg: 'bg-neutral-7', icon: Hourglass, iconClass: 'text-neutral-3' },
  closed: { bg: '', icon: Clock, iconClass: 'text-neutral-3' },
};

/** The row's left edge (design 3.4): amber for soon, red for late or a failed refund. */
export const DUE_EDGE: Record<DueView['tone'], string> = {
  ok: 'border-l-neutral-6',
  soon: 'border-l-warning-strong',
  late: 'border-l-destructive',
  paused: 'border-l-neutral-6',
  waiting: 'border-l-neutral-6',
  hold: 'border-l-neutral-6',
  closed: 'border-l-neutral-6',
};

export function DueBlock({
  due,
  failed = false,
  className,
}: {
  due: DueView;
  failed?: boolean;
  className?: string;
}) {
  if (failed) {
    return (
      <p
        className={cn(
          'inline-flex items-center gap-1.5 rounded-md bg-tag-4-bg px-2 py-1 text-body-5 font-medium text-neutral-1',
          className,
        )}
      >
        <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
        Refund failed
      </p>
    );
  }
  if (due.tone === 'closed') {
    return <p className={cn('text-body-5 text-neutral-3', className)}>{due.words}</p>;
  }
  const tone = TONES[due.tone];
  const Icon = tone.icon;
  const { lead, figure } = dueParts(due.words);
  return (
    <p
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-neutral-1',
        tone.bg,
        className,
      )}
    >
      <Icon className={cn('size-4 shrink-0', tone.iconClass)} aria-hidden />
      <span aria-hidden className="text-body-5 font-medium tabular-nums">
        {lead}
        {figure ? <span className="whitespace-nowrap">{figure}</span> : null}
      </span>
      <span className="sr-only">{due.spokenWords}</span>
    </p>
  );
}
