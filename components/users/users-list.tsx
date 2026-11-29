'use client';

import { useDebouncer } from '@tanstack/react-pacer';
import { useQueryClient } from '@tanstack/react-query';
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Fingerprint,
  type LucideIcon,
  Package,
  Phone,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ROLE_FILTERS,
  type UserRow,
  type UsersPage,
  type UsersQuery,
  usersQueryFromSearch,
  USER_TABS,
  type UserTab,
} from '@/server/modules/users/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { showBoardNotice } from '@/components/admin/board-notices';
import {
  BusyBar,
  CountChip,
  SortHeaderButton,
  useSkeletonFlag,
} from '@/components/admin/list-parts';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { FormAlert } from '@/components/forms/form-alert';
import { BLOCKED_BUTTON_CLASS } from '@/components/forms/submit-button';
import { OnlineLine } from '@/components/partner-review/parts';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import {
  activeChips,
  FLAG_LABELS,
  filtersButtonName,
  filtersButtonText,
  flagFiltersFor,
  ordersCell,
  ROLE_FILTER_LABELS,
  SEEN_LABELS,
  STAFF_ROLE_FILTERS,
  STATUS_FILTER_LABELS,
  TAB_LABELS,
  tabMenuText,
  tabName,
} from '@/lib/admin/users-text';
import {
  accountHref,
  activeFilterCount,
  hasFilters,
  usersLiveChannels,
  NO_FILTERS,
  SORT_CHOICES,
  sortChoiceOf,
  usersHref,
  withFilters,
  withPage,
  withSort,
  withTab,
} from '@/lib/admin/users-url';
import { announce } from '@/lib/announce';
import { useMotion } from '@/lib/motion';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { markSessionEnded, useSessionEnded } from '@/lib/session-ended';
import { cn } from '@/lib/utils';
import { AccountMarks, AccountStatusChip, FlagTags, RoleChip } from './chips';
import { AccountDialog, type AccountDialogKind } from './dialogs/account-dialogs';
import { signedOutError, UsersReadError, userKeys, useUsersList } from './queries';
import { UserRowMenu } from './row-menu';

/*
 * The staff user list (F11 design 1, A86): the first page in the HTML, then kept current in the
 * browser. Tab, search, filters, sort and page live in the address; a change keeps the rows on
 * screen under the busy bar and announces the count once. Live changes patch rows in place, and
 * a row that stops matching stays where it is until the next search, sort, filter or page.
 */

// ------------------------------------------------------------------ navigation in the address

type Navigate = (query: UsersQuery, mode?: 'push' | 'replace') => void;

const navigateTo: Navigate = (query, mode = 'push') => {
  const href = usersHref(query);
  if (mode === 'push') window.history.pushState(null, '', href);
  else window.history.replaceState(null, '', href);
};

function ListLink({
  query,
  children,
  ...props
}: Omit<ComponentProps<typeof Link>, 'href'> & { query: UsersQuery }) {
  return (
    <Link
      {...props}
      href={usersHref(query)}
      prefetch={false}
      onClick={(event) => {
        props.onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        navigateTo(query);
      }}
    >
      {children}
    </Link>
  );
}

/** The address as a query, keeping repeated keys (`role=customer&role=partner`). */
function queryOf(params: URLSearchParams): UsersQuery {
  const search: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    search[key] = values.length > 1 ? values : (values[0] ?? '');
  }
  return usersQueryFromSearch(search);
}

const filterKeyOf = (query: UsersQuery) => JSON.stringify({ ...query, page: undefined });

// ------------------------------------------------------------------ tabs

const TAB_LINK =
  'relative inline-flex h-12 shrink-0 items-center gap-2 px-3 text-body-5 font-medium text-neutral-3 hover:text-neutral-1 focus-visible:-outline-offset-2';

function tabsOf(counts: UsersPage['counts']): UserTab[] {
  return USER_TABS.filter((tab) => tab !== 'staff' || counts.staff !== null);
}

const countOf = (counts: UsersPage['counts'], tab: UserTab) => counts[tab] ?? 0;

