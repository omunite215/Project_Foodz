import {
  Bell,
  Bike,
  ClipboardCheck,
  FileText,
  LifeBuoy,
  type LucideIcon,
  MessageSquareWarning,
  Star,
  Tag,
  Undo2,
  UserRoundCheck,
  Wallet,
} from 'lucide-react';
import type { IconKey } from '@/lib/notifications/kinds';
import { cn } from '@/lib/utils';

/*
 * A notice's picture (F17 design 2.4): a 40 px disc with a 20 px icon, chosen from the stored
 * type's map entry, never from its prefix. Unknown types get the plain bell. The tones use the
 * theme's soft and mark colours, so they hold in the partner app's dark theme too.
 */

type Tone = 'success' | 'warning' | 'danger' | 'neutral';

const ICONS: Record<IconKey, { icon: LucideIcon; tone: Tone }> = {
  order: { icon: ClipboardCheck, tone: 'success' },
  refund: { icon: Undo2, tone: 'success' },
  help: { icon: LifeBuoy, tone: 'neutral' },
  star: { icon: Star, tone: 'neutral' },
  offer: { icon: Tag, tone: 'neutral' },
  partner: { icon: Bike, tone: 'neutral' },
  money: { icon: Wallet, tone: 'success' },
  statement: { icon: FileText, tone: 'neutral' },
  support: { icon: MessageSquareWarning, tone: 'warning' },
  case: { icon: UserRoundCheck, tone: 'neutral' },
  general: { icon: Bell, tone: 'neutral' },
};

const BY_KEY = new Map<string, { icon: LucideIcon; tone: Tone }>(Object.entries(ICONS));

const TONES: Record<Tone, string> = {
  success: 'bg-success-soft text-success-mark',
  warning: 'bg-warning-soft text-warning-mark',
  danger: 'bg-danger-soft text-danger-mark',
  neutral: 'bg-muted text-muted-foreground',
};

export function KindIcon({
  icon,
  unread,
  className,
}: {
  icon: string;
  unread: boolean;
  className?: string;
}) {
  const entry = BY_KEY.get(icon) ?? ICONS.general;
  const Icon = entry.icon;
  return (
    <span
      aria-hidden
      className={cn(
        'relative flex size-10 shrink-0 items-center justify-center rounded-full',
        TONES[entry.tone],
        className,
      )}
    >
      <Icon className="size-5" />
      {unread ? (
        <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-brand-strong ring-2 ring-background" />
      ) : null}
    </span>
  );
}
