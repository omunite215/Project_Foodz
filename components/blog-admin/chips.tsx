import {
  CalendarClock,
  CircleCheck,
  EyeOff,
  FilePenLine,
  type LucideIcon,
  Star,
  Trash2,
} from 'lucide-react';
import type { PostState } from '@/server/modules/blog/schema';
import { cn } from '@/lib/utils';

/*
 * The blog's chips (F13 design 1.4, after F12.5's): a word and an icon on a fill, never a colour
 * alone, with a transparent border for forced colours.
 */

const CHIP =
  'inline-flex h-auto min-h-7 max-w-full shrink-0 items-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-body-5 font-medium whitespace-normal text-neutral-1';

const STATE: Record<PostState, { label: string; box: string; icon: LucideIcon; mark: string }> = {
  draft: { label: 'Draft', box: 'bg-neutral-7', icon: FilePenLine, mark: 'text-neutral-3' },
  scheduled: {
    label: 'Scheduled',
    box: 'bg-tag-3-bg',
    icon: CalendarClock,
    mark: 'text-tag-3',
  },
  published: {
    label: 'Published',
    box: 'bg-brand-soft',
    icon: CircleCheck,
    mark: 'text-brand-strong',
  },
  unpublished: { label: 'Unpublished', box: 'bg-tag-6-bg', icon: EyeOff, mark: 'text-neutral-2' },
  deleted: {
    label: 'Recently deleted',
    box: 'bg-tag-4-bg',
    icon: Trash2,
    mark: 'text-destructive',
  },
};

export const POST_STATE_LABELS: Record<PostState, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  published: 'Published',
  unpublished: 'Unpublished',
  deleted: 'Recently deleted',
};

export function PostStateChip({ state }: { state: PostState }) {
  const look = STATE[state];
  const Icon = look.icon;
  return (
    <span className={cn(CHIP, look.box)}>
      <Icon className={cn('size-3.5 shrink-0', look.mark)} aria-hidden />
      {look.label}
    </span>
  );
}

export function FeaturedChip() {
  return (
    <span className={cn(CHIP, 'bg-tag-6-bg')}>
      <Star className="size-3.5 shrink-0 text-neutral-2" aria-hidden />
      Featured
    </span>
  );
}

/** "Dec 19, 9:41 am" in the store's zone. */
export function staffWhen(iso: string, timeZone = 'America/New_York') {
  const at = new Date(iso);
  const day = at.toLocaleDateString('en-US', { timeZone, month: 'short', day: 'numeric' });
  const time = at
    .toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
  return `${day}, ${time}`;
}