function Tabs({ query, counts }: { query: UsersQuery; counts: UsersPage['counts'] }) {
  const tabs = tabsOf(counts);
  return (
    <>
      <nav
        aria-label="Accounts"
        className="hidden gap-1 overflow-x-auto border-b border-neutral-6 md:flex"
      >
        {tabs.map((tab) => {
          const current = tab === query.tab;
          return (
            <ListLink
              key={tab}
              query={withTab(query, tab)}
              aria-current={current ? 'page' : undefined}
              aria-label={tabName(tab, countOf(counts, tab))}
              className={cn(
                TAB_LINK,
                current &&
                  'text-neutral-1 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand-strong',
              )}
            >
              {TAB_LABELS[tab]}
              <CountChip count={countOf(counts, tab)} />
            </ListLink>
          );
        })}
      </nav>
      <div className="md:hidden">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="touch"
              aria-label={`Accounts: ${tabName(query.tab, countOf(counts, query.tab))}`}
              className="w-full justify-between border-input bg-white text-neutral-1"
            >
              {tabMenuText(query.tab, countOf(counts, query.tab))}
              <ChevronDown className="size-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
            {tabs.map((tab) => {
              const current = tab === query.tab;
              return (
                <DropdownMenuItem key={tab} asChild className="h-12">
                  <ListLink query={withTab(query, tab)} aria-current={current ? 'page' : undefined}>
                    {current ? (
                      <Check className="size-4 text-brand-strong" aria-hidden />
                    ) : (
                      <span aria-hidden className="size-4" />
                    )}
                    {tabMenuText(tab, countOf(counts, tab))}
                  </ListLink>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ toolbar

const MIN_SEARCH = 2;

function Toolbar({
  query,
  onFilters,
  filtersRef,
}: {
  query: UsersQuery;
  onFilters: () => void;
  filtersRef: React.Ref<HTMLButtonElement>;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(query.q);
  const debouncer = useDebouncer(
    (value: string) => {
      const q = value.trim();
      navigateTo(withFilters(query, { q: q.length >= MIN_SEARCH ? q : '' }), 'replace');
    },
    { wait: 300 },
  );
  const [lastQ, setLastQ] = useState(query.q);
  if (query.q !== lastQ) {
    setLastQ(query.q);
    if (text.trim() !== query.q) setText(query.q);
  }
  const tooShort = text.trim().length > 0 && text.trim().length < MIN_SEARCH;
  const count = activeFilterCount(query);

  return (
    <div className="flex flex-wrap items-end gap-3">
      <search className="w-full md:w-96">
        <form
          className="w-full"
          onSubmit={(event) => {
            event.preventDefault();
            debouncer.cancel();
            const q = text.trim();
            navigateTo(withFilters(query, { q: q.length >= MIN_SEARCH ? q : '' }), 'replace');
          }}
        >
          <label htmlFor={`${id}-q`} className="block text-body-5 font-medium text-neutral-2">
            Search name, email, phone or order
          </label>
          <div className="relative mt-1.5">
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-neutral-3"
              aria-hidden
            />
            <input
              ref={inputRef}
              id={`${id}-q`}
              type="search"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="search"
              value={text}
              aria-describedby={[`${id}-desc`, tooShort ? `${id}-hint` : '']
                .filter(Boolean)
                .join(' ')}
              onChange={(event) => {
                setText(event.target.value);
                debouncer.maybeExecute(event.target.value);
              }}
              className="h-11 w-full rounded-xl border border-input bg-white pr-11 pl-10 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid [&::-webkit-search-cancel-button]:hidden"
            />
            {text ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-touch"
                aria-label="Clear search"
                className="absolute top-0 right-0 text-neutral-3"
                onClick={() => {
                  debouncer.cancel();
                  setText('');
                  navigateTo(withFilters(query, { q: '' }), 'replace');
                  inputRef.current?.focus();
                }}
              >
                <X className="size-4" aria-hidden />
              </Button>
            ) : null}
          </div>
          <p id={`${id}-desc`} className="sr-only">
            You can also paste an account id.
          </p>
          {tooShort ? (
            <p id={`${id}-hint`} className="mt-1 text-caption text-neutral-3">
              Type at least 2 characters.
            </p>
          ) : null}
        </form>
      </search>
      <Button
        ref={filtersRef}
        type="button"
        variant="outline"
        size="touch"
        aria-label={filtersButtonName(count)}
        className="bg-white"
        onClick={onFilters}
      >
        <SlidersHorizontal className="size-4" aria-hidden />
        {filtersButtonText(count)}
      </Button>
      <div className="lg:hidden">
        <label htmlFor={`${id}-sort`} className="block text-body-5 font-medium text-neutral-2">
          Sort by
        </label>
        <div className="relative mt-1.5">
          <select
            id={`${id}-sort`}
            value={sortChoiceOf(query)}
            onChange={(event) => {
              const choice = SORT_CHOICES.find((item) => item.key === event.target.value);
              if (choice) navigateTo({ ...query, sort: choice.sort, dir: choice.dir, page: 1 });
            }}
            className="h-11 appearance-none rounded-xl border border-input bg-white pr-10 pl-4 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          >
            {SORT_CHOICES.map((choice) => (
              <option key={choice.key} value={choice.key}>
                {choice.label}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-neutral-3"
            aria-hidden
          />
        </div>
      </div>
    </div>
  );
}

function ActiveFilters({ query }: { query: UsersQuery }) {
  const chips = activeChips(query);
  if (chips.length === 0) return null;
  return (
    <ul className="flex flex-wrap items-center gap-2">
      {chips.map((chip) => (
        <li key={chip.key}>
          <button
            type="button"
            onClick={() => navigateTo({ ...query, ...chip.without, page: 1 })}
            className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-neutral-5 bg-white px-3 text-body-5 font-medium text-neutral-1 hover:bg-neutral-7 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          >
            <span aria-hidden>{chip.label}</span>
            <span className="sr-only">Remove filter: {chip.label}</span>
            <X className="size-4 text-neutral-3" aria-hidden />
          </button>
        </li>
      ))}
      <li>
        <button
          type="button"
          onClick={() => navigateTo(withFilters(query, NO_FILTERS))}
          className="inline-flex h-11 items-center px-2 text-body-5 font-medium text-neutral-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
        >
          Clear all
        </button>
      </li>
    </ul>
  );
}

// ------------------------------------------------------------------ the filters sheet

const toggle = <T extends string>(list: readonly T[], value: T, on: boolean): T[] =>
  on ? [...list.filter((item) => item !== value), value] : list.filter((item) => item !== value);

const STATUS_CHOICES = [
  'any',
  'active',
  'banned',
  'ban-ends-7d',
  'ban-pending',
  'unconfirmed',
] as const satisfies readonly UsersQuery['status'][];
const SEEN_CHOICES = [
  'any',
  'active-7d',
  'idle-90d',
] as const satisfies readonly UsersQuery['seen'][];

function FiltersSheet({
  open,
  query,
  admin,
  onClose,
}: {
  open: boolean;
  query: UsersQuery;
  admin: boolean;
  onClose: (next: UsersQuery | null) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(query);
  const [error, setError] = useState<string | null>(null);
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setDraft(query);
      setError(null);
    }
  }
  const roles = ROLE_FILTERS.filter(
    (role) => admin || !(STAFF_ROLE_FILTERS as readonly string[]).includes(role),
  );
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
        <SheetDescription className="sr-only">Narrow the accounts in this tab.</SheetDescription>
        <form
          className="mt-4 space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.joinedFrom && draft.joinedTo && draft.joinedTo < draft.joinedFrom) {
              setError("The end date can't be before the start.");
              document.getElementById(`${id}-to`)?.focus();
              return;
            }
            onClose({ ...draft, page: 1 });
          }}
        >
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Role</legend>
            <div className="mt-1">
              {roles.map((role) => (
                <label key={role} className={row}>
                  <input
                    type="checkbox"
                    className={box}
                    checked={draft.role.includes(role)}
                    onChange={(event) =>
                      setDraft({ ...draft, role: toggle(draft.role, role, event.target.checked) })
                    }
                  />
                  {ROLE_FILTER_LABELS[role]}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Status</legend>
            <div className="mt-1">
              {STATUS_CHOICES.map((status) => (
                <label key={status} className={row}>
                  <input
                    type="radio"
                    name={`${id}-status`}
                    className={box}
                    checked={draft.status === status}
                    onChange={() => setDraft({ ...draft, status })}
                  />
                  {STATUS_FILTER_LABELS[status]}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Flags</legend>
            <div className="mt-1">
              {flagFiltersFor(admin).map((flag) => (
                <label key={flag} className={row}>
                  <input
                    type="checkbox"
                    className={box}
                    checked={draft.flag.includes(flag)}
                    onChange={(event) =>
                      setDraft({ ...draft, flag: toggle(draft.flag, flag, event.target.checked) })
                    }
                  />
                  {FLAG_LABELS[flag]}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset aria-describedby={error ? `${id}-error` : undefined}>
            <legend className="text-body-4 font-medium text-neutral-1">Joined between</legend>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${id}-from`} className="block text-body-5 text-neutral-2">
                  From
                </label>
                <input
                  id={`${id}-from`}
                  type="date"
                  value={draft.joinedFrom ?? ''}
                  onChange={(event) => {
                    setError(null);
                    setDraft({ ...draft, joinedFrom: event.target.value || undefined });
                  }}
                  className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4"
                />
              </div>
              <div>
                <label htmlFor={`${id}-to`} className="block text-body-5 text-neutral-2">
                  To
                </label>
                <input
                  id={`${id}-to`}
                  type="date"
                  value={draft.joinedTo ?? ''}
                  aria-invalid={error ? true : undefined}
                  onChange={(event) => {
                    setError(null);
                    setDraft({ ...draft, joinedTo: event.target.value || undefined });
                  }}
                  className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4 aria-invalid:border-destructive"
                />
              </div>
            </div>
            {error ? (
              <p id={`${id}-error`} className="mt-1 text-body-5 font-medium text-destructive">
                {error}
              </p>
            ) : null}
          </fieldset>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Last seen</legend>
            <div className="mt-1">
              {SEEN_CHOICES.map((seen) => (
                <label key={seen} className={row}>
                  <input
                    type="radio"
                    name={`${id}-seen`}
                    className={box}
                    checked={draft.seen === seen}
                    onChange={() => setDraft({ ...draft, seen })}
                  />
                  {SEEN_LABELS[seen]}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-wrap gap-3 border-t border-neutral-6 pt-4">
            <Button type="submit" size="touch">
              Show accounts
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="touch"
              onClick={() => setDraft({ ...draft, ...NO_FILTERS })}
            >
              Clear filters
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

// ------------------------------------------------------------------ rows

const MATCH_ICONS: Record<NonNullable<UserRow['match']>['kind'], LucideIcon> = {
  order: Package,
  phone: Phone,
  id: Fingerprint,
};

function MatchLine({ match }: { match: UserRow['match'] }) {
  if (!match) return null;
  const Icon = MATCH_ICONS[match.kind];
  return (
    <p className="mt-1 flex items-center gap-1.5 text-body-5 text-neutral-1">
      <Icon className="size-3.5 shrink-0 text-neutral-3" aria-hidden />
      {match.words}
    </p>
  );
}

function SeenCell({ row }: { row: UserRow }) {
  return row.activeNow ? (
    <OnlineLine state="online" words={row.lastSeenWords} />
  ) : (
    <span>{row.lastSeenWords}</span>
  );
}

function OrdersWords({ row, staffTab }: { row: UserRow; staffTab: boolean }) {
  const cell = ordersCell(row, staffTab);
  return (
    <span className="tabular-nums">
      {cell.sr ? (
        <>
          <span aria-hidden>{cell.main}</span>
          <span className="sr-only">{cell.sr}</span>
        </>
      ) : (
        cell.main
      )}
      {cell.second ? <span className="block text-neutral-3">{cell.second}</span> : null}
    </span>
  );
}

function FlagsCell({ row, compact }: { row: UserRow; compact: boolean }) {
  if (row.flags === null) {
    return <span className="text-body-5 text-neutral-3">Hidden for demo staff</span>;
  }
  return <FlagTags flags={row.flags} layout={compact ? 'compact' : 'stacked'} />;
}

/** A changed row's 600 ms wash (none under reduced motion); nothing is announced. */
function useWash(ref: React.RefObject<HTMLElement | null>, stamp: number) {
  useMotion(
    (motion) => {
      if (!ref.current || stamp === 0 || motion.reduced) return;
      motion.fromTo(
        ref.current,
        { backgroundColor: 'var(--color-neutral-7)' },
        {
          backgroundColor: 'rgba(255,255,255,0)',
          duration: 0.6,
          ease: 'power1.out',
          clearProps: 'backgroundColor',
        },
      );
    },
    { scope: ref, dependencies: [stamp] },
  );
}

const helper = createColumnHelper<typeof features, UserRow>();
const features = tableFeatures({});

type Opener = (row: UserRow, kind: AccountDialogKind, opener: HTMLElement | null) => void;

function TableRow({ row, cells, stamp }: { row: UserRow; cells: ReactNode; stamp: number }) {
  const ref = useRef<HTMLTableRowElement>(null);
  useWash(ref, stamp);
  return (
    <tr ref={ref} data-user-row={row.id} className="border-t border-neutral-6 align-top">
      {cells}
    </tr>
  );
}

function ResultsTable({
  page,
  query,
  admin,
  busy,
  skeleton,
  washes,
  onOpen,
}: {
  page: UsersPage;
  query: UsersQuery;
  admin: boolean;
  busy: boolean;
  skeleton: boolean;
  washes: ReadonlyMap<string, number>;
  onOpen: Opener;
}) {
  const staffTab = page.query.tab === 'staff';
  const columns = useMemo(
    () =>
      helper.columns([
        helper.display({ id: 'account', header: 'Account' }),
        helper.display({ id: 'role', header: 'Role' }),
        helper.display({ id: 'status', header: 'Status' }),
        helper.display({ id: 'joined', header: 'Joined' }),
        helper.display({ id: 'seen', header: 'Last seen' }),
        helper.display({ id: 'orders', header: staffTab ? 'Cases held' : 'Orders' }),
        helper.display({ id: 'flags', header: 'Flags' }),
        helper.display({ id: 'actions', header: 'Actions' }),
      ]),
    [staffTab],
  );
  const table = useTable({ features, columns, data: page.rows, getRowId: (row) => row.id });
  const sortOf = (id: string): UsersQuery['sort'] | null =>
    id === 'account'
      ? 'name'
      : id === 'joined'
        ? 'joined'
        : id === 'seen'
          ? 'seen'
          : id === 'orders' && !staffTab
            ? 'orders'
            : null;
  const width: Record<string, string> = {
    // Design 1.4 (corrected after review S1): the chips fit; a long status wraps in its fill.
    account: 'w-[32%] xl:w-[22%]',
    role: 'hidden xl:table-cell xl:w-[15%]',
    status: 'w-[20%] xl:w-[18%]',
    joined: 'hidden xl:table-cell xl:w-[9%]',
    seen: 'w-[14%] xl:w-[9%]',
    orders: 'w-[12%] xl:w-[9%] text-right',
    flags: 'w-[22%] xl:w-[18%]',
    actions: 'w-14',
  };
  const sortName = (id: string, label: string) => {
    const sort = sortOf(id);
    if (!sort || query.sort !== sort) return label;
    return `${label}, sorted ${query.dir === 'asc' ? (sort === 'name' ? 'A to Z' : 'oldest first') : sort === 'name' ? 'Z to A' : 'newest first'}`;
  };
  return (
    <div className="relative overflow-hidden rounded-2xl border border-neutral-6 bg-white">
      {busy ? <BusyBar /> : null}
      <table className="w-full table-fixed" aria-busy={busy || skeleton || undefined}>
        <caption className="sr-only">{page.captionWords}</caption>
        <thead className="bg-neutral-7">
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => {
                const id = header.column.id;
                const sort = sortOf(id);
                const label = String(header.column.columnDef.header ?? '');
                const ariaSort = sort
                  ? query.sort === sort
                    ? query.dir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none'
                  : undefined;
                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={ariaSort}
                    className={cn(
                      'h-11 px-3 text-left text-body-5 font-medium text-neutral-3',
                      width[id],
                    )}
                  >
                    {sort ? (
                      <SortHeaderButton
                        active={query.sort === sort}
                        dir={query.dir}
                        onSort={() => navigateTo(withSort(query, sort))}
                      >
                        <span aria-hidden>{label}</span>
                        <span className="sr-only">{sortName(id, label)}</span>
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
        <tbody>
          {skeleton
            ? Array.from({ length: 10 }, (_, index) => (
                <tr key={index} aria-hidden className="border-t border-neutral-6">
                  {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label */}
                  <td colSpan={8} className="px-3 py-2">
                    <div className="h-12 rounded-lg bg-neutral-7 motion-safe:animate-skeleton" />
                  </td>
                </tr>
              ))
            : table.getRowModel().rows.map(({ original: row }) => (
                <TableRow
                  key={row.id}
                  row={row}
                  stamp={washes.get(row.id) ?? 0}
                  cells={
                    <>
                      <td className="px-3 py-3 text-body-5 text-neutral-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <Link
                            href={accountHref(row.id)}
                            data-row-link={row.id}
                            className="inline-flex min-h-6 items-center text-body-4 font-medium text-neutral-1 underline-offset-4 [overflow-wrap:anywhere] hover:underline"
                          >
                            {row.name}
                          </Link>
                          <AccountMarks demo={row.demo} sample={row.sample} you={row.you} />
                        </div>
                        <p className="text-body-5 text-neutral-3 [overflow-wrap:anywhere]">
                          {row.email}
                        </p>
                        {row.match ? (
                          <MatchLine match={row.match} />
                        ) : (
                          <p className="mt-1 text-body-5 text-neutral-3 xl:hidden">
                            {row.roleWords} · joined {row.joinedWords}
                          </p>
                        )}
                      </td>
                      <td className="hidden px-3 py-3 xl:table-cell">
                        <RoleChip kind={row.roleKind} words={row.roleWords} wrap />
                      </td>
                      <td className="px-3 py-3">
                        <AccountStatusChip
                          kind={row.statusKind}
                          words={row.statusWords}
                          spoken={row.statusSpokenWords}
                          wrap
                        />
                      </td>
                      <td className="hidden px-3 py-3 text-body-5 text-neutral-1 tabular-nums xl:table-cell">
                        {row.joinedWords}
                      </td>
                      <td className="px-3 py-3 text-body-5 text-neutral-1">
                        <SeenCell row={row} />
                      </td>
                      <td className="px-3 py-3 text-right text-body-5 text-neutral-1">
                        <OrdersWords row={row} staffTab={staffTab} />
                      </td>
                      <td className="px-3 py-3">
                        <span className="xl:hidden">
                          <FlagsCell row={row} compact />
                        </span>
                        <span className="hidden xl:block">
                          <FlagsCell row={row} compact={false} />
                        </span>
                      </td>
                      <td className="px-1 py-1.5">
                        <UserRowMenu
                          row={row}
                          admin={admin}
                          onOpen={(kind, opener) => onOpen(row, kind, opener)}
                        />
                      </td>
                    </>
                  }
                />
              ))}
        </tbody>
      </table>
    </div>
  );
}

function Card({
  row,
  admin,
  staffTab,
  stamp,
  onOpen,
}: {
  row: UserRow;
  admin: boolean;
  staffTab: boolean;
  stamp: number;
  onOpen: Opener;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useWash(ref, stamp);
  return (
    <li ref={ref} className="relative rounded-2xl border border-neutral-6 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <Link
          href={accountHref(row.id)}
          data-row-link={row.id}
          className="inline-flex min-h-11 min-w-0 items-center text-body-3 font-semibold text-neutral-1 [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid"
        >
          {row.name}
        </Link>
        <UserRowMenu
          row={row}
          admin={admin}
          className="relative z-10 -mt-1 -mr-2 shrink-0"
          onOpen={(kind, opener) => onOpen(row, kind, opener)}
        />
      </div>
      <p className="mt-0.5 text-body-5 text-neutral-3 [overflow-wrap:anywhere]">{row.email}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <AccountStatusChip
          kind={row.statusKind}
          words={row.statusWords}
          spoken={row.statusSpokenWords}
        />
        <RoleChip kind={row.roleKind} words={row.roleWords} />
        <AccountMarks demo={row.demo} sample={row.sample} you={row.you} />
      </div>
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-body-5 text-neutral-1 tabular-nums">
        <span>Joined {row.joinedWords}</span>
        <SeenCell row={row} />
        <OrdersWords row={row} staffTab={staffTab} />
      </p>
      {row.flags === null ? (
        <p className="mt-2 text-body-5 text-neutral-3">Hidden for demo staff</p>
      ) : row.flags.length > 0 ? (
        <div className="mt-2">
          <FlagTags flags={row.flags} layout="wrap" />
        </div>
      ) : null}
      {row.match ? (
        <div className="mt-2">
          <MatchLine match={row.match} />
        </div>
      ) : null}
    </li>
  );
}

function ResultCards({
  page,
  admin,
  skeleton,
  washes,
  onOpen,
}: {
  page: UsersPage;
  admin: boolean;
  skeleton: boolean;
  washes: ReadonlyMap<string, number>;
  onOpen: Opener;
}) {
  if (skeleton) {
    return (
      <ul aria-busy className="space-y-3">
        {Array.from({ length: 10 }, (_, index) => (
          <li key={index} className="h-36 rounded-2xl bg-neutral-7 motion-safe:animate-skeleton" />
        ))}
      </ul>
    );
  }
  return (
    <ul className="space-y-3">
      {page.rows.map((row) => (
        <Card
          key={row.id}
          row={row}
          admin={admin}
          staffTab={page.query.tab === 'staff'}
          stamp={washes.get(row.id) ?? 0}
          onOpen={onOpen}
        />
      ))}
    </ul>
  );
}

function Pager({ page, query }: { page: UsersPage; query: UsersQuery }) {
  if (page.total === 0) return null;
  const from = (page.page - 1) * page.pageSize + 1;
  const to = Math.min(page.total, page.page * page.pageSize);
  const link = (target: number, label: 'Previous' | 'Next', end: boolean) => {
    const icon =
      label === 'Previous' ? (
        <ChevronLeft className="size-4" aria-hidden />
      ) : (
        <ChevronRight className="size-4" aria-hidden />
      );
    return end ? (
      <Button
        type="button"
        variant="outline"
        size="touch"
        aria-disabled
        className={BLOCKED_BUTTON_CLASS}
      >
        {label === 'Previous' ? icon : null}
        {label}
        {label === 'Next' ? icon : null}
      </Button>
    ) : (
      <Button asChild variant="outline" size="touch" className="bg-white">
        <ListLink query={withPage(query, target)}>
          {label === 'Previous' ? icon : null}
          {label}
          {label === 'Next' ? icon : null}
        </ListLink>
      </Button>
    );
  };
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-body-5 text-neutral-3 tabular-nums">
        Showing {from.toLocaleString('en-US')}–{to.toLocaleString('en-US')} of{' '}
        {page.total.toLocaleString('en-US')}
      </p>
      {page.pageCount > 1 ? (
        <div className="flex items-center gap-2">
          {link(page.page - 1, 'Previous', page.page <= 1)}
          <span className="text-body-5 text-neutral-2 tabular-nums">
            Page {page.page} of {page.pageCount}
          </span>
          {link(page.page + 1, 'Next', page.page >= page.pageCount)}
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ the page

interface OpenDialog {
  kind: AccountDialogKind;
  row: UserRow;
  opener: HTMLElement | null;
}

/** Same-query refreshes keep the rows where they were (A86.8); a new query replaces them. */
function useStableRows(page: UsersPage, placeholder: boolean) {
  const key = JSON.stringify(page.query);
  const [held, setHeld] = useState<{ key: string; source: UsersPage; page: UsersPage }>({
    key,
    source: page,
    page,
  });
  if (!placeholder && held.source !== page) {
    if (held.key !== key) {
      setHeld({ key, source: page, page });
    } else {
      // Rows that stop matching stay where they are; fresh rows replace theirs in place.
      const fresh = new Map(page.rows.map((row) => [row.id, row]));
      setHeld({
        key,
        source: page,
        page: { ...page, rows: held.page.rows.map((row) => fresh.get(row.id) ?? row) },
      });
    }
  }
  return held.key === key || placeholder ? held.page : page;
}

export function UsersList({
  initial,
  serverNotice = null,
}: {
  initial: UsersPage;
  /** The first page's refusal (too many searches), shown above the results. */
  serverNotice?: string | null;
}) {
  const shell = useStaffShell();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const ended = useSessionEnded();
  const admin = shell.user.role === 'admin';
  const query = useMemo(() => queryOf(new URLSearchParams(params.toString())), [params]);
  const list = useUsersList(query, initial, !ended);
  const raw = list.data ?? initial;
  const pending = list.isPlaceholderData && list.isFetching;
  const page = useStableRows(raw, list.isPlaceholderData);
  const pageChanging = pending && raw.page !== query.page;
  const skeleton = useSkeletonFlag(pageChanging);
  const failed = list.isError && (list.isPlaceholderData || !list.data);
  const filtersRef = useRef<HTMLButtonElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [washes, setWashes] = useState<ReadonlyMap<string, number>>(new Map());

  if (signedOutError(list.error) && !ended) markSessionEnded();

  // Live (A86.8): a changed account's row and the counts refresh; the row washes once.
  const onChanged = ({ id }: { id: string }) => {
    if (!page.rows.some((row) => row.id === id)) {
      void queryClient.invalidateQueries({ queryKey: userKeys.list(query) });
      return;
    }
    void list.refetch().then(() => setWashes((current) => new Map(current).set(id, Date.now())));
  };
  // The demo admin hears changes too (review): its rows are masked, the channel carries ids only.
  const live = usersLiveChannels(shell.user.role, ended);
  useChannelEvent(live.users ? channels.users : null, 'users.changed', onChanged);
  useChannelEvent(live.staff ? channels.usersStaff : null, 'users.changed', onChanged);

  // A changed search, filter or tab reads the new count once.
  const announced = useRef(filterKeyOf(query));
  useEffect(() => {
    if (list.isPlaceholderData || !list.data) return;
    const key = filterKeyOf(list.data.query);
    if (key === announced.current) return;
    announced.current = key;
    announce(list.data.countWords);
  }, [list.data, list.isPlaceholderData]);

  const failure = list.error instanceof UsersReadError ? list.error.failure : null;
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
        {limited && failure ? failure.message : "We couldn't load accounts. Try again."}
      </FormAlert>
    );
  } else if (page.total === 0 && !skeleton && !pending) {
    const bannedEmpty = page.query.tab === 'banned' && !page.query.q && !hasFilters(page.query);
    results = (
      <div className="rounded-2xl border border-neutral-6 bg-white px-4 py-10">
        {bannedEmpty ? (
          <EmptyState
            illustration="noData"
            illustrationSize="compact"
            title="Nobody is banned."
            description="Banned accounts show here."
            action={
              <Button asChild variant="outline" size="touch">
                <ListLink query={withTab(query, 'all')}>See all accounts</ListLink>
              </Button>
            }
          />
        ) : (
          <EmptyState
            title={
              page.query.q
                ? `No accounts match "${page.query.q}".`
                : 'No accounts match these filters.'
            }
            description="Check the spelling, or search by email, phone or order number."
            action={
              <Button asChild variant="outline" size="touch">
                <ListLink
                  query={
                    page.query.q ? withFilters(query, { q: '' }) : withFilters(query, NO_FILTERS)
                  }
                >
                  {page.query.q ? 'Clear search' : 'Clear filters'}
                </ListLink>
              </Button>
            }
          />
        )}
      </div>
    );
  } else {
    const open: Opener = (row, kind, opener) => setDialog({ kind, row, opener });
    results = (
      <>
        <div className="hidden lg:block">
          <ResultsTable
            page={page}
            query={query}
            admin={admin}
            busy={pending && !pageChanging}
            skeleton={skeleton}
            washes={washes}
            onOpen={open}
          />
        </div>
        <div className="lg:hidden" aria-busy={pending || undefined}>
          <ResultCards
            page={page}
            admin={admin}
            skeleton={skeleton}
            washes={washes}
            onOpen={open}
          />
        </div>
      </>
    );
  }

  return (
    <AdminPage title="Users">
      <div className="space-y-4 px-4 pt-4 pb-10 lg:px-6">
        <Tabs query={query} counts={page.counts} />
        <Toolbar query={query} filtersRef={filtersRef} onFilters={() => setFiltersOpen(true)} />
        <ActiveFilters query={query} />
        {serverNotice && !list.isPlaceholderData && list.data === initial ? (
          <FormAlert variant="error">{serverNotice}</FormAlert>
        ) : null}
        <div>{results}</div>
        {failed ? null : <Pager page={page} query={query} />}
      </div>
      <FiltersSheet
        open={filtersOpen}
        query={query}
        admin={admin}
        onClose={(next) => {
          setFiltersOpen(false);
          if (next) navigateTo(next);
          requestAnimationFrame(() => filtersRef.current?.focus());
        }}
      />
      {dialog && !ended ? (
        <AccountDialog
          key={`${dialog.row.id}-${dialog.kind}`}
          kind={dialog.kind}
          userId={dialog.row.id}
          name={dialog.row.name}
          initial={null}
          timeZone={shell.timeZone}
          from="list"
          onClose={() => setDialog(null)}
          onCloseFocus={() => {
            const opener = dialog.opener;
            if (opener?.isConnected) {
              opener.focus();
              return true;
            }
            return false;
          }}
          onDone={(done) => {
            const row = dialog.row;
            setDialog(null);
            void queryClient.invalidateQueries({ queryKey: userKeys.all });
            showBoardNotice(
              done.notice,
              done.ban
                ? {
                    action: {
                      label: 'Undo',
                      onSelect: () => setDialog({ kind: 'undo', row, opener: null }),
                    },
                  }
                : {},
            );
          }}
        />
      ) : null}
    </AdminPage>
  );
}
