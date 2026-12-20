'use client';

import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table';
import {
  CircleCheck,
  Copyright,
  Hourglass,
  ImageOff,
  type LucideIcon,
  Plus,
  WifiOff,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Cuisine } from '@/server/db/enums';
import type { DishesPage, DishesQuery, DishRow, DishSort } from '@/server/modules/dishes/schema';
import { groupWords, UNDO_STRIP_WORDS } from '@/server/modules/dishes/text';
import { listWhenWords } from '@/server/modules/promotions/words';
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
import { BusyBar, SortHeaderButton, useSkeletonFlag } from '@/components/admin/list-parts';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { FormAlert } from '@/components/forms/form-alert';
import {
  focusRowMenu,
  RowUndoButton,
  rowOfMenu,
  UndoStrip,
} from '@/components/promotions/campaign-actions';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { announce } from '@/lib/announce';
import {
  dishCountWords,
  EMPTY_TAB,
  failureWords,
  LIST_FAILED,
  noMatchWords,
  NOTHING_TO_FIX,
  type ProblemPart,
  problemParts,
} from '@/lib/admin/menu-text';
import {
  clearedMenuFilters,
  defaultMenuSort,
  dishHref,
  FIX_LABELS,
  hasMenuFilters,
  MENU_COUNT_KEYS,
  MENU_CUISINES,
  MENU_TAB_LABELS,
  MENU_TABS_IN_ORDER,
  MENU_TAGS,
  menuHref,
  menuQueryFrom,
  menuSortChoices,
  menuSortKey,
  menuTabName,
  NEW_DISH_PATH,
  TAG_LABELS,
  withMenuFilter,
  withMenuSort,
  withMenuTab,
} from '@/lib/admin/menu-url';
import { CUISINE_LABELS, formatPrice, formatRating, plural } from '@/lib/format';
import { markSessionEnded, useSessionEnded } from '@/lib/session-ended';
import { cn } from '@/lib/utils';
import { ChangedJustNow, DishStateLines, FlagLines, PhotoPlate } from './chips';
import { type DishChanged, dishRefOf, useDishActions } from './dish-actions';
import { type DishMenuAction, DishRowMenu } from './dish-row-menu';
import { failureOf, signedOutError, useDishesList } from './queries';

/*
 * The menu list (F12.5 design 1, A121, A122): the problems line, tabs with counts, the toolbar,
 * a table from lg and cards below, 50 a page. Everything lives in the address; a change keeps the
 * rows under the busy bar and announces the count once. The list reads again on focus and every
 * 30 s (H14); an action's answer patches its row in place first.
 */

const navigate = (query: DishesQuery, mode: 'push' | 'replace' = 'push') =>
  pushAddress(menuHref(query), mode);

function queryOf(params: URLSearchParams): DishesQuery {
  const search: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    search[key] = values.length > 1 ? values : (values[0] ?? '');
  }
  return menuQueryFrom(search);
}

const filterKeyOf = (query: DishesQuery) => JSON.stringify({ ...query, page: undefined });

const tagLine = (row: DishRow) =>
  [...(row.isSpecial ? ['Special'] : []), ...row.tags.map((tag) => TAG_LABELS[tag])].join(' · ');

const ratingWords = (row: DishRow) =>
  row.ratingCount === 0
    ? 'No ratings yet'
    : `${formatRating(row.ratingAvg)} · ${plural(row.ratingCount, 'rating')}`;

const PHOTO_FLAGS = ['noPhoto', 'creditMissing', 'creditMissingNew'] as const;

// ------------------------------------------------------------------ the problems line (1.3)

const PROBLEM_ICONS: Record<ProblemPart['fix'], LucideIcon> = {
  'no-photo': ImageOff,
  'no-credit': Copyright,
  'old-sold-out': Hourglass,
};

