'use client';

import {
  ArrowUpRight,
  Ban,
  CircleCheck,
  Copy,
  DollarSign,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  type LucideIcon,
  Trash2,
  UtensilsCrossed,
} from 'lucide-react';
import Link from 'next/link';
import { useRef } from 'react';
import type { DishActions, DishState } from '@/server/modules/dishes/schema';
import { DISABLED_ITEM } from '@/components/promotions/campaign-row-menu';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { dishHref, dishSiteHref } from '@/lib/admin/menu-url';
import { cn } from '@/lib/utils';
import type { DishDialogKind } from './dish-actions';

/*
 * A dish row's menu (F12.5 design 1.8): "Open" and "View on the site", "Duplicate", then what the
 * dish's state allows, the destructive group last. "…" items open their dialog; "Back on the
 * menu" acts at once. The demo admin sees the role's items disabled under "Read-only in the
 * demo". Every item is 44 px tall, so a quick action is two taps from the list at 375 (A132.5).
 */

export type DishMenuAction = DishDialogKind | 'back-on' | 'duplicate';

interface Item {
  kind: DishMenuAction;
  label: string;
  icon: LucideIcon;
  danger?: boolean;
}

/** What the server allows, or for the demo admin what the role would (drawn disabled). */
export function dishMenuItems(
  state: DishState,
  soldOut: boolean,
  actions: DishActions,
  admin: boolean,
): { main: Item[]; danger: Item[] } {
  const readOnly = actions.readOnly;
  const may = (allowed: boolean, fallback: boolean) => allowed || (readOnly && fallback);
  const main: Item[] = [];
  const danger: Item[] = [];
  if (may(actions.putOn, state === 'draft'))
    main.push({ kind: 'put-on', label: 'Put on the menu…', icon: UtensilsCrossed });
  if (may(actions.putBack, state === 'hidden'))
    main.push({ kind: 'put-back', label: 'Put back…', icon: Eye });
  if (may(actions.changePrice, admin && state !== 'draft'))
    main.push({ kind: 'price', label: 'Change price…', icon: DollarSign });
  if (may(actions.markSoldOut, admin && state === 'on' && !soldOut))
    main.push({ kind: 'sold-out', label: 'Mark sold out…', icon: Ban });
  if (may(actions.backOn, admin && state === 'on' && soldOut))
    main.push({ kind: 'back-on', label: 'Back on the menu', icon: CircleCheck });
  if (may(actions.hide, state === 'on')) main.push({ kind: 'hide', label: 'Hide…', icon: EyeOff });
  if (may(actions.delete, admin))
    danger.push({ kind: 'delete', label: 'Delete…', icon: Trash2, danger: true });
  return { main, danger };
}

export function DishRowMenu({
  id,
  title,
  slug,
  state,
  soldOut,
  actions,
  admin,
  onAction,
  className,
  label,
  exclude,
}: {
  id: string;
  title: string;
  slug: string;
  state: DishState;
  soldOut: boolean;
  actions: DishActions;
  admin: boolean;
  onAction: (kind: DishMenuAction, opener: HTMLElement | null) => void;
  className?: string;
  /** The dish page's "More actions" button draws its own trigger. */
  label?: string;
  /** Left out: the action the dish page already shows as its own button. */
  exclude?: DishMenuAction;
}) {
  const readOnly = actions.readOnly;
  const items = dishMenuItems(state, soldOut, actions, admin);
  const main = items.main.filter((item) => item.kind !== exclude);
  const danger = items.danger.filter((item) => item.kind !== exclude);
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
        {label ? (
          <Button
            type="button"
            variant="outline"
            size="kitchen"
            ref={trigger}
            className={className}
          >
            <Ellipsis className="size-5" aria-hidden />
            {label}
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon-touch"
            ref={trigger}
            data-row-menu={id}
            aria-label={`More actions for ${title}`}
            className={className}
          >
            <Ellipsis className="size-5" aria-hidden />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {label ? null : (
          <DropdownMenuItem asChild className="h-11 gap-3">
            <Link href={dishHref(id)}>
              <ArrowUpRight className="size-4 text-neutral-3" aria-hidden />
              Open
            </Link>
          </DropdownMenuItem>
        )}
        {actions.viewOnSite ? (
          <DropdownMenuItem asChild className="h-11 gap-3">
            <Link href={dishSiteHref(slug)} target="_blank">
              <ExternalLink className="size-4 text-neutral-3" aria-hidden />
              View on the site
              <span className="sr-only"> (opens in a new tab)</span>
            </Link>
          </DropdownMenuItem>
        ) : null}
        {readOnly ? (
          <DropdownMenuLabel className="text-body-5 font-normal text-neutral-3">
            Read-only in the demo
          </DropdownMenuLabel>
        ) : null}
        {(actions.duplicate || readOnly) && exclude !== 'duplicate' ? (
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
        {main.length > 0 ? <DropdownMenuSeparator /> : null}
        {main.map(draw)}
        {danger.length > 0 ? <DropdownMenuSeparator /> : null}
        {danger.map(draw)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
