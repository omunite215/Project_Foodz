'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table';
import {
  Check,
  Images,
  MessageSquareText,
  Search,
  ShieldBan,
  ShieldCheck,
  Siren,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { supportQueueAction } from '@/server/modules/support/staff-actions';
import type {
  QueueRow,
  SupportQueuePage,
  SupportQueueQuery,
} from '@/server/modules/support/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { FormAlert } from '@/components/forms/form-alert';
import { BusyBar } from '@/components/partner-review/partners-list';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { callAction } from '@/lib/action-result';
import {
  activeChips,
  caseCountWords,
  clearFilters,
  filterCount,
  KIND_LABELS,
  KIND_ORDER,
  queueCaption,
  queueHref,
  queueQueryFromSearch,
  REASON_GROUPS,
  sentWords,
  showingWords,
  TAB_LABELS,
  TAB_ORDER,
  WHO_LABELS,
} from '@/lib/admin/support-text';
import { announce } from '@/lib/announce';
import { isSitePath } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { SUPPORT_KEYS } from '../use-support-badge';
import { DueBlock, DUE_EDGE } from './due-block';

/*
 * The support queue (F10 design 3.3 to 3.5): tabs, kinds and a toolbar in the address; the
 * server's order (urgent first, then due); a table from lg and cards below with the due timer
 * first. Live on `support.changed` (through the badge hook), and every 30 s so the due words move.
 */

const FLAG_WORDS: Record<QueueRow['flags'][number], string> = {
  'frequent-requests': 'Frequent requests',
  'high-refunds': 'High refunds',
  'never-arrived-repeat': 'Never arrived twice',
  'courier-flagged': 'Courier flagged',
  'account-banned': 'Account banned',
};

const caseHref = (caseId: string): Route => {
  const href = `/admin/support/${caseId}`;
  return isSitePath(href) ? href : '/admin/support';
};
const orderHref = (orderId: string): Route => {
  const href = `/admin/orders/${orderId}`;
  return isSitePath(href) ? href : '/admin/orders';
};

const LINK_LOOK =
  'inline-flex h-11 items-center gap-1.5 rounded-lg border border-neutral-6 bg-white px-4 text-button-2 text-neutral-1 hover:bg-neutral-7';
const LINK_CURRENT = 'border-2 border-brand-strong bg-brand-soft px-[15px]';

export function SupportQueue({ initial }: { initial: SupportQueuePage }) {
  const router = useRouter();
  const search = useSearchParams();
  const shell = useStaffShell();
  const query = queueQueryFromSearch(search);
  const key = queueHref(query);
  const initialKey = queueHref(initial.query);
  const changed = useRef(false);
  const id = useId();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersButton = useRef<HTMLButtonElement>(null);

  const result = useQuery({
    queryKey: [...SUPPORT_KEYS.queue, key],
    initialData: key === initialKey ? initial : undefined,
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
    queryFn: async () => {
      const outcome = await callAction(() => supportQueueAction(query));
      if (!outcome.ok) throw new Error(outcome.error.message);
      return outcome.data;
    },
  });
  const page = result.data;
  const busy = result.isFetching && result.isPlaceholderData;

  // A change returns to page 1 and announces the count once, when the answer lands (design 3.3).
  useEffect(() => {
    if (!changed.current || !page || result.isPlaceholderData) return;
    changed.current = false;
    announce(caseCountWords(page.total));
  }, [page, result.isPlaceholderData]);

  const go = (next: SupportQueueQuery, resetPage = true) => {
    changed.current = true;
    router.replace(queueHref(resetPage ? { ...next, page: 1 } : next), { scroll: false });
  };

  const tabs = TAB_ORDER.filter((tab) => tab !== 'admin' || shell.user.role === 'admin');
  const counts = page?.counts;
  const tabLabel = (tab: (typeof TAB_ORDER)[number]) =>
    tab === 'closed' || !counts ? TAB_LABELS[tab] : `${TAB_LABELS[tab]} ${counts[tab]}`;
  const kindLabel = (kind: (typeof KIND_ORDER)[number]) => {
    const count = page?.kindCounts[kind] ?? 0;
    const flagged =
      kind === 'about' && (page?.flaggedCouriers ?? 0) > 0
        ? ` · ${page?.flaggedCouriers} courier flagged`
        : '';
    return `${KIND_LABELS[kind]} ${count}${flagged}`;
  };
  const chips = activeChips(query);
  const filters = filterCount(query);

  return (
    <AdminPage title="Support">
      <div className="space-y-4 px-4 pt-4 pb-10 lg:px-6">
        {/* Tabs (design 3.3): links from md, a native select below. */}
        <nav aria-label="Cases" className="hidden border-b border-neutral-6 md:block">
          <ul className="-mb-px flex flex-wrap gap-x-6">
            {tabs.map((tab) => {
              const current = query.tab === tab;
              return (
                <li key={tab}>
                  <Link
                    href={queueHref({ ...query, tab, page: 1 })}
                    aria-current={current ? 'page' : undefined}
                    scroll={false}
                    onClick={() => {
                      changed.current = true;
                    }}
                    className={cn(
                      'inline-flex h-12 items-center border-b-2 text-button-2 font-medium tabular-nums',
                      current
                        ? 'border-brand-strong text-neutral-1'
                        : 'border-transparent text-neutral-3 hover:text-neutral-1',
                    )}
                  >
                    {tabLabel(tab)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 md:hidden">
          <label className="block text-body-5 font-medium text-neutral-2">
            Cases
            <select
              className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4 text-neutral-1"
              value={query.tab}
              onChange={(event) => {
                const tab = tabs.find((option) => option === event.target.value) ?? 'open';
                go({ ...query, tab });
              }}
            >
              {tabs.map((tab) => (
                <option key={tab} value={tab}>
                  {tab === 'closed' || !counts
                    ? TAB_LABELS[tab]
                    : `${TAB_LABELS[tab]} (${counts[tab]})`}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-body-5 font-medium text-neutral-2">
            Kind
            <select
              className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4 text-neutral-1"
              value={query.kind ?? ''}
              onChange={(event) => {
                const kind = KIND_ORDER.find((option) => option === event.target.value);
                go({ ...query, kind });
              }}
            >
              <option value="">All kinds</option>
              {KIND_ORDER.map((kind) => (
                <option key={kind} value={kind}>
                  {kindLabel(kind)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="hidden flex-wrap gap-2 md:flex">
          <legend className="sr-only">Kind</legend>
          {[undefined, ...KIND_ORDER].map((kind) => {
            const current = query.kind === kind;
            return (
              <Link
                key={kind ?? 'all'}
                href={queueHref({ ...query, kind, page: 1 })}
                aria-current={current ? 'true' : undefined}
                scroll={false}
                onClick={() => {
                  changed.current = true;
                }}
                className={cn(LINK_LOOK, current && LINK_CURRENT, 'tabular-nums')}
              >
                {current ? <Check className="size-4 text-brand-strong" aria-hidden /> : null}
                {kind ? kindLabel(kind) : 'All kinds'}
              </Link>
            );
          })}
        </fieldset>

        <div className="flex flex-wrap items-end gap-3">
          <form
            aria-label="Search cases"
            className="flex w-full items-end gap-2 md:w-auto"
            onSubmit={(event) => {
              event.preventDefault();
              const raw = new FormData(event.currentTarget).get('q');
              const q = typeof raw === 'string' ? raw.trim() : '';
              go({ ...query, q });
            }}
          >
            <label className="block min-w-0 flex-1 text-body-5 font-medium text-neutral-2 md:w-72">
              Search cases
              <input
                name="q"
                type="search"
                defaultValue={query.q}
                aria-describedby={`${id}-search`}
                className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4 text-neutral-1"
              />
            </label>
            <span id={`${id}-search`} className="sr-only">
              Case number, order number, name or email
            </span>
            <Button
              type="submit"
              variant="outline"
              size="icon-touch"
              className="bg-white"
              aria-label="Search"
            >
              <Search className="size-4" aria-hidden />
            </Button>
          </form>
          <fieldset className="hidden flex-wrap gap-2 md:flex">
            <legend className="sr-only">Who has it</legend>
            {(['anyone', 'me', 'unassigned'] as const).map((who) => {
              const current = query.who === who;
              return (
                <Link
                  key={who}
                  href={queueHref({ ...query, who, page: 1 })}
                  aria-current={current ? 'true' : undefined}
                  scroll={false}
                  onClick={() => {
                    changed.current = true;
                  }}
                  className={cn(LINK_LOOK, current && LINK_CURRENT)}
                >
                  {current ? <Check className="size-4 text-brand-strong" aria-hidden /> : null}
                  {WHO_LABELS[who]}
                </Link>
              );
            })}
          </fieldset>
          <label className="block text-body-5 font-medium text-neutral-2 md:hidden">
            Who has it
            <select
              className="mt-1 h-11 rounded-lg border border-neutral-4 bg-white px-3 text-body-4 text-neutral-1"
              value={query.who}
              onChange={(event) => {
                const who = (['anyone', 'me', 'unassigned'] as const).find(
                  (option) => option === event.target.value,
                );
                go({ ...query, who: who ?? 'anyone' });
              }}
            >
              <option value="anyone">Anyone</option>
              <option value="me">Me</option>
              <option value="unassigned">Unassigned</option>
            </select>
          </label>
          <Button
            ref={filtersButton}
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            onClick={() => setFiltersOpen(true)}
          >
            <SlidersHorizontal className="size-4" aria-hidden />
            {filters > 0 ? `Filters · ${filters}` : 'Filters'}
          </Button>
        </div>
        {chips.length > 0 ? (
          <ul className="flex flex-wrap items-center gap-2">
            {chips.map((chip) => (
              <li key={chip.key}>
                <button
                  type="button"
                  aria-label={`Remove filter: ${chip.label}`}
                  onClick={() => go(chip.without)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-neutral-6 bg-white px-3 text-body-5 text-neutral-1 hover:bg-neutral-7"
                >
                  {chip.label}
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            ))}
            <li>
              <button
                type="button"
                onClick={() => go(clearFilters(query))}
                className="inline-flex h-11 items-center text-button-2 font-medium text-neutral-1 underline underline-offset-4"
              >
                Clear all
              </button>
            </li>
          </ul>
        ) : null}

        <div className="relative">
          {busy ? <BusyBar /> : null}
          {result.isError && !page ? (
            <FormAlert
              variant="error"
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="touch"
                  className="bg-white"
                  onClick={() => void result.refetch()}
                >
                  Try again
                </Button>
              }
            >
              We couldn&apos;t load the cases. Try again.
            </FormAlert>
          ) : page ? (
            <QueueResults
              page={page}
              query={query}
              timeZone={shell.timeZone}
              onClear={() => go(clearFilters({ ...query, q: '' }))}
            />
          ) : null}
        </div>
        {page && page.pageCount > 1 ? (
          <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-body-5 text-neutral-3 tabular-nums">
              {showingWords(page.page, page.pageSize, page.total)}
            </p>
            <div className="flex gap-2">
              {page.page > 1 ? (
                <Button asChild variant="outline" size="touch" className="bg-white">
                  <Link href={queueHref({ ...query, page: page.page - 1 })} scroll={false}>
                    Previous page
                  </Link>
                </Button>
              ) : null}
              {page.page < page.pageCount ? (
                <Button asChild variant="outline" size="touch" className="bg-white">
                  <Link href={queueHref({ ...query, page: page.page + 1 })} scroll={false}>
                    Next page
                  </Link>
                </Button>
              ) : null}
            </div>
          </nav>
        ) : page && page.total > 0 ? (
          <p className="text-body-5 text-neutral-3 tabular-nums">
            {showingWords(page.page, page.pageSize, page.total)}
          </p>
        ) : null}
      </div>
      <FiltersSheet
        open={filtersOpen}
        query={query}
        onClose={(next) => {
          setFiltersOpen(false);
          if (next) go(next);
          requestAnimationFrame(() => filtersButton.current?.focus());
        }}
      />
    </AdminPage>
  );
}

function QueueResults({
  page,
  query,
  timeZone,
  onClear,
}: {
  page: SupportQueuePage;
  query: SupportQueueQuery;
  timeZone: string;
  onClear: () => void;
}) {
  const now = new Date(page.asOf);
  const filtered =
    filterCount(query) > 0 || query.q !== '' || query.kind !== undefined || query.who !== 'anyone';
  if (page.rows.length === 0) {
    if (filtered) {
      return (
        <EmptyState
          size="section"
          title="No matching cases"
          description="No cases match this search or these filters."
          action={
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={onClear}
            >
              Clear filters
            </Button>
          }
        />
      );
    }
    return query.tab === 'closed' ? (
      <EmptyState
        size="section"
        title="No closed cases yet."
        description="Decided cases show up here."
      />
    ) : (
      <EmptyState
        size="section"
        illustration="noData"
        illustrationSize="compact"
        title="Nothing waiting"
        description="New cases show up here as they come in."
        action={
          <Button asChild variant="outline" size="touch" className="bg-white">
            <Link href={queueHref({ ...query, tab: 'closed', page: 1 })}>See closed cases</Link>
          </Button>
        }
      />
    );
  }
  return (
    <>
      <div className="hidden lg:block">
        <QueueTable page={page} now={now} timeZone={timeZone} />
      </div>
      <ul className="space-y-3 lg:hidden">
        {page.rows.map((row) => (
          <QueueCard key={row.caseId} row={row} now={now} timeZone={timeZone} />
        ))}
      </ul>
    </>
  );
}

function CaseWords({ row }: { row: QueueRow }) {
  return (
    <>
      {row.urgent ? (
        <span className="mr-2 inline-flex h-6 items-center gap-1 rounded-md bg-tag-4-bg px-2 align-middle text-caption font-medium text-neutral-1">
          <Siren className="size-3 text-destructive" aria-hidden />
          Urgent
        </span>
      ) : null}
      {row.refundFailed
        ? `Refund failed · ${formatCents(row.refundFailed.cents)}`
        : row.reasonsWords}
    </>
  );
}

const formatCents = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function HolderWords({ row }: { row: QueueRow }) {
  if (row.needsAdmin) {
    return (
      <span className="inline-flex h-6 items-center gap-1 rounded-md bg-tag-3-bg px-2 text-caption font-medium text-neutral-1">
        <ShieldCheck className="size-3.5 text-tag-3" aria-hidden />
        Needs an admin
      </span>
    );
  }
  if (!row.holder) return <span className="text-neutral-3">Unassigned</span>;
  return (
    <span>
      {row.holder.name}
      {row.holder.idle ? ' · idle 1 h' : ''}
    </span>
  );
}

function Flags({ row }: { row: QueueRow }) {
  if (row.flags.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-wrap gap-1.5">
      {row.flags.map((flag) =>
        flag === 'account-banned' ? (
          <li
            key={flag}
            className="inline-flex h-6 items-center gap-1 rounded-md bg-tag-4-bg px-2 text-caption font-medium text-neutral-1"
          >
            <ShieldBan className="size-3 text-destructive" aria-hidden />
            {FLAG_WORDS[flag]}
          </li>
        ) : (
          <li
            key={flag}
            className="inline-flex h-6 items-center rounded-md bg-tag-6-bg px-2 text-caption font-medium text-neutral-1"
          >
            {FLAG_WORDS[flag]}
          </li>
        ),
      )}
    </ul>
  );
}

const HEADERS: Record<string, string> = {
  due: 'Due',
  case: 'Case',
  order: 'Order',
  from: 'From',
  asked: 'Asked',
  holder: 'Has it',
  sent: 'Sent',
};
const features = tableFeatures({});
const column = createColumnHelper<typeof features, QueueRow>();

/** The table's columns (design 3.4), built outside render so the cells keep their identity. */
function queueColumns(now: Date, timeZone: string) {
  return [
    column.display({
      id: 'due',
      header: 'Due',
      cell: ({ row }) => (
        <DueBlock due={row.original.due} failed={row.original.refundFailed !== null} />
      ),
    }),
    column.display({
      id: 'case',
      header: 'Case',
      cell: ({ row }) => {
        const item = row.original;
        return (
          <>
            <Link
              href={caseHref(item.caseId)}
              className="text-body-4 font-medium text-neutral-1 underline-offset-4 hover:underline"
            >
              <CaseWords row={item} />
            </Link>
            <p className="text-body-5 text-neutral-3 tabular-nums">
              Case {item.number}
              <span className="xl:hidden"> · sent {sentWords(item.sentAt, now, timeZone)}</span>
              {item.photoCount > 0
                ? ` · ${item.photoCount} photo${item.photoCount === 1 ? '' : 's'}`
                : ''}
              {item.customerReplied ? (
                <>
                  {' · '}
                  <MessageSquareText className="inline size-3.5 align-[-2px]" aria-hidden />{' '}
                  Customer replied
                </>
              ) : null}
            </p>
            <Flags row={item} />
          </>
        );
      },
    }),
    column.display({
      id: 'order',
      header: 'Order',
      cell: ({ row }) => (
        <Link href={orderHref(row.original.orderId)} className="underline underline-offset-4">
          {row.original.orderNumber}
        </Link>
      ),
    }),
    column.display({ id: 'from', header: 'From', cell: ({ row }) => row.original.fromWords }),
    column.display({
      id: 'asked',
      header: 'Asked',
      cell: ({ row }) =>
        row.original.masked ? 'Hidden for demo staff' : (row.original.askedWords ?? '—'),
    }),
    column.display({
      id: 'holder',
      header: 'Has it',
      cell: ({ row }) => <HolderWords row={row.original} />,
    }),
    column.display({
      id: 'sent',
      header: 'Sent',
      cell: ({ row }) => sentWords(row.original.sentAt, now, timeZone),
    }),
  ];
}

function QueueTable({
  page,
  now,
  timeZone,
}: {
  page: SupportQueuePage;
  now: Date;
  timeZone: string;
}) {
  const columns = useMemo(() => queueColumns(now, timeZone), [now, timeZone]);
  const table = useTable({
    features,
    columns,
    data: page.rows,
    getRowId: (row) => row.caseId,
  });
  const widths: Record<string, string> = {
    due: 'w-[17%] xl:w-[15%]',
    case: 'w-[35%] xl:w-[29%]',
    order: 'w-[9%] xl:w-[8%]',
    from: 'w-[14%] xl:w-[13%]',
    asked: 'w-[12%] xl:w-[11%] text-right',
    holder: 'w-[13%]',
    sent: 'hidden xl:table-cell xl:w-[11%]',
  };
  return (
    <div className="overflow-hidden rounded-2xl border border-neutral-6 bg-white">
      <table className="w-full table-fixed">
        <caption className="sr-only">{queueCaption(page.query.tab, page.total)}</caption>
        <thead className="bg-neutral-7">
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => (
                <th
                  key={header.id}
                  scope="col"
                  className={cn(
                    'h-11 px-3 text-left text-body-5 font-medium text-neutral-3',
                    widths[header.id],
                  )}
                >
                  {HEADERS[header.id]}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody className="divide-y divide-neutral-6">
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id} className="align-top">
              {row.getAllCells().map((cell, index) => (
                // A data cell, not a control.
                // oxlint-disable-next-line jsx-a11y/control-has-associated-label
                <td
                  key={cell.id}
                  className={cn(
                    'px-3 py-3 text-body-5 text-neutral-1 [overflow-wrap:anywhere]',
                    widths[cell.column.id],
                    index === 0 &&
                      cn(
                        'border-l-4',
                        DUE_EDGE[row.original.refundFailed ? 'late' : row.original.due.tone],
                      ),
                  )}
                >
                  <table.FlexRender cell={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function QueueCard({ row, now, timeZone }: { row: QueueRow; now: Date; timeZone: string }) {
  return (
    <li
      className={cn(
        'relative rounded-2xl border border-l-4 border-neutral-6 bg-white p-4',
        DUE_EDGE[row.refundFailed ? 'late' : row.due.tone],
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <DueBlock due={row.due} failed={row.refundFailed !== null} />
        <span className="text-body-5 text-neutral-3">
          <HolderWords row={row} />
        </span>
      </div>
      <p className="mt-2 text-body-3 font-semibold text-neutral-1 [overflow-wrap:anywhere]">
        <Link
          href={caseHref(row.caseId)}
          className="after:absolute after:inset-0 after:rounded-2xl"
        >
          <CaseWords row={row} />
        </Link>
      </p>
      <p className="mt-1 text-body-5 text-neutral-3 tabular-nums">
        Case {row.number} · {row.fromWords} · sent {sentWords(row.sentAt, now, timeZone)}
      </p>
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-body-5 text-neutral-1">
        {row.masked ? (
          <span>Hidden for demo staff</span>
        ) : row.askedWords ? (
          <span>{row.askedWords}</span>
        ) : null}
        {row.photoCount > 0 ? (
          <span className="inline-flex items-center gap-1">
            <Images className="size-3.5" aria-hidden />
            {row.photoCount} photo{row.photoCount === 1 ? '' : 's'}
          </span>
        ) : null}
        <Link
          href={orderHref(row.orderId)}
          className="relative z-10 inline-flex min-h-6 items-center underline underline-offset-4"
        >
          Order {row.orderNumber}
        </Link>
      </p>
      <Flags row={row} />
    </li>
  );
}

function FiltersSheet({
  open,
  query,
  onClose,
}: {
  open: boolean;
  query: SupportQueueQuery;
  onClose: (next: SupportQueueQuery | null) => void;
}) {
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
  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose(null))}>
      <SheetContent
        className="inset-x-0 bottom-0 max-h-[90dvh] overflow-y-auto rounded-t-2xl bg-white p-5 md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:w-[400px] md:rounded-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById('filters-title')?.focus();
        }}
      >
        <SheetTitle
          id="filters-title"
          tabIndex={-1}
          className="font-heading text-title-2 text-neutral-1 focus:outline-none"
        >
          Filters
        </SheetTitle>
        <SheetDescription className="sr-only">Narrow the cases in this tab.</SheetDescription>
        <form
          className="mt-4 space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.from && draft.to && draft.to < draft.from) {
              setError("The end date can't be before the start.");
              return;
            }
            onClose({ ...draft, page: 1 });
          }}
        >
          <label className="block text-body-4 font-medium text-neutral-1">
            Reason
            <select
              className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4"
              value={draft.reason ?? ''}
              onChange={(event) => setDraft({ ...draft, reason: event.target.value || undefined })}
            >
              <option value="">Any reason</option>
              {REASON_GROUPS.map((group) => (
                <optgroup key={group.kind} label={group.kind}>
                  {group.reasons.map((reason) => (
                    <option key={`${group.kind}-${reason.key}`} value={reason.key}>
                      {reason.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Paid by</legend>
            <div className="mt-2 flex flex-wrap gap-4">
              {([undefined, 'cash', 'card'] as const).map((paid) => (
                <label
                  key={paid ?? 'any'}
                  className="inline-flex min-h-11 items-center gap-2 text-body-4"
                >
                  <input
                    type="radio"
                    name="paid"
                    checked={draft.paid === paid}
                    onChange={() => setDraft({ ...draft, paid })}
                    className="size-5 accent-brand-strong"
                  />
                  {paid === 'cash' ? 'Cash' : paid === 'card' ? 'Card' : 'Any'}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Flags</legend>
            <label className="mt-2 flex min-h-11 items-center gap-2 text-body-4">
              <input
                type="checkbox"
                checked={draft.flaggedCustomer}
                onChange={(event) => setDraft({ ...draft, flaggedCustomer: event.target.checked })}
                className="size-5 accent-brand-strong"
              />
              Flagged customers
            </label>
            <label className="flex min-h-11 items-center gap-2 text-body-4">
              <input
                type="checkbox"
                checked={draft.flaggedCourier}
                onChange={(event) => setDraft({ ...draft, flaggedCourier: event.target.checked })}
                className="size-5 accent-brand-strong"
              />
              Flagged couriers
            </label>
          </fieldset>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Sent between</legend>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <label className="block text-body-5 text-neutral-2">
                From
                <input
                  type="date"
                  value={draft.from ?? ''}
                  onChange={(event) =>
                    setDraft({ ...draft, from: event.target.value || undefined })
                  }
                  className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-2 text-body-4"
                />
              </label>
              <label className="block text-body-5 text-neutral-2">
                To
                <input
                  type="date"
                  value={draft.to ?? ''}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'dates-error' : undefined}
                  onChange={(event) => setDraft({ ...draft, to: event.target.value || undefined })}
                  className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-2 text-body-4"
                />
              </label>
            </div>
            {error ? (
              <p id="dates-error" className="mt-2 text-body-5 font-medium text-destructive">
                {error}
              </p>
            ) : null}
          </fieldset>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" size="touch">
              Show cases
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="touch"
              onClick={() => setDraft(clearFilters(draft))}
            >
              Clear filters
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
