'use client';

import {
  ArrowUpRight,
  CalendarClock,
  CircleX,
  Ellipsis,
  LogOut,
  type LucideIcon,
  ShieldBan,
  ShieldCheck,
  Undo2,
  UserCog,
} from 'lucide-react';
import Link from 'next/link';
import type { UserRow } from '@/server/modules/users/schema';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { READ_ONLY_DEMO } from '@/lib/admin/users-text';
import { accountHref } from '@/lib/admin/users-url';
import { cn } from '@/lib/utils';
import type { AccountDialogKind } from './dialogs/account-dialogs';

/*
 * A row's menu (F11 design 1.7): "Open account" always, then what this viewer may do to this
 * account, the destructive group last. Own, demo and last-admin rows say why in a label line;
 * the demo admin sees every item drawn disabled under "Read-only in the demo".
 */

interface Item {
  kind: AccountDialogKind;
  label: string;
  icon: LucideIcon;
  danger?: boolean;
}

function itemsFor(row: UserRow, admin: boolean): { main: Item[]; danger: Item[] } {
  const a = row.actions;
  const main: Item[] = [];
  const danger: Item[] = [];
  if (row.statusKind === 'pending') {
    if (a.cancelPending || (a.readOnly && admin))
      main.push({ kind: 'cancelPending', label: 'Cancel the ban…', icon: CircleX });
    if (a.undo) main.push({ kind: 'undo', label: 'Undo ban', icon: Undo2 });
    return { main, danger };
  }
  if (row.statusKind === 'banned') {
    if (a.undo) main.push({ kind: 'undo', label: 'Undo ban', icon: Undo2 });
    if (a.lift || (a.readOnly && admin))
      main.push({ kind: 'lift', label: 'Lift ban…', icon: ShieldCheck });
    if (a.change || (a.readOnly && admin))
      main.push({ kind: 'change', label: 'Change end date or reason…', icon: CalendarClock });
    return { main, danger };
  }
  if (a.signOut || a.readOnly)
    main.push({ kind: 'signOut', label: 'Sign out of all devices…', icon: LogOut });
  if (a.changeRole || (a.readOnly && admin && row.roleKind === 'customer'))
    main.push({ kind: 'changeRole', label: 'Change role…', icon: UserCog });
  if (a.ban || a.readOnly)
    danger.push({ kind: 'ban', label: 'Ban…', icon: ShieldBan, danger: true });
  return { main, danger };
}

export function UserRowMenu({
  row,
  admin,
  onOpen,
  className,
}: {
  row: UserRow;
  admin: boolean;
  onOpen: (kind: AccountDialogKind, opener: HTMLElement | null) => void;
  className?: string;
}) {
  const readOnly = row.actions.readOnly;
  const { main, danger } = row.demo || row.you ? { main: [], danger: [] } : itemsFor(row, admin);
  const line = readOnly ? READ_ONLY_DEMO : row.actions.line;
  const draw = (item: Item) => (
    <DropdownMenuItem
      key={item.kind}
      disabled={readOnly}
      className={cn('h-11 gap-3', item.danger && 'text-destructive focus:text-destructive')}
      onSelect={(event) => {
        if (readOnly) {
          event.preventDefault();
          return;
        }
        const trigger = document.querySelector<HTMLElement>(`[data-row-menu="${row.id}"]`);
        onOpen(item.kind, trigger);
      }}
    >
      <item.icon
        className={cn('size-4', item.danger ? 'text-destructive' : 'text-neutral-3')}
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
          data-row-menu={row.id}
          aria-label={`More actions for ${row.name}`}
          className={className}
        >
          <Ellipsis className="size-5" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuItem asChild className="h-11 gap-3">
          <Link href={accountHref(row.id)}>
            <ArrowUpRight className="size-4 text-neutral-3" aria-hidden />
            Open account
          </Link>
        </DropdownMenuItem>
        {line ? (
          <DropdownMenuLabel className="text-body-5 font-normal text-neutral-3">
            {line}
          </DropdownMenuLabel>
        ) : null}
        {main.map(draw)}
        {danger.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            {danger.map(draw)}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
