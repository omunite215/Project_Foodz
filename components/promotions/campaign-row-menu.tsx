'use client';

import {
  ArrowUpRight,
  CirclePause,
  CirclePlay,
  CircleStop,
  Copy,
  Ellipsis,
  type LucideIcon,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useRef } from 'react';
import type { CampaignRow } from '@/server/modules/campaigns/schema';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { campaignHref } from '@/lib/admin/promotions-url';
import { cn } from '@/lib/utils';

/*
 * A campaign row's menu (F12 design 1.8): "Open" and "Duplicate", then what this row's status
 * allows, the destructive group last. Pause and Resume act at once; "…" items open a dialog. The
 * demo admin sees the role's items drawn disabled under "Read-only in the demo". At 375 every item
 * is 44 px tall: pause is two taps from the list, End now three with its dialog (A109.6).
 */

/** A demo admin's item: drawn faded and neutral, never red, under "Read-only in the demo". */
export const DISABLED_ITEM = 'data-[disabled]:text-neutral-3 data-[disabled]:opacity-50';

export type CampaignMenuAction = 'pause' | 'resume' | 'end' | 'duplicate' | 'delete';

interface Item {
  kind: CampaignMenuAction;
  label: string;
  icon: LucideIcon;
  danger?: boolean;
}

function itemsFor(row: CampaignRow, readOnly: boolean) {
  const a = row.actions;
  const main: Item[] = [];
  const danger: Item[] = [];
  const may = (allowed: boolean, fallback: boolean) => allowed || (readOnly && fallback);
  if (may(a.pause, row.status === 'live' || row.status === 'scheduled'))
    main.push({ kind: 'pause', label: 'Pause', icon: CirclePause });
  if (may(a.resume, row.status === 'paused'))
    main.push({ kind: 'resume', label: 'Resume', icon: CirclePlay });
  if (may(a.endNow, row.status === 'live'))
    danger.push({ kind: 'end', label: 'End now…', icon: CircleStop, danger: true });
  if (may(a.deleteDraft, row.status === 'draft'))
    danger.push({ kind: 'delete', label: 'Delete draft…', icon: Trash2, danger: true });
  return { main, danger };
}

export function CampaignRowMenu({
  row,
  readOnly,
  onAction,
  className,
}: {
  row: CampaignRow;
  readOnly: boolean;
  onAction: (kind: CampaignMenuAction, opener: HTMLElement | null) => void;
  className?: string;
}) {
  const { main, danger } = itemsFor(row, readOnly);
  // This menu's own button: the list draws the row twice (table and card), one of them hidden.
  const trigger = useRef<HTMLButtonElement>(null);
  const draw = (item: Item) => (
    <DropdownMenuItem
      key={item.kind}
      disabled={readOnly}
      className={cn(
        'h-11 gap-3',
        DISABLED_ITEM,
        item.danger && !readOnly && 'text-destructive focus:text-destructive',
      )}
      onSelect={(event) => {
        if (readOnly) {
          event.preventDefault();
          return;
        }
        onAction(item.kind, trigger.current);
      }}
    >
      <item.icon
        className={cn('size-4', item.danger && !readOnly ? 'text-destructive' : 'text-neutral-3')}
        aria-hidden
      />
      {item.label}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-touch"
          ref={trigger}
          data-row-menu={row.id}
          aria-label={`More actions for ${row.title}`}
          className={className}
        >
          <Ellipsis className="size-5" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem asChild className="h-11 gap-3">
          <Link href={campaignHref(row.id)}>
            <ArrowUpRight className="size-4 text-neutral-3" aria-hidden />
            Open
          </Link>
        </DropdownMenuItem>
        {readOnly ? (
          <DropdownMenuLabel className="text-body-5 font-normal text-neutral-3">
            Read-only in the demo
          </DropdownMenuLabel>
        ) : null}
        {row.actions.duplicate || readOnly ? (
          <DropdownMenuItem
            disabled={readOnly}
            className={cn('h-11 gap-3', DISABLED_ITEM)}
            onSelect={(event) => {
              if (readOnly) {
                event.preventDefault();
                return;
              }
              onAction('duplicate', null);
            }}
          >
            <Copy className="size-4 text-neutral-3" aria-hidden />
            Duplicate
          </DropdownMenuItem>
        ) : null}
        {main.length > 0 || danger.length > 0 ? <DropdownMenuSeparator /> : null}
        {main.map(draw)}
        {danger.map(draw)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