function ProblemsLine({ page, query }: { page: DishesPage; query: DishesQuery }) {
  if (!page.problems) return null;
  const parts = problemParts(page.problems);
  if (parts.length === 0) {
    return (
      <p className="flex items-center gap-2 text-body-5 text-neutral-3">
        <CircleCheck className="size-4 text-brand-strong" aria-hidden />
        {NOTHING_TO_FIX}
      </p>
    );
  }
  return (
    <section
      aria-labelledby="fix-title"
      className="rounded-xl border border-l-4 border-neutral-6 border-l-warning-strong bg-white px-4 py-3 md:flex md:flex-wrap md:items-center md:gap-x-2"
    >
      <h2 id="fix-title" className="text-body-4 font-semibold text-neutral-1">
        On the menu:
      </h2>
      <ul className="flex flex-col gap-x-1 text-body-4 text-neutral-1 md:flex-row md:flex-wrap md:items-center">
        {parts.map((part, index) => {
          const Icon = PROBLEM_ICONS[part.fix];
          const current = query.tab === 'on' && query.fix === part.fix;
          return (
            <li key={part.fix} className="flex items-center gap-1">
              {index > 0 ? (
                <span aria-hidden className="hidden px-1 text-neutral-3 md:inline">
                  ·
                </span>
              ) : null}
              <AddressLink
                href={menuHref({ ...clearedMenuFilters(query), tab: 'on', fix: part.fix })}
                aria-current={current ? 'true' : undefined}
                className={cn(
                  'inline-flex min-h-11 items-center gap-2 underline underline-offset-4',
                  current && 'font-semibold',
                )}
              >
                <Icon className="size-4 shrink-0 text-warning-strong" aria-hidden />
                {part.words}
              </AddressLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------ the table (1.6)

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, DishRow>();

type OnAction = (row: DishRow, kind: DishMenuAction, opener: HTMLElement | null) => void;
type OnUndo = (row: DishRow, eventId: string) => Promise<boolean>;

const SORTABLE: Record<string, DishSort> = {
  dish: 'name',
  price: 'price',
  orders: 'orders',
  edited: 'edited',
};

const SORT_NAMES: Record<string, string> = {
  'name-asc': 'sorted A to Z',
  'name-desc': 'sorted Z to A',
  'price-asc': 'sorted low to high',
  'price-desc': 'sorted high to low',
  'orders-desc': 'most ordered first',
  'orders-asc': 'least ordered first',
  'edited-desc': 'sorted newest first',
  'edited-asc': 'sorted oldest first',
};

function TableRow({ row, cells, stamp }: { row: DishRow; cells: ReactNode; stamp: number }) {
  const ref = useRef<HTMLTableRowElement>(null);
  useWash(ref, stamp);
  return (
    <tr ref={ref} data-dish-row={row.id} className="border-t border-neutral-6 align-top">
      {cells}
    </tr>
  );
}

interface RowProps {
  readOnly: boolean;
  admin: boolean;
  soldOutTab: boolean;
  zone: string;
  now: Date;
  onAction: OnAction;
  onUndo: OnUndo;
}

function BackOnButton({
  row,
  onAction,
  className,
}: {
  row: DishRow;
  onAction: OnAction;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="touch"
      className={cn('bg-white', className)}
      onClick={(event) => onAction(row, 'back-on', event.currentTarget)}
    >
      Back on the menu<span className="sr-only"> {row.title}</span>
    </Button>
  );
}

function rowCells(row: DishRow, props: RowProps) {
  const edited = new Date(row.editedAt);
  const tags = tagLine(row);
  return (
    <>
      <td className="px-3 py-3 text-body-5 text-neutral-1">
        <div className="flex gap-3">
          <PhotoPlate src={row.coverUrl} className="size-12" />
          <div className="min-w-0">
            <Link
              href={dishHref(row.id)}
              className="text-body-4 font-medium text-neutral-1 underline-offset-4 [overflow-wrap:anywhere] hover:underline"
            >
              {row.title}
            </Link>
            <p className="text-neutral-3 [overflow-wrap:anywhere]">
              {row.positionWords ?? CUISINE_LABELS[row.cuisine]} · /menu/{row.slug}
            </p>
            {row.matchedOldSlug ? (
              <p className="text-neutral-3 [overflow-wrap:anywhere]">
                Old address /menu/{row.matchedOldSlug}
              </p>
            ) : null}
            {tags ? <p className="text-neutral-1">{tags}</p> : null}
            <p className="text-neutral-3 xl:hidden">
              {row.orderedCount === 0
                ? 'Never ordered'
                : `Ordered ${plural(row.orderedCount, 'time')}`}{' '}
              · {ratingWords(row)}
            </p>
          </div>
        </div>
      </td>
      <td className="px-3 py-3 text-right text-body-5 text-neutral-1 tabular-nums">
        {formatPrice(row.priceCents)}
      </td>
      <td className="px-3 py-3">
        <DishStateLines
          state={row.state}
          soldOut={row.soldOut}
          hidden={row.hidden}
          spoken={row.stateSpoken}
        />
        <FlagLines flags={row.flags} only={['oldSoldOut']} short className="mt-1" />
        {row.changedJustNow ? <ChangedJustNow byName={row.changedJustNow.byName} /> : null}
        {props.soldOutTab && props.admin && row.actions.backOn ? (
          <BackOnButton row={row} onAction={props.onAction} className="mt-2" />
        ) : null}
        <p className="mt-1 text-body-5 text-neutral-3 xl:hidden">
          Edited by {row.editedBy} · {listWhenWords(edited, props.zone, props.now)}
        </p>
      </td>
      <td className="px-3 py-3 text-body-5 text-neutral-1">
        {row.photoCount > 0 ? <p>{plural(row.photoCount, 'photo')}</p> : null}
        <FlagLines
          flags={row.flags}
          only={PHOTO_FLAGS}
          short
          className={row.photoCount > 0 ? 'mt-1' : ''}
        />
      </td>
      <td className="hidden px-3 py-3 text-right text-body-5 text-neutral-1 tabular-nums xl:table-cell">
        {row.orderedCount === 0 ? (
          <>
            <span aria-hidden>—</span>
            <span className="sr-only">Never ordered</span>
          </>
        ) : (
          row.orderedCount.toLocaleString('en-US')
        )}
        <span className="block text-neutral-3">{ratingWords(row)}</span>
      </td>
      <td className="hidden px-3 py-3 text-body-5 text-neutral-1 xl:table-cell">
        <span className="[overflow-wrap:anywhere]">{row.editedBy}</span>
        <span className="block text-neutral-3">{listWhenWords(edited, props.zone, props.now)}</span>
      </td>
      <td className="px-1 py-1.5">
        <DishRowMenu
          id={row.id}
          title={row.title}
          slug={row.slug}
          state={row.state}
          soldOut={row.soldOut !== null}
          actions={row.actions}
          admin={props.admin}
          onAction={(kind, opener) => props.onAction(row, kind, opener)}
        />
        <RowUndoButton
          title={row.title}
          undo={row.undo ? { eventId: row.undo.eventId, until: row.undo.until } : null}
          name={row.undo?.label}
          onUndo={(eventId) => props.onUndo(row, eventId)}
          onGone={() => focusRowMenu(row.id)}
        />
      </td>
    </>
  );
}

function ResultsTable({
  page,
  query,
  busy,
  skeleton,
  washes,
  ...props
}: RowProps & {
  page: DishesPage;
  query: DishesQuery;
  busy: boolean;
  skeleton: boolean;
  washes: ReadonlyMap<string, number>;
}) {
  const columns = useMemo(
    () =>
      helper.columns([
        helper.display({ id: 'dish', header: 'Dish' }),
        helper.display({ id: 'price', header: 'Price' }),
        helper.display({ id: 'state', header: 'State' }),
        helper.display({ id: 'photos', header: 'Photos' }),
        helper.display({ id: 'orders', header: 'Orders' }),
        helper.display({ id: 'edited', header: 'Last edited' }),
        helper.display({ id: 'actions', header: 'Actions' }),
      ]),
    [],
  );
  const table = useTable({ features, columns, data: page.rows, getRowId: (row) => row.id });
  const sort = query.sort ?? defaultMenuSort(query.tab);
  const width: Record<string, string> = {
    dish: 'w-[36%] xl:w-[30%]',
    price: 'w-[9%] xl:w-[8%] text-right',
    state: 'w-[34%] xl:w-[26%]',
    photos: 'w-[17%] xl:w-[14%]',
    orders: 'hidden xl:table-cell xl:w-[10%] text-right',
    edited: 'hidden xl:table-cell xl:w-[12%]',
    actions: 'w-14',
  };
  const rows = table.getRowModel().rows.map(({ original }) => original);
  // Menu order (1.6): one group per category, headed "Korean · 12 on the menu".
  const groups: { cuisine: Cuisine | null; rows: DishRow[] }[] = [];
  for (const row of rows) {
    const cuisine = sort === 'menu' ? row.cuisine : null;
    const last = groups.at(-1);
    if (last && last.cuisine === cuisine) last.rows.push(row);
    else groups.push({ cuisine, rows: [row] });
  }
  const caption = `${MENU_TAB_LABELS[query.tab]}, ${
    menuSortChoices(query.tab).find((choice) => choice.key === menuSortKey(query))?.label ??
    'Menu order'
  }, ${dishCountWords(page.total)}`;
  return (
    <div className="relative overflow-hidden rounded-2xl border border-neutral-6 bg-white">
      {busy ? <BusyBar /> : null}
      <table className="w-full table-fixed" aria-busy={busy || skeleton || undefined}>
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-neutral-7">
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => {
                const id = header.column.id;
                const by = SORTABLE[id];
                const label = String(header.column.columnDef.header ?? '');
                const active = by !== undefined && sort === by;
                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={
                      by
                        ? active
                          ? query.dir === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : 'none'
                        : undefined
                    }
                    className={cn(
                      'h-11 px-3 text-left text-body-5 font-medium text-neutral-3',
                      width[id],
                    )}
                  >
                    {by ? (
                      <SortHeaderButton
                        active={active}
                        dir={query.dir}
                        onSort={() => navigate(withMenuSort(query, by))}
                      >
                        <span aria-hidden>{label}</span>
                        <span className="sr-only">
                          {active ? `${label}, ${SORT_NAMES[`${by}-${query.dir}`] ?? ''}` : label}
                        </span>
                      </SortHeaderButton>
                    ) : id === 'actions' ? (
                      <span className="sr-only">Actions</span>
                    ) : (
                      label
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        {skeleton ? (
          <tbody>
            {Array.from({ length: 10 }, (_, index) => (
              <tr key={index} aria-hidden className="border-t border-neutral-6">
                {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label */}
                <td colSpan={7} className="px-3 py-2">
                  <div className="h-12 rounded-lg bg-neutral-7 motion-safe:animate-skeleton" />
                </td>
              </tr>
            ))}
          </tbody>
        ) : (
          groups.map((group) => (
            <tbody key={`${group.cuisine ?? 'all'}-${group.rows[0]?.id ?? ''}`}>
              {group.cuisine ? (
                <tr className="border-t border-neutral-6">
                  <th
                    scope="rowgroup"
                    colSpan={7}
                    className="bg-neutral-8 px-3 py-2 text-left text-body-5 font-semibold text-neutral-1"
                  >
                    {groupWords(group.cuisine, page.onMenuByCuisine[group.cuisine])}
                  </th>
                </tr>
              ) : null}
              {group.rows.map((row) => (
                <TableRow
                  key={row.id}
                  row={row}
                  stamp={washes.get(row.id) ?? 0}
                  cells={rowCells(row, props)}
                />
              ))}
            </tbody>
          ))
        )}
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ cards (1.7)

function Card({ row, stamp, ...props }: RowProps & { row: DishRow; stamp: number }) {
  const ref = useRef<HTMLLIElement>(null);
  useWash(ref, stamp);
  const edited = new Date(row.editedAt);
  const tags = tagLine(row);
  return (
    <li ref={ref} className="relative rounded-2xl border border-neutral-6 bg-white p-4">
      <div className="flex items-start gap-3">
        <PhotoPlate src={row.coverUrl} className="size-14" />
        <div className="min-w-0 flex-1">
          <Link
            href={dishHref(row.id)}
            className="inline-flex min-h-11 items-center text-body-3 font-semibold text-neutral-1 [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid"
          >
            {row.title}
          </Link>
          <p className="text-body-5 text-neutral-3 tabular-nums">
            {CUISINE_LABELS[row.cuisine]} · {formatPrice(row.priceCents)}
          </p>
        </div>
        <DishRowMenu
          id={row.id}
          title={row.title}
          slug={row.slug}
          state={row.state}
          soldOut={row.soldOut !== null}
          actions={row.actions}
          admin={props.admin}
          className="relative z-10 -mt-1 -mr-2 shrink-0"
          onAction={(kind, opener) => props.onAction(row, kind, opener)}
        />
      </div>
      <DishStateLines
        state={row.state}
        soldOut={row.soldOut}
        hidden={row.hidden}
        spoken={row.stateSpoken}
        className="mt-3"
      />
      <FlagLines flags={row.flags} className="mt-2" />
      {row.changedJustNow ? <ChangedJustNow byName={row.changedJustNow.byName} /> : null}
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-body-5 text-neutral-3">
        {row.photoCount > 0 ? <span>{plural(row.photoCount, 'photo')}</span> : null}
        {tags ? <span>{tags}</span> : null}
        <span>
          {row.orderedCount === 0 ? 'Never ordered' : `Ordered ${plural(row.orderedCount, 'time')}`}
          {row.ratingCount > 0 ? ` · ${formatRating(row.ratingAvg)} (${row.ratingCount})` : ''}
        </span>
        <span>
          Edited by {row.editedBy} · {listWhenWords(edited, props.zone, props.now)}
        </span>
      </p>
      {props.soldOutTab && props.admin && row.actions.backOn ? (
        <BackOnButton row={row} onAction={props.onAction} className="relative z-10 mt-3 w-full" />
      ) : null}
      <UndoStrip
        undo={row.undo ? { eventId: row.undo.eventId, until: row.undo.until } : null}
        words={row.undo ? UNDO_STRIP_WORDS[row.undo.step] : ''}
        buttonLabel="Undo"
        name={row.undo?.label}
        onUndo={(eventId) => props.onUndo(row, eventId)}
        onGone={() => focusRowMenu(row.id)}
        className="relative z-10 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tag-3-bg px-4 py-3"
      />
    </li>
  );
}

// ------------------------------------------------------------------ filters (1.5, inline)

function ShowsOn({ query }: { query: DishesQuery }) {
  const id = useId();
  const ticks: { key: string; label: string; checked: boolean; toggle: () => DishesQuery }[] = [
    {
      key: 'special',
      label: 'Special',
      checked: query.special,
      toggle: () => withMenuFilter(query, { special: !query.special }),
    },
    ...MENU_TAGS.map((tag) => ({
      key: tag,
      label: TAG_LABELS[tag],
      checked: query.tags.includes(tag),
      toggle: () =>
        withMenuFilter(query, {
          tags: query.tags.includes(tag)
            ? query.tags.filter((item) => item !== tag)
            : MENU_TAGS.filter((item) => item === tag || query.tags.includes(item)),
        }),
    })),
  ];
  return (
    <fieldset className="min-w-0">
      <legend className="text-body-5 font-medium text-neutral-2">Shows on the dish</legend>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {ticks.map((tick) => (
          <label
            key={tick.key}
            htmlFor={`${id}-${tick.key}`}
            className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-input bg-white px-3 text-body-5 font-medium text-neutral-1 hover:bg-neutral-7 has-[:checked]:border-brand-strong has-[:checked]:bg-brand-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid"
          >
            <input
              id={`${id}-${tick.key}`}
              type="checkbox"
              checked={tick.checked}
              onChange={() => navigate(tick.toggle())}
              className="size-4 accent-brand-strong outline-none"
            />
            {tick.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ------------------------------------------------------------------ the page

export function DishesList({ initial }: { initial: DishesPage }) {
  const shell = useStaffShell();
  const params = useSearchParams();
  const ended = useSessionEnded();
  const zone = shell.timeZone;
  const query = useMemo(() => queryOf(new URLSearchParams(params.toString())), [params]);
  const list = useDishesList(query, initial, !ended);
  const raw = list.data ?? initial;
  const readOnly = shell.readOnly || raw.readOnly;
  const admin = shell.user.role === 'admin';
  const canCreate = !readOnly;
  const offlineWait = list.isPlaceholderData && list.isPaused;
  const pending = list.isPlaceholderData && (list.isFetching || list.isPaused);
  const stable = useStableRows(raw, list.isPlaceholderData, undefined, { addNew: true });
  const [page, patchRow] = usePatchedRows<DishRow, DishesPage>(raw, stable);
  const pageChanging = pending && raw.page !== query.page;
  const skeleton = useSkeletonFlag(pageChanging);
  const failed = list.isError && (list.isPlaceholderData || !list.data);
  const [washes, setWashes] = useState<ReadonlyMap<string, number>>(new Map());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());

  if (signedOutError(list.error) && !ended) markSessionEnded();

  const actions = useDishActions({
    onChanged: (change: DishChanged) => {
      if (change.row) {
        patchRow(change.row);
        setWashes((current) => new Map(current).set(change.dishId, Date.now()));
      } else {
        setGone((current) => new Set(current).add(change.dishId));
      }
    },
    focusAfter: (id) => requestAnimationFrame(() => focusRowMenu(id)),
    afterNotice: (id) => keepClearOfNotices(rowOfMenu(id)),
  });

  // A changed search, filter or tab reads the new count once (A122.3).
  const announced = useRef(filterKeyOf(query));
  useEffect(() => {
    if (list.isPlaceholderData || !list.data) return;
    const key = filterKeyOf(list.data.query);
    if (key === announced.current) return;
    announced.current = key;
    announce(dishCountWords(list.data.total));
  }, [list.data, list.isPlaceholderData]);

  const onAction: OnAction = (row, kind, opener) => {
    const ref = dishRefOf(row);
    if (kind === 'back-on') void actions.backOn(ref);
    else if (kind === 'duplicate') void actions.duplicate(ref);
    else actions.open(kind, ref, opener);
  };
  const onUndo: OnUndo = (row, eventId) => actions.undo(dishRefOf(row), eventId);

  const visibleRows = page.rows.filter((row) => !gone.has(row.id));
  const shown = { ...page, rows: visibleRows };
  const failure = failureOf(list.error);
  const serverNow = new Date(page.serverNow);
  const rowProps: RowProps = {
    readOnly,
    admin,
    soldOutTab: query.tab === 'soldout',
    zone,
    now: serverNow,
    onAction,
    onUndo,
  };
  const filtered = Boolean(page.query.q) || hasMenuFilters(page.query);

  let results: ReactNode;
  if (failed) {
    const limited = failure?.code === 'RATE_LIMITED';
    results = (
      <FormAlert
        variant="error"
        icon={failure?.code === 'OFFLINE' ? WifiOff : undefined}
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
        {failure && failure.code !== 'INTERNAL' ? failureWords(failure) : LIST_FAILED}
      </FormAlert>
    );
  } else if (visibleRows.length === 0 && page.total === 0 && !skeleton && !pending) {
    const empty = EMPTY_TAB[page.query.tab];
    results = (
      <ResultsBox>
        {filtered ? (
          <EmptyState
            title={page.otherTabMatches ? page.otherTabMatches.words : noMatchWords(page.query.q)}
            description={page.didYouMean ?? 'Check the spelling, or clear the filters.'}
            action={
              <div className="flex flex-wrap justify-center gap-3">
                {page.otherTabMatches ? (
                  <Button asChild variant="outline" size="touch">
                    <AddressLink href={menuHref(withMenuTab(query, page.otherTabMatches.tab))}>
                      Show {MENU_TAB_LABELS[page.otherTabMatches.tab].toLowerCase()}
                      {page.otherTabMatches.tab === 'hidden' ? ' dishes' : ''}
                    </AddressLink>
                  </Button>
                ) : null}
                <Button asChild variant="outline" size="touch">
                  <AddressLink href={menuHref(clearedMenuFilters(query))}>
                    {page.query.q && !hasMenuFilters(page.query) ? 'Clear search' : 'Clear filters'}
                  </AddressLink>
                </Button>
              </div>
            }
          />
        ) : (
          <EmptyState
            illustration="noData"
            illustrationSize="compact"
            title={empty.title}
            description=""
            {...(canCreate && empty.newDish
              ? {
                  action: (
                    <Button asChild size="touch">
                      <Link href={NEW_DISH_PATH}>
                        <Plus className="size-4" aria-hidden />
                        New dish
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
          <ResultsTable
            {...rowProps}
            page={shown}
            query={query}
            busy={pending && !pageChanging}
            skeleton={skeleton}
            washes={washes}
          />
        </div>
        <div className="lg:hidden" aria-busy={pending || undefined}>
          {skeleton ? (
            <ul aria-busy className="space-y-3">
              {Array.from({ length: 10 }, (_, index) => (
                <li
                  key={index}
                  className="h-36 rounded-2xl bg-neutral-7 motion-safe:animate-skeleton"
                />
              ))}
            </ul>
          ) : (
            <ul className="space-y-3">
              {visibleRows.map((row) => (
                <Card key={row.id} {...rowProps} row={row} stamp={washes.get(row.id) ?? 0} />
              ))}
            </ul>
          )}
        </div>
      </>
    );
  }

  const chips = [
    ...(query.cuisine ? [{ key: 'cuisine', label: CUISINE_LABELS[query.cuisine] }] : []),
    ...(query.special ? [{ key: 'special', label: 'Special' }] : []),
    ...query.tags.map((tag) => ({ key: `tag:${tag}`, label: TAG_LABELS[tag] })),
    ...(query.fix ? [{ key: 'fix', label: FIX_LABELS[query.fix] }] : []),
  ];

  return (
    <AdminPage title="Menu">
      <div className="space-y-6 px-4 pt-4 pb-10 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-body-5 text-neutral-3">
            Changes show on the site at the next page load.
          </p>
          {canCreate ? (
            <Button asChild size="touch" className="w-full md:w-auto">
              <Link href={NEW_DISH_PATH}>
                <Plus className="size-4" aria-hidden />
                New dish
              </Link>
            </Button>
          ) : null}
        </div>
        <ProblemsLine page={page} query={query} />
        <section aria-label="Dishes" className="space-y-4">
          <ListTabs
            label="Dish state"
            current={query.tab}
            tabs={MENU_TABS_IN_ORDER.map((tab) => {
              const count = page.counts[MENU_COUNT_KEYS[tab]];
              return {
                key: tab,
                label: MENU_TAB_LABELS[tab],
                count,
                href: menuHref(withMenuTab(query, tab)),
                name: menuTabName(tab, count),
                menuText: `${MENU_TAB_LABELS[tab]} (${count})`,
              };
            })}
          />
          {offlineWait ? (
            <FormAlert variant="info" icon={WifiOff}>
              {OFFLINE_LIST_WORDS}
            </FormAlert>
          ) : null}
          <div className="flex flex-wrap items-end gap-3">
            <ListSearch
              label="Search name, address or description"
              value={query.q}
              onSearch={(q) => navigate(withMenuFilter(query, { q }), 'replace')}
            />
            <ToolbarSelect
              label="Category"
              className="min-w-0 flex-1 md:w-48 md:flex-none"
              value={query.cuisine ?? 'all'}
              options={[
                { value: 'all', label: 'All categories' },
                ...MENU_CUISINES.map((cuisine) => ({
                  value: cuisine,
                  label: CUISINE_LABELS[cuisine],
                })),
              ]}
              onChange={(value) =>
                navigate(
                  withMenuFilter(query, {
                    cuisine: MENU_CUISINES.find((cuisine) => cuisine === value) ?? null,
                  }),
                )
              }
            />
            <ToolbarSelect
              label="Needs fixing"
              className="min-w-0 flex-1 md:w-60 md:flex-none"
              value={query.fix ?? 'any'}
              options={[
                { value: 'any', label: 'Anything' },
                ...(['no-photo', 'no-credit', 'old-sold-out'] as const).map((fix) => ({
                  value: fix,
                  label: FIX_LABELS[fix],
                })),
              ]}
              onChange={(value) =>
                navigate(
                  withMenuFilter(query, {
                    fix:
                      (['no-photo', 'no-credit', 'old-sold-out'] as const).find(
                        (fix) => fix === value,
                      ) ?? null,
                  }),
                )
              }
            />
            <ToolbarSelect
              label="Sort by"
              className="w-full md:w-56"
              value={menuSortKey(query)}
              options={menuSortChoices(query.tab).map((choice) => ({
                value: choice.key,
                label: choice.label,
              }))}
              onChange={(value) => {
                const choice = menuSortChoices(query.tab).find((item) => item.key === value);
                if (choice) {
                  navigate({ ...query, sort: choice.sort, dir: choice.dir, page: 1 });
                }
              }}
            />
            <ShowsOn query={query} />
          </div>
          <ActiveChips
            chips={chips}
            onRemove={(key) => {
              if (key === 'cuisine') navigate(withMenuFilter(query, { cuisine: null }));
              else if (key === 'special') navigate(withMenuFilter(query, { special: false }));
              else if (key === 'fix') navigate(withMenuFilter(query, { fix: null }));
              else if (key.startsWith('tag:')) {
                navigate(
                  withMenuFilter(query, {
                    tags: query.tags.filter((tag) => `tag:${tag}` !== key),
                  }),
                );
              }
            }}
            onClear={() => navigate({ ...clearedMenuFilters(query), q: query.q })}
          />
          <div>{results}</div>
          {failed ? null : (
            <ListPager
              page={page.page}
              pageCount={page.pageCount}
              pageSize={page.pageSize}
              total={page.total}
              hrefFor={(target) => menuHref({ ...query, page: target })}
            />
          )}
        </section>
      </div>
      {actions.dialogs}
    </AdminPage>
  );
}
