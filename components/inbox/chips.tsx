import {
  Ban,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Hourglass,
  Inbox,
  type LucideIcon,
  TriangleAlert,
  UserRound,
} from 'lucide-react';
import type { MessageStatus } from '@/server/modules/contact/rules';
import type { HolderView } from '@/server/modules/contact/schema';
import { TOPIC_SHORT, type ContactTopic } from '@/lib/contact-topics';
import { cn } from '@/lib/utils';

/*
 * The inbox's chips (F14 design 2.4, after F13's): a word and an icon on a fill, never a colour
 * alone, with a transparent border for forced colours.
 */

export const CHIP =
  'inline-flex h-auto min-h-7 max-w-full shrink-0 items-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-body-5 font-medium whitespace-normal text-neutral-1';

const STATUS: Record<MessageStatus, { box: string; icon: LucideIcon; mark: string }> = {
  NEW: { box: 'bg-tag-3-bg', icon: Inbox, mark: 'text-tag-3' },
  OPEN: { box: 'bg-brand-soft', icon: CircleDot, mark: 'text-brand-strong' },
  WAITING: { box: 'bg-tag-6-bg', icon: Hourglass, mark: 'text-neutral-2' },
  CLOSED: { box: 'bg-neutral-7', icon: CircleCheck, mark: 'text-neutral-3' },
  SPAM: { box: 'bg-tag-4-bg', icon: Ban, mark: 'text-destructive' },
};

export function MessageStatusChip({ status, words }: { status: MessageStatus; words: string }) {
  const look = STATUS[status];
  const Icon = look.icon;
  return (
    <span className={cn(CHIP, look.box)}>
      <Icon className={cn('size-3.5 shrink-0', look.mark)} aria-hidden />
      {words}
    </span>
  );
}

export function TopicChip({ topic, urgent }: { topic: ContactTopic; urgent: boolean }) {
  if (urgent) {
    return (
      <span className={cn(CHIP, 'bg-tag-4-bg')}>
        <TriangleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />
        {TOPIC_SHORT[topic]} · urgent
      </span>
    );
  }
  return <span className={cn(CHIP, 'bg-neutral-7')}>{TOPIC_SHORT[topic]}</span>;
}

export function HolderLine({ holder }: { holder: HolderView | null }) {
  if (!holder) return <span className="text-body-5 text-neutral-3">Nobody yet</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-body-5 text-neutral-2">
      <UserRound className="size-3.5 shrink-0 text-neutral-3" aria-hidden />
      {holder.mine ? 'You' : holder.name}
    </span>
  );
}

export function ReplyFailedChip() {
  return (
    <span className={cn(CHIP, 'bg-tag-4-bg')}>
      <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />
      Reply not sent
    </span>
  );
}

export function DemoChip() {
  return <span className={cn(CHIP, 'bg-tag-6-bg')}>Demo</span>;
}

/** "Dec 19, 4:05 pm" in the store's zone. */
export function staffWhen(iso: string, timeZone = 'America/New_York') {
  const at = new Date(iso);
  const day = at.toLocaleDateString('en-US', { timeZone, month: 'short', day: 'numeric' });
  const time = at
    .toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
  return `${day}, ${time}`;
}
