'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Copy,
  Ellipsis,
  Info,
  type LucideIcon,
  Plus,
  Power,
  PowerOff,
  SlidersHorizontal,
  Trash2,
  WifiOff,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  CouponRow,
  CouponsPage,
  CouponsQuery,
  StoreCreditPage,
} from '@/server/modules/coupons/schema';
import { COUPON_TABS } from '@/server/modules/coupons/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { keepClearOfNotices } from '@/components/admin/board-notices';
import {
  ActiveChips,
  AddressLink,
  ListPager,
  ListSearch,
  ListTabs,
  OFFLINE_LIST_WORDS,
  pushAddress,
  ResultsBox,
  ToolbarSelect,
  usePatchedRows,
  useStableRows,
  useWash,
} from '@/components/admin/list-kit';
import { BusyBar, useSkeletonFlag } from '@/components/admin/list-parts';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { FormAlert } from '@/components/forms/form-alert';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { accountHref, caseHref, orderHref } from '@/lib/admin/users-url';
import {
  campaignHref,
  COUPON_CUISINE_LABELS,
  COUPON_SORT_LABELS,
  COUPON_TAB_LABELS,
  COUPON_TYPE_LABELS,
  couponFilterChips,
  couponFilterCount,
  couponHref,
  couponsHref,
  couponsQueryFrom,
  couponTabName,
  newCouponHref,
  NO_COUPON_FILTERS,
  withCouponFilters,
  withCouponTab,
} from '@/lib/admin/promotions-url';
import { announce } from '@/lib/announce';
import { formatPrice } from '@/lib/format';
import { isOwnEcho } from '@/lib/admin/own-changes';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { markSessionEnded, useSessionEnded } from '@/lib/session-ended';
import { cn } from '@/lib/utils';
import { focusRowMenu, RowUndoButton, rowOfMenu, UndoStrip } from './campaign-actions';
import { DISABLED_ITEM } from './campaign-row-menu';
import { CouponStatus, CreditStatus, FirstOrderOnlyChip } from './chips';
import { type CouponRef, useCouponActions } from './coupon-actions';
import { useMovedRows } from './moved-rows';
import { failureOf, promotionKeys, signedOutError, useCouponsList } from './queries';
import { noteServerNow } from './server-time';

/*
 * The coupon list (F12 design 5, A111, A116): tabs by status and a read-only Store credit tab,
 * search, filters and sort in the address, a table from lg and cards below. Rows follow staff
 * changes live and checkouts every 30 s. SUPPORT reads and never acts; the demo admin's actions
 * are drawn disabled.
 */

const navigate = (query: CouponsQuery, mode: 'push' | 'replace' = 'push') =>
  pushAddress(couponsHref(query), mode);

function queryOf(params: URLSearchParams): CouponsQuery {
  const search: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    search[key] = values.length > 1 ? values : (values[0] ?? '');
  }
  return couponsQueryFrom(search);
}

const filterKeyOf = (query: CouponsQuery) => JSON.stringify({ ...query, page: undefined });

const refOf = (row: CouponRow): CouponRef => ({
  id: row.id,
  code: row.code,
  version: row.version,
  givesWords: row.givesWords,
  campaigns: row.campaigns.map((campaign) => ({
    title: campaign.title,
    placementWords: campaign.placementWords,
  })),
});

// ------------------------------------------------------------------ row menu

type MenuKind = 'off' | 'on' | 'duplicate' | 'delete';

function CouponRowMenu({
  row,
  readOnly,
  onAction,
  className,
}: {
  row: CouponRow;
  readOnly: boolean;
  onAction: (kind: MenuKind, opener: HTMLElement | null) => void;
  className?: string;
}) {
  // This menu's own button: the list draws the row twice (table and card), one of them hidden.
  const trigger = useRef<HTMLButtonElement>(null);
  const a = row.actions;
  const items: { kind: MenuKind; label: string; icon: LucideIcon; danger?: boolean }[] = [];
  if (a.switchOff || (readOnly && (row.status === 'on' || row.status === 'scheduled'))) {
    items.push({ kind: 'off', label: 'Switch off…', icon: PowerOff, danger: true });
  }
  if (a.switchOn || (readOnly && row.status === 'off')) {
    items.push({ kind: 'on', label: 'Switch on…', icon: Power });
  }
  if (a.delete) items.push({ kind: 'delete', label: 'Delete…', icon: Trash2, danger: true });
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-touch"
          ref={trigger}
          data-row-menu={row.id}
          aria-label={`More actions for ${row.code}`}
          className={className}
        >
          <Ellipsis className="size-5" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuItem asChild className="h-11 gap-3">
          <Link href={couponHref(row.id)}>
            <ArrowUpRight className="size-4 text-neutral-3" aria-hidden />
            Open
          </Link>
        </DropdownMenuItem>
        {readOnly ? (
          <DropdownMenuLabel className="text-body-5 font-normal text-neutral-3">
            Read-only in the demo
          </DropdownMenuLabel>
        ) : null}
        {a.duplicate || readOnly ? (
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
        {items.length > 0 ? <DropdownMenuSeparator /> : null}
        {items.map((item) => (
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
              className={cn(
                'size-4',
                item.danger && !readOnly ? 'text-destructive' : 'text-neutral-3',
              )}
              aria-hidden
            />
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ------------------------------------------------------------------ cells

function Campaigns({ row }: { row: CouponRow }) {
  if (row.campaigns.length === 0) {
    return (
      <>
        <span aria-hidden>—</span>
        <span className="sr-only">Not shown by a campaign</span>
      </>
    );
  }
  return (
    <ul className="space-y-1">
      {row.campaigns.map((campaign) => (
        <li key={campaign.id}>
          <Link
            href={campaignHref(campaign.id)}
            className="text-neutral-1 underline-offset-4 [overflow-wrap:anywhere] hover:underline"
          >
            {campaign.title}
          </Link>
          <span className="block text-neutral-3">{campaign.statusWords}</span>
        </li>
      ))}
    </ul>
  );
}

function Uses({ row }: { row: CouponRow }) {
  return (
    <>
      <span aria-hidden>{row.usesWords}</span>
      <span className="sr-only">{row.usesSpoken}</span>
    </>
  );
}

type OnAction = (row: CouponRow, kind: MenuKind, opener: HTMLElement | null) => void;

function TableRow({
  row,
  stamp,
  children,
}: {
  row: CouponRow;
  stamp: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLTableRowElement>(null);
  useWash(ref, stamp);
  return (
    <tr ref={ref} data-coupon-row={row.id} className="border-t border-neutral-6 align-top">
      {children}
    </tr>
  );
}

function CouponsTable({
  page,
  admin,
  readOnly,
  busy,
  skeleton,
  washes,
  onAction,
  onUndo,
}: {
  page: CouponsPage;
  admin: boolean;
  readOnly: boolean;
  busy: boolean;
  skeleton: boolean;
  washes: ReadonlyMap<string, number>;
  onAction: OnAction;
  onUndo: (row: CouponRow, eventId: string) => Promise<boolean>;
}) {
  const td = 'px-3 py-3 text-body-5 text-neutral-1';
  return (
    <div className="relative overflow-hidden rounded-2xl border border-neutral-6 bg-white">
      {busy ? <BusyBar /> : null}
      <table className="w-full table-fixed" aria-busy={busy || skeleton || undefined}>
        <caption className="sr-only">{page.captionWords}</caption>
        <thead className="bg-neutral-7">
          <tr>
            {[
              ['Code', 'w-[26%] xl:w-[20%]'],
              ['Gives', 'w-[20%] xl:w-[17%]'],
              ['Who', 'hidden xl:table-cell xl:w-[15%]'],
              ['Uses', 'w-[14%] xl:w-[10%] text-right'],
              ['Status', 'w-[20%] xl:w-[18%]'],
              ['Campaigns', 'w-[20%] xl:w-[18%]'],
            ].map(([label, width]) => (
              <th
                key={label}
                scope="col"
                className={cn('h-11 px-3 text-left text-body-5 font-medium text-neutral-3', width)}
              >
                {label}
              </th>
            ))}
            {admin ? (
              <th scope="col" className="w-14">
                <span className="sr-only">Actions</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {skeleton
            ? Array.from({ length: 10 }, (_, index) => (
                <tr key={index} aria-hidden className="border-t border-neutral-6">
                  {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label */}
                  <td colSpan={admin ? 7 : 6} className="px-3 py-2">
                    <div className="h-12 rounded-lg bg-neutral-7 motion-safe:animate-skeleton" />
                  </td>
                </tr>
              ))
            : page.rows.map((row) => (
                <TableRow key={row.id} row={row} stamp={washes.get(row.id) ?? 0}>
                  <td className={td}>
                    <Link
                      href={couponHref(row.id)}
                      className="text-body-4 font-semibold tracking-wider text-neutral-1 underline-offset-4 [overflow-wrap:anywhere] hover:underline"
                    >
                      {row.code}
                    </Link>
                    {row.description ? (
                      <p className="text-neutral-3 [overflow-wrap:anywhere]">{row.description}</p>
                    ) : null}
                    <p className="mt-1 text-neutral-3 xl:hidden">
                      {row.whoWords} · {row.minimumWords}
                    </p>
                  </td>
                  <td className={td}>
                    {row.givesWords}
                    <span className="block text-neutral-3">{row.minimumWords}</span>
                  </td>
                  <td className={cn(td, 'hidden xl:table-cell')}>
                    {row.firstOrderOnly ? <FirstOrderOnlyChip /> : row.whoWords}
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>
                    <Uses row={row} />
                  </td>
                  <td className={td}>
                    <CouponStatus
                      status={row.status}
                      words={row.statusWords}
                      spoken={row.statusSpoken}
                    />
                  </td>
                  <td className={td}>
                    <Campaigns row={row} />
                  </td>
                  {admin ? (
                    <td className="px-1 py-1.5">
                      <CouponRowMenu
                        row={row}
                        readOnly={readOnly}
                        onAction={(kind, opener) => onAction(row, kind, opener)}
                      />
                      <RowUndoButton
                        title={row.code}
                        undo={row.undo}
                        name={`Undo switching off ${row.code}`}
                        onUndo={(eventId) => onUndo(row, eventId)}
                        onGone={() => focusRowMenu(row.id)}
                      />
                    </td>
                  ) : null}
                </TableRow>
              ))}
        </tbody>
      </table>
    </div>
  );
}

function CouponCard({
  row,
  admin,
  readOnly,
  stamp,
  onAction,
  onUndo,
}: {
  row: CouponRow;
  admin: boolean;
  readOnly: boolean;
  stamp: number;
  onAction: OnAction;
  onUndo: (row: CouponRow, eventId: string) => Promise<boolean>;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useWash(ref, stamp);
  return (
    <li ref={ref} className="relative rounded-2xl border border-neutral-6 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <Link
          href={couponHref(row.id)}
          className="inline-flex min-h-11 min-w-0 items-center text-body-3 font-semibold tracking-wider text-neutral-1 [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid"
        >
          {row.code}
        </Link>
        {admin ? (
          <CouponRowMenu
            row={row}
            readOnly={readOnly}
            className="relative z-10 -mt-1 -mr-2 shrink-0"
            onAction={(kind, opener) => onAction(row, kind, opener)}
          />
        ) : null}
      </div>
      <div className="mt-2">
        <CouponStatus status={row.status} words={row.statusWords} spoken={row.statusSpoken} />
      </div>
      <p className="mt-2 text-body-5 text-neutral-1">
        {row.givesWords} · {row.minimumWords}
      </p>
      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-body-5 text-neutral-3">
        <span>{row.whoWords}</span>
        <span>
          <Uses row={row} />
        </span>
        {row.campaigns.map((campaign) => (
          <span key={campaign.id} className="relative z-10">
            {campaign.title} ({campaign.statusWords})
          </span>
        ))}
      </p>
      {admin ? (
        <UndoStrip
          undo={row.undo}
          words="Switched off just now."
          buttonLabel="Undo switch-off"
          name={`Undo switching off ${row.code}`}
          onUndo={(eventId) => onUndo(row, eventId)}
          onGone={() => focusRowMenu(row.id)}
          className="relative z-10 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tag-3-bg px-4 py-3"
        />
      ) : null}
    </li>
  );
}

// ------------------------------------------------------------------ store credit

function StoreCredit({ credit, caption }: { credit: StoreCreditPage; caption: string }) {
  return (
    <div className="space-y-4">
      <p className="text-body-4 text-neutral-1">{credit.summaryWords}</p>
      <p className="flex gap-2 text-body-5 text-neutral-3">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        Store credit is read-only here. To remove a credit, open its case or order.
      </p>
      {credit.demoWords ? <FormAlert variant="info">{credit.demoWords}</FormAlert> : null}
      {credit.rows.length === 0 ? (
        <ResultsBox>
          <EmptyState
            illustration="noData"
            illustrationSize="compact"
            title="No store credit yet."
            description=""
          />
        </ResultsBox>
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-2xl border border-neutral-6 bg-white lg:block">
            <table className="w-full table-fixed">
              <caption className="sr-only">{caption}</caption>
              <thead className="bg-neutral-7">
                <tr>
                  {[
                    ['Customer', 'w-[20%]'],
                    ['Amount', 'w-[9%] text-right'],
                    ['Status', 'w-[19%]'],
                    ['From', 'w-[18%]'],
                    ['Expires', 'w-[10%]'],
                    ['Code', 'w-[11%]'],
                  ].map(([label, width]) => (
                    <th
                      key={label}
                      scope="col"
                      className={cn(
                        'h-11 px-3 text-left text-body-5 font-medium text-neutral-3',
                        width,
                      )}
                    >
                      {label}
                    </th>
                  ))}
                  {/* The row's end: its case, never an action on the credit itself (5.7). */}
                  <th scope="col" className="h-11 w-[13%] px-3">
                    <span className="sr-only">Case</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {credit.rows.map((row) => (
                  <tr key={row.couponId} className="border-t border-neutral-6 align-top">
                    <td className="px-3 py-3 text-body-5 text-neutral-1">
                      <CreditCustomer row={row} />
                    </td>
                    <td className="px-3 py-3 text-right text-body-5 text-neutral-1 tabular-nums">
                      {formatPrice(row.cents)}
                    </td>
                    <td className="px-3 py-3 text-body-5 text-neutral-1">
                      <CreditStatus status={row.status} words={row.statusWords} />
                    </td>
                    <td className="px-3 py-3 text-body-5 text-neutral-1">
                      <CreditSource row={row} />
                    </td>
                    <td className="px-3 py-3 text-body-5 text-neutral-1">
                      {row.expiresWords ?? '—'}
                    </td>
                    <td className="px-3 py-3 text-body-5 text-neutral-1 tabular-nums">
                      <span aria-hidden>{row.last4Words}</span>
                      <span className="sr-only">{row.last4Spoken}</span>
                    </td>
                    <td className="px-3 py-3 text-body-5 text-neutral-1">
                      <CreditCase row={row} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-3 lg:hidden">
            {credit.rows.map((row) => (
              <li key={row.couponId} className="rounded-2xl border border-neutral-6 bg-white p-4">
                <p className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-body-3 font-semibold text-neutral-1">
                    <CreditCustomer row={row} />
                  </span>
                  <span className="text-body-4 font-semibold text-neutral-1 tabular-nums">
                    {formatPrice(row.cents)}
                  </span>
                </p>
                <p className="mt-2">
                  <CreditStatus status={row.status} words={row.statusWords} />
                </p>
                <div className="mt-2 text-body-5 text-neutral-3">
                  <CreditSource row={row} />
                  {row.expiresWords ? <p>{row.expiresWords}</p> : null}
                  <p>
                    <span aria-hidden>{row.last4Words}</span>
                    <span className="sr-only">{row.last4Spoken}</span>
                  </p>
                  <CreditCase row={row} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** The customer's F11 account, as a link unless the demo masks the name. */
function CreditCustomer({ row }: { row: StoreCreditPage['rows'][number] }) {
  return row.customer.userId && !row.customer.masked ? (
    <Link
      href={accountHref(row.customer.userId)}
      className="underline underline-offset-4 [overflow-wrap:anywhere]"
    >
      {row.customer.name}
    </Link>
  ) : (
    row.customer.name
  );
}

/** "Open case 512": where the credit can be changed (ADMIN and SUPPORT). */
function CreditCase({ row }: { row: StoreCreditPage['rows'][number] }) {
  return row.caseLink ? (
    <Link
      href={caseHref(row.caseLink.caseId)}
      className="flex min-h-11 items-start font-medium text-neutral-1 underline underline-offset-4"
    >
      {row.caseLink.words}
    </Link>
  ) : null;
}

/** Its order or case, top-aligned with the row's first line (5.7). */
function CreditSource({ row }: { row: StoreCreditPage['rows'][number] }) {
  return (
    <>
      {row.source.orderNumber && row.source.orderId ? (
        <Link
          href={orderHref(row.source.orderId)}
          className="flex min-h-11 items-start underline underline-offset-4"
        >
          Order {row.source.orderNumber}
        </Link>
      ) : null}
      {row.source.caseNumber && row.source.caseId ? (
        <Link
          href={caseHref(row.source.caseId)}
          className="flex min-h-11 items-start underline underline-offset-4"
        >
          Case {row.source.caseNumber}
        </Link>
      ) : null}
      {row.parentWords ? <span className="block text-neutral-3">{row.parentWords}</span> : null}
    </>
  );
}

// ------------------------------------------------------------------ filters

const toggle = <T extends string>(list: readonly T[], value: T, on: boolean): T[] =>
  on ? [...list.filter((item) => item !== value), value] : list.filter((item) => item !== value);

function FiltersSheet({
  open,
  query,
  onClose,
}: {
  open: boolean;
  query: CouponsQuery;
  onClose: (next: CouponsQuery | null) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(query);
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) setDraft(query);
  }
  const box = 'size-5 shrink-0 accent-brand-strong';
  const row = 'flex min-h-11 items-center gap-3 text-body-4 text-neutral-1';
  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose(null))}>
      <SheetContent
        className="inset-x-0 bottom-0 max-h-[90dvh] overflow-y-auto rounded-t-2xl bg-white p-5 md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:w-[400px] md:rounded-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById(`${id}-title`)?.focus();
        }}
      >
        <SheetTitle
          id={`${id}-title`}
          tabIndex={-1}
          className="font-heading text-title-2 text-neutral-1 focus:outline-none"
        >
          Filters
        </SheetTitle>
        <SheetDescription className="sr-only">Narrow the coupons in this tab.</SheetDescription>
        <form
          className="mt-4 space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            onClose({ ...draft, page: 1 });
          }}
        >
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Discount</legend>
            <div className="mt-1">
              {(['percent', 'amount', 'freeDelivery'] as const).map((type) => (
                <label key={type} className={row}>
                  <input
                    type="checkbox"
                    className={box}
                    checked={draft.type.includes(type)}
                    onChange={(event) =>
                      setDraft({ ...draft, type: toggle(draft.type, type, event.target.checked) })
                    }
                  />
                  {COUPON_TYPE_LABELS[type]}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Dishes</legend>
            <div className="mt-1">
              {(['every', 'KOREAN', 'THAI', 'VIETNAMESE'] as const).map((cuisine) => (
                <label key={cuisine} className={row}>
                  <input
                    type="checkbox"
                    className={box}
                    checked={draft.cuisine.includes(cuisine)}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        cuisine: toggle(draft.cuisine, cuisine, event.target.checked),
                      })
                    }
                  />
                  {COUPON_CUISINE_LABELS[cuisine]}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Who can use it</legend>
            <label className={cn(row, 'mt-1')}>
              <input
                type="checkbox"
                className={box}
                checked={draft.first}
                onChange={(event) => setDraft({ ...draft, first: event.target.checked })}
              />
              First order only
            </label>
          </fieldset>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Campaigns</legend>
            <label className={cn(row, 'mt-1')}>
              <input
                type="checkbox"
                className={box}
                checked={draft.campaign}
                onChange={(event) => setDraft({ ...draft, campaign: event.target.checked })}
              />
              Shown by a campaign
            </label>
          </fieldset>
          <div className="flex flex-wrap gap-3 border-t border-neutral-6 pt-4">
            <Button type="submit" size="touch">
              Show coupons
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="touch"
              onClick={() => setDraft({ ...draft, ...NO_COUPON_FILTERS })}
            >
              Clear filters
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

// ------------------------------------------------------------------ the page

const EMPTY: Record<Exclude<CouponsQuery['tab'], 'credit'>, string> = {
  on: 'No coupons are on.',
  scheduled: 'No scheduled coupons.',
  off: 'No coupons are off.',
  ended: 'No ended coupons.',
};

export function CouponsList({
  initial,
  serverNotice = null,
}: {
  initial: CouponsPage;
  serverNotice?: string | null;
}) {
  const shell = useStaffShell();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const ended = useSessionEnded();
  const admin = shell.user.role === 'admin';
  const readOnly = shell.readOnly;
  const query = useMemo(() => queryOf(new URLSearchParams(params.toString())), [params]);
  const list = useCouponsList(query, initial, !ended);
  const raw = list.data ?? initial;
  // A tab change offline waits (paused) rather than fetching: it's still the old tab's rows.
  const offlineWait = list.isPlaceholderData && list.isPaused;
  const pending = list.isPlaceholderData && (list.isFetching || list.isPaused);
  const stable = useStableRows(raw, list.isPlaceholderData, undefined, { addNew: true });
  const [page, patchRow] = usePatchedRows<CouponRow, CouponsPage>(raw, stable);
  // A row someone's change moved off this tab changes in place (design 1.10, A111.4).
  useMovedRows({
    kind: 'coupons',
    shown: page.rows,
    latest: list.data && !list.isPlaceholderData ? list.data : null,
    readAt: list.dataUpdatedAt,
    enabled: !ended && query.tab !== 'credit',
    patch: patchRow,
  });
  const pageChanging = pending && raw.page !== query.page;
  const skeleton = useSkeletonFlag(pageChanging);
  const failed = list.isError && (list.isPlaceholderData || !list.data);
  const filtersRef = useRef<HTMLButtonElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [washes, setWashes] = useState<ReadonlyMap<string, number>>(new Map());

  useEffect(() => {
    noteServerNow(raw.serverNow);
  }, [raw.serverNow]);
  if (signedOutError(list.error) && !ended) markSessionEnded();

  const actions = useCouponActions({
    onChanged: (result) => {
      if (result) {
        // The answer first: the row shows "Off" and its Undo even once it leaves this tab.
        const coupon = result.coupon;
        const row = page.rows.find((item) => item.id === coupon.id);
        if (row) {
          patchRow({
            ...row,
            status: coupon.status,
            statusWords: coupon.statusWords,
            // The answer has no spoken form: the chip and its words are read as drawn.
            statusSpoken: '',
            version: coupon.version,
            actions: coupon.actions,
            undo: result.undo ?? coupon.undo,
          });
        }
      }
      if (result) setWashes((current) => new Map(current).set(result.coupon.id, Date.now()));
    },
    focusAfterUndo: (id) => requestAnimationFrame(() => focusRowMenu(id)),
    focusAfterRefusal: (id) => requestAnimationFrame(() => focusRowMenu(id)),
    afterNotice: (id) => keepClearOfNotices(rowOfMenu(id)),
  });

  useChannelEvent(ended ? null : channels.coupons, 'coupons.changed', (event) => {
    // Her own change was drawn from its answer and is being read already (staff acceptance M1).
    if (isOwnEcho(event)) return;
    const { id } = event;
    if (!page.rows.some((row) => row.id === id)) {
      void queryClient.invalidateQueries({ queryKey: promotionKeys.couponList(query) });
      return;
    }
    void list.refetch().then(() => setWashes((current) => new Map(current).set(id, Date.now())));
  });

  const announced = useRef(filterKeyOf(query));
  useEffect(() => {
    if (list.isPlaceholderData || !list.data) return;
    const key = filterKeyOf(list.data.query);
    if (key === announced.current) return;
    announced.current = key;
    announce(list.data.countWords);
  }, [list.data, list.isPlaceholderData]);

  const onAction: OnAction = (row, kind, opener) => {
    if (kind === 'duplicate') actions.duplicate(row.id);
    else if (kind === 'delete') actions.openDelete(refOf(row), opener);
    else actions.openSwitch(refOf(row), kind === 'on', opener);
  };
  const onUndo = (row: CouponRow, eventId: string) => actions.undo(row, eventId);

  const credit = query.tab === 'credit';
  const failure = failureOf(list.error);
  let results: ReactNode;
  if (failed) {
    const limited = failure?.code === 'RATE_LIMITED';
    results = (
      <FormAlert
        variant="error"
        action={
          limited ? undefined : (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={() => void list.refetch()}
            >
              Try again
            </Button>
          )
        }
      >
        {limited && failure ? failure.message : "We couldn't load coupons. Try again."}
      </FormAlert>
    );
  } else if (credit && page.credit) {
    results = <StoreCredit credit={page.credit} caption={page.captionWords} />;
  } else if (page.total === 0 && page.rows.length === 0 && !skeleton && !pending) {
    const filtered = page.query.q || couponFilterCount(page.query) > 0;
    const tab = page.query.tab === 'credit' ? 'on' : page.query.tab;
    results = (
      <ResultsBox>
        {filtered ? (
          <EmptyState
            title={
              page.query.q
                ? `No coupons match "${page.query.q}".`
                : 'No coupons match these filters.'
            }
            description="Check the spelling, or search by a word from the description."
            action={
              <Button asChild variant="outline" size="touch">
                <AddressLink
                  href={couponsHref(
                    page.query.q
                      ? withCouponFilters(query, { q: '' })
                      : withCouponFilters(query, NO_COUPON_FILTERS),
                  )}
                >
                  {page.query.q ? 'Clear search' : 'Clear filters'}
                </AddressLink>
              </Button>
            }
          />
        ) : (
          <EmptyState
            illustration="noData"
            illustrationSize="compact"
            title={EMPTY[tab]}
            description=""
            {...(admin && !readOnly && (tab === 'on' || tab === 'scheduled')
              ? {
                  action: (
                    <Button asChild size="touch">
                      <Link href={newCouponHref()}>
                        <Plus className="size-4" aria-hidden />
                        New coupon
                      </Link>
                    </Button>
                  ),
                }
              : {})}
          />
        )}
      </ResultsBox>
    );
  } else {
    results = (
      <>
        <div className="hidden lg:block">
          <CouponsTable
            page={page}
            admin={admin}
            readOnly={readOnly}
            busy={pending && !pageChanging}
            skeleton={skeleton}
            washes={washes}
            onAction={onAction}
            onUndo={onUndo}
          />
        </div>
        <div className="lg:hidden" aria-busy={pending || undefined}>
          <ul className="space-y-3">
            {page.rows.map((row) => (
              <CouponCard
                key={row.id}
                row={row}
                admin={admin}
                readOnly={readOnly}
                stamp={washes.get(row.id) ?? 0}
                onAction={onAction}
                onUndo={onUndo}
              />
            ))}
          </ul>
        </div>
      </>
    );
  }

  const count = couponFilterCount(query);
  const chips = couponFilterChips(query);
  return (
    <AdminPage title="Coupons">
      <div className="space-y-4 px-4 pt-4 pb-10 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-body-5 text-neutral-3">
            {admin
              ? 'Times are Boston time.'
              : 'You can look up codes and their uses. Only an admin can change them.'}
          </p>
          {admin && !readOnly ? (
            <Button asChild size="touch" className="w-full md:w-auto">
              <Link href={newCouponHref()}>
                <Plus className="size-4" aria-hidden />
                New coupon
              </Link>
            </Button>
          ) : null}
        </div>
        <ListTabs
          label="Coupon status"
          current={query.tab}
          tabs={COUPON_TABS.map((tab) => ({
            key: tab,
            label: COUPON_TAB_LABELS[tab],
            count: page.counts[tab],
            href: couponsHref(withCouponTab(query, tab)),
            name: couponTabName(tab, page.counts[tab]),
            menuText: `${COUPON_TAB_LABELS[tab]} (${page.counts[tab]})`,
          }))}
        />
        {offlineWait ? (
          <FormAlert variant="info" icon={WifiOff}>
            {OFFLINE_LIST_WORDS}
          </FormAlert>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          <ListSearch
            label={credit ? 'Search customer or last 4' : 'Search code or description'}
            value={query.q}
            onSearch={(q) => navigate(withCouponFilters(query, { q }), 'replace')}
          />
          {credit ? null : (
            <>
              <Button
                ref={filtersRef}
                type="button"
                variant="outline"
                size="touch"
                aria-label={count ? `Filters, ${count} on` : 'Filters'}
                className="bg-white"
                onClick={() => setFiltersOpen(true)}
              >
                <SlidersHorizontal className="size-4" aria-hidden />
                {count ? `Filters · ${count}` : 'Filters'}
              </Button>
              <ToolbarSelect
                label="Sort by"
                value={query.sort}
                options={(['created', 'uses', 'end'] as const).map((value) => ({
                  value,
                  label: COUPON_SORT_LABELS[value],
                }))}
                onChange={(value) => {
                  const sort = (['created', 'uses', 'end'] as const).find((item) => item === value);
                  if (sort) navigate(withCouponFilters(query, { sort }));
                }}
              />
            </>
          )}
        </div>
        {credit ? null : (
          <ActiveChips
            chips={chips}
            onRemove={(key) => {
              const chip = chips.find((item) => item.key === key);
              if (chip) navigate(withCouponFilters(query, chip.without));
            }}
            onClear={() => navigate(withCouponFilters(query, NO_COUPON_FILTERS))}
          />
        )}
        {serverNotice && list.data === initial ? (
          <FormAlert variant="error">{serverNotice}</FormAlert>
        ) : null}
        <div>{results}</div>
        {failed ? null : (
          <ListPager
            page={page.page}
            pageCount={page.pageCount}
            pageSize={page.pageSize}
            total={page.total}
            hrefFor={(target) => couponsHref({ ...query, page: target })}
          />
        )}
      </div>
      <FiltersSheet
        open={filtersOpen}
        query={query}
        onClose={(next) => {
          setFiltersOpen(false);
          if (next) navigate(next);
          requestAnimationFrame(() => filtersRef.current?.focus());
        }}
      />
      {actions.dialogs}
    </AdminPage>
  );
}
