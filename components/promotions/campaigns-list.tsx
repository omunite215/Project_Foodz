'use client';

import { useQueryClient } from '@tanstack/react-query';
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table';
import { ChartGantt, List, Plus, WifiOff } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CampaignRow,
  CampaignsPage,
  CampaignsQuery,
  PlacementsNow,
  Timeline,
} from '@/server/modules/campaigns/schema';
import { clockZoneWords, dayWords, listWhenWords } from '@/server/modules/promotions/words';
import { AdminPage } from '@/components/admin/admin-page';
import { keepClearOfNotices } from '@/components/admin/board-notices';
import {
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
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import {
  CAMPAIGN_TAB_LABELS,
  CAMPAIGN_TABS_IN_ORDER,
  campaignHref,
  type CampaignsAddress,
  campaignsAddressFrom,
  campaignsHref,
  campaignSortChoices,
  campaignSortKey,
  campaignSortOf,
  campaignTabName,
  PLACEMENT_FILTER_LABELS,
  PLACEMENT_FILTERS,
  withCampaignSort,
  withCampaignTab,
} from '@/lib/admin/promotions-url';
import { announce } from '@/lib/announce';
import { isOwnEcho } from '@/lib/admin/own-changes';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { markSessionEnded, useSessionEnded } from '@/lib/session-ended';
import { cn } from '@/lib/utils';
import {
  focusRowMenu,
  RowUndoButton,
  rowOfMenu,
  UndoStrip,
  useCampaignQuickActions,
} from './campaign-actions';
import { type CampaignMenuAction, CampaignRowMenu } from './campaign-row-menu';
import { CampaignTimeline } from './campaign-timeline';
import { CampaignStatus, PartHiddenLines, ShowingLine } from './chips';
import { OnTheSiteNow } from './on-the-site-now';
import { useMovedRows } from './moved-rows';
import {
  failureOf,
  promotionKeys,
  signedOutError,
  useCampaignsList,
  usePlacementsNow,
  useTimeline,
} from './queries';
import { noteServerNow } from './server-time';

/*
 * The campaign list (F12 design 1, A103): "On the site now" first, then every campaign by status
 * as a table from lg and cards below, or the timeline. Everything lives in the address; a change
 * keeps the rows under the busy bar and announces the count once. Live changes patch rows in
 * place, a row that stops matching stays until the next query, and the rows' relative words follow
 * the server's clock as the list refreshes.
 */

const navigate = (address: CampaignsAddress, mode: 'push' | 'replace' = 'push') =>
  pushAddress(campaignsHref(address), mode);

function addressOf(params: URLSearchParams): CampaignsAddress {
  const search: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    search[key] = values.length > 1 ? values : (values[0] ?? '');
  }
  return campaignsAddressFrom(search);
}

const filterKeyOf = (query: CampaignsQuery) => JSON.stringify({ ...query, page: undefined });

// ------------------------------------------------------------------ cells

function When({
  iso,
  zone,
  now,
  title,
}: {
  iso: string | null;
  zone: string;
  now: Date;
  title: string;
}) {
  if (!iso) {
    return (
      <>
        <span aria-hidden>—</span>
        <span className="sr-only">{title === 'Starts' ? 'No start' : 'No end'}</span>
      </>
    );
  }
  const at = new Date(iso);
  return (
    <>
      {dayWords(at, zone, now)}
      <span className="block text-neutral-3">{clockZoneWords(at, zone)}</span>
    </>
  );
}

function EditedCell({ row, zone, now }: { row: CampaignRow; zone: string; now: Date }) {
  const at = new Date(row.editedAt);
  return (
    <>
      <span className="[overflow-wrap:anywhere]">{row.editedBy}</span>
      <span className="block text-neutral-3">
        {dayWords(at, zone, now)},{' '}
        <span className="whitespace-nowrap">{clockZoneWords(at, zone)}</span>
      </span>
    </>
  );
}

function CodeCell({ code }: { code: string | null }) {
  return code ? (
    <span className="font-medium tracking-wider whitespace-nowrap">{code}</span>
  ) : (
    <>
      <span aria-hidden>—</span>
      <span className="sr-only">No code</span>
    </>
  );
}

const dishWords = (count: number) => (count === 1 ? '1 dish' : `${count} dishes`);

// ------------------------------------------------------------------ the table

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, CampaignRow>();

type OnAction = (row: CampaignRow, kind: CampaignMenuAction, opener: HTMLElement | null) => void;

function TableRow({ row, cells, stamp }: { row: CampaignRow; cells: ReactNode; stamp: number }) {
  const ref = useRef<HTMLTableRowElement>(null);
  useWash(ref, stamp);
  return (
    <tr ref={ref} data-campaign-row={row.id} className="border-t border-neutral-6 align-top">
      {cells}
    </tr>
  );
}

const SORTABLE: Record<string, NonNullable<CampaignsQuery['sort']>> = {
  starts: 'start',
  ends: 'end',
  edited: 'edited',
};

const SORT_NAMES: Record<string, string> = {
  'start-asc': 'sorted soonest first',
  'start-desc': 'sorted latest first',
  'end-asc': 'sorted soonest first',
  'end-desc': 'sorted latest first',
  'edited-desc': 'sorted newest first',
  'edited-asc': 'sorted oldest first',
};

function ResultsTable({
  page,
  address,
  readOnly,
  busy,
  skeleton,
  washes,
  zone,
  onAction,
  onUndo,
}: {
  page: CampaignsPage;
  address: CampaignsAddress;
  readOnly: boolean;
  busy: boolean;
  skeleton: boolean;
  washes: ReadonlyMap<string, number>;
  zone: string;
  onAction: OnAction;
  onUndo: (row: CampaignRow, eventId: string) => Promise<boolean>;
}) {
  const now = new Date(page.serverNow);
  const columns = useMemo(
    () =>
      helper.columns([
        helper.display({ id: 'campaign', header: 'Campaign' }),
        helper.display({ id: 'status', header: 'Status' }),
        helper.display({ id: 'code', header: 'Code' }),
        helper.display({ id: 'dishes', header: 'Dishes' }),
        helper.display({ id: 'starts', header: 'Starts' }),
        helper.display({ id: 'ends', header: 'Ends' }),
        helper.display({ id: 'edited', header: 'Last edited' }),
        helper.display({ id: 'actions', header: 'Actions' }),
      ]),
    [],
  );
  const table = useTable({ features, columns, data: page.rows, getRowId: (row) => row.id });
  const current = campaignSortOf(address.query);
  const width: Record<string, string> = {
    campaign: 'w-[27%] xl:w-[20%]',
    status: 'w-[28%] xl:w-[22%]',
    // Wide enough for the longest public code at tracking-wider (FREEDELIVERY): codes never split.
    code: 'w-[14%] xl:w-[12%]',
    dishes: 'hidden xl:table-cell xl:w-[7%] text-right',
    starts: 'hidden xl:table-cell xl:w-[11%]',
    ends: 'w-[13%] xl:w-[11%]',
    edited: 'w-[18%] xl:w-[17%]',
    actions: 'w-14',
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
                const sort = SORTABLE[id];
                const label = String(header.column.columnDef.header ?? '');
                const active = sort !== undefined && current.sort === sort;
                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={
                      sort
                        ? active
                          ? current.dir === 'asc'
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
                    {sort ? (
                      <SortHeaderButton
                        active={active}
                        dir={current.dir}
                        onSort={() =>
                          navigate({ ...address, query: withCampaignSort(address.query, sort) })
                        }
                      >
                        <span aria-hidden>{label}</span>
                        <span className="sr-only">
                          {active
                            ? `${label}, ${SORT_NAMES[`${current.sort}-${current.dir}`] ?? ''}`
                            : label}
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
                        <Link
                          href={campaignHref(row.id)}
                          className="text-body-4 font-medium text-neutral-1 underline-offset-4 [overflow-wrap:anywhere] hover:underline"
                        >
                          {row.title}
                        </Link>
                        <p className="text-body-5 text-neutral-3">
                          {row.placementWords}
                          <span className="xl:hidden">
                            {row.dishCount > 0 ? ` · ${dishWords(row.dishCount)}` : ''}
                          </span>
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        <CampaignStatus
                          status={row.status}
                          words={row.statusWords}
                          spoken={row.statusSpoken}
                        />
                        <ShowingLine showing={row.showing} className="mt-1" />
                        <PartHiddenLines parts={row.partHidden} className="mt-1" />
                      </td>
                      <td className="px-3 py-3 text-body-5 text-neutral-1">
                        <CodeCell code={row.code} />
                      </td>
                      <td className="hidden px-3 py-3 text-right text-body-5 text-neutral-1 tabular-nums xl:table-cell">
                        {row.dishCount > 0 ? (
                          row.dishCount
                        ) : (
                          <>
                            <span aria-hidden>—</span>
                            <span className="sr-only">No dishes</span>
                          </>
                        )}
                      </td>
                      <td className="hidden px-3 py-3 text-body-5 text-neutral-1 xl:table-cell">
                        <When iso={row.startsAt} zone={zone} now={now} title="Starts" />
                      </td>
                      <td className="px-3 py-3 text-body-5 text-neutral-1">
                        <When iso={row.endsAt} zone={zone} now={now} title="Ends" />
                      </td>
                      <td className="px-3 py-3 text-body-5 text-neutral-1">
                        <EditedCell row={row} zone={zone} now={now} />
                      </td>
                      <td className="px-1 py-1.5">
                        <CampaignRowMenu
                          row={row}
                          readOnly={readOnly}
                          onAction={(kind, opener) => onAction(row, kind, opener)}
                        />
                        <RowUndoButton
                          title={row.title}
                          undo={row.undo}
                          onUndo={(eventId) => onUndo(row, eventId)}
                          onGone={() => focusRowMenu(row.id)}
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

// ------------------------------------------------------------------ cards

function Card({
  row,
  readOnly,
  stamp,
  zone,
  now,
  onAction,
  onUndo,
}: {
  row: CampaignRow;
  readOnly: boolean;
  stamp: number;
  zone: string;
  now: Date;
  onAction: OnAction;
  onUndo: (row: CampaignRow, eventId: string) => Promise<boolean>;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useWash(ref, stamp);
  const edited = new Date(row.editedAt);
  return (
    <li ref={ref} className="relative rounded-2xl border border-neutral-6 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <Link
          href={campaignHref(row.id)}
          className="inline-flex min-h-11 min-w-0 items-center text-body-3 font-semibold text-neutral-1 [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid"
        >
          {row.title}
        </Link>
        <CampaignRowMenu
          row={row}
          readOnly={readOnly}
          className="relative z-10 -mt-1 -mr-2 shrink-0"
          onAction={(kind, opener) => onAction(row, kind, opener)}
        />
      </div>
      <div className="mt-2">
        <CampaignStatus status={row.status} words={row.statusWords} spoken={row.statusSpoken} />
      </div>
      <ShowingLine showing={row.showing} className="mt-1" />
      <PartHiddenLines parts={row.partHidden} className="mt-1" />
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-body-5 text-neutral-3">
        <span>{row.placementWords}</span>
        {row.code ? <span className="tracking-wider">{row.code}</span> : null}
        {row.dishCount > 0 ? <span>{dishWords(row.dishCount)}</span> : null}
        <span>
          Edited by {row.editedBy} · {listWhenWords(edited, zone, now)}
        </span>
      </p>
      <UndoStrip
        undo={row.undo}
        words={row.undo?.step === 'end' ? 'Ended just now.' : 'Paused just now.'}
        buttonLabel={row.undo?.step === 'end' ? 'Undo end' : 'Undo pause'}
        name={`Undo ${row.undo?.step === 'end' ? 'ending' : 'pausing'} ${row.title}`}
        onUndo={(eventId) => onUndo(row, eventId)}
        onGone={() => focusRowMenu(row.id)}
        className="relative z-10 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tag-3-bg px-4 py-3"
      />
    </li>
  );
}

// ------------------------------------------------------------------ the page

const EMPTY: Record<
  CampaignsQuery['tab'],
  { title: string; description: string; action: 'new' | 'live' }
> = {
  live: {
    title: 'No live campaigns.',
    description: 'Nothing from Campaigns is on the site right now.',
    action: 'new',
  },
  scheduled: {
    title: 'No scheduled campaigns.',
    description: 'Create one to plan ahead.',
    action: 'new',
  },
  paused: { title: 'No paused campaigns.', description: '', action: 'live' },
  drafts: { title: 'No drafts.', description: '', action: 'new' },
  ended: { title: 'No ended campaigns yet.', description: '', action: 'live' },
};

export function CampaignsList({
  initial,
  initialNow,
  initialTimeline,
}: {
  initial: CampaignsPage;
  initialNow: PlacementsNow | null;
  initialTimeline: Timeline | null;
}) {
  const shell = useStaffShell();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const ended = useSessionEnded();
  const zone = shell.timeZone;
  const readOnly = shell.readOnly;
  const canCreate =
    !readOnly && (shell.user.role === 'admin' || shell.user.role === 'content_editor');
  const address = useMemo(() => addressOf(new URLSearchParams(params.toString())), [params]);
  const query = address.query;
  const timelineView = address.view === 'timeline';
  const list = useCampaignsList(query, initial, !ended && !timelineView);
  const now = usePlacementsNow(initialNow, !ended);
  // The server's timeline answers its own week and placement only.
  const [firstTimelineKey] = useState(() => `${address.from}|${query.placement}`);
  const timeline = useTimeline(
    address.from,
    query.placement,
    `${address.from}|${query.placement}` === firstTimelineKey ? initialTimeline : null,
    !ended && timelineView,
  );
  const raw = list.data ?? initial;
  // A tab change offline waits (paused) rather than fetching: it's still the old tab's rows.
  const offlineWait = list.isPlaceholderData && list.isPaused;
  const pending = list.isPlaceholderData && (list.isFetching || list.isPaused);
  const stable = useStableRows(raw, list.isPlaceholderData, undefined, { addNew: true });
  const [page, patchRow] = usePatchedRows<CampaignRow, CampaignsPage>(raw, stable);
  // A row someone's change moved off this tab changes in place (design 1.10).
  useMovedRows({
    kind: 'campaigns',
    shown: page.rows,
    latest: list.data && !list.isPlaceholderData ? list.data : null,
    readAt: list.dataUpdatedAt,
    enabled: !ended && !timelineView,
    patch: patchRow,
  });
  const pageChanging = pending && raw.page !== query.page;
  const skeleton = useSkeletonFlag(pageChanging);
  const failed = list.isError && (list.isPlaceholderData || !list.data);
  const [washes, setWashes] = useState<ReadonlyMap<string, number>>(new Map());

  useEffect(() => {
    noteServerNow(raw.serverNow);
  }, [raw.serverNow]);

  if ((signedOutError(list.error) || signedOutError(now.error)) && !ended) markSessionEnded();

  const actions = useCampaignQuickActions({
    onChanged: (result) => {
      if (result?.campaign) {
        const id = result.campaign.id;
        // The answer first: the row shows its new status even once it leaves this tab.
        patchRow(result.campaign);
        setWashes((current) => new Map(current).set(id, Date.now()));
      }
    },
    focusAfterUndo: (id) => requestAnimationFrame(() => focusRowMenu(id)),
    focusAfterRefusal: (id) => requestAnimationFrame(() => focusRowMenu(id)),
    focusAfterAction: (id) => requestAnimationFrame(() => focusRowMenu(id)),
    afterNotice: (id) => keepClearOfNotices(rowOfMenu(id)),
  });

  // Live (A103.6): a changed campaign's row and the counts refresh in place; the cards refetch.
  useChannelEvent(ended ? null : channels.campaigns, 'campaigns.changed', (event) => {
    // Her own change was drawn from its answer and is being read already (staff acceptance M1).
    if (isOwnEcho(event)) return;
    const { id } = event;
    void now.refetch();
    if (timelineView) {
      void timeline.refetch();
      return;
    }
    if (!page.rows.some((row) => row.id === id)) {
      void queryClient.invalidateQueries({ queryKey: promotionKeys.campaignList(query) });
      return;
    }
    void list.refetch().then(() => setWashes((current) => new Map(current).set(id, Date.now())));
  });

  // A changed search, filter or tab reads the new count once.
  const announced = useRef(filterKeyOf(query));
  useEffect(() => {
    if (list.isPlaceholderData || !list.data) return;
    const key = filterKeyOf(list.data.query);
    if (key === announced.current) return;
    announced.current = key;
    announce(list.data.countWords);
  }, [list.data, list.isPlaceholderData]);

  const onAction: OnAction = (row, kind, opener) => {
    const ref = { id: row.id, title: row.title, code: row.code, version: row.version };
    if (kind === 'pause') void actions.pause(ref);
    else if (kind === 'resume') void actions.resume(ref);
    else if (kind === 'duplicate') void actions.duplicate(ref);
    else if (kind === 'end') actions.openEnd(ref, opener);
    else actions.openDelete(ref, opener);
  };
  const onUndo = (row: CampaignRow, eventId: string) =>
    actions.undo({ id: row.id, title: row.title, code: row.code, version: row.version }, eventId);

  const failure = failureOf(list.error);
  const serverNow = new Date(page.serverNow);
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
        {limited && failure ? failure.message : "We couldn't load campaigns. Try again."}
      </FormAlert>
    );
  } else if (page.total === 0 && page.rows.length === 0 && !skeleton && !pending) {
    const filtered = page.query.q || page.query.placement !== 'all';
    const empty = EMPTY[page.query.tab];
    results = (
      <ResultsBox>
        {filtered ? (
          <EmptyState
            title={
              page.query.q
                ? `No campaigns match "${page.query.q}".`
                : 'No campaigns match these filters.'
            }
            description="Check the spelling, or search by code."
            action={
              <Button asChild variant="outline" size="touch">
                <AddressLink
                  href={campaignsHref({
                    ...address,
                    query: page.query.q
                      ? { ...query, q: '', page: 1 }
                      : { ...query, placement: 'all', page: 1 },
                  })}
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
            title={empty.title}
            description={empty.description}
            {...(readOnly
              ? {}
              : {
                  action:
                    empty.action === 'new' && canCreate ? (
                      <Button asChild size="touch">
                        <Link href="/admin/campaigns/new">
                          <Plus className="size-4" aria-hidden />
                          New campaign
                        </Link>
                      </Button>
                    ) : empty.action === 'live' ? (
                      <Button asChild variant="outline" size="touch">
                        <AddressLink
                          href={campaignsHref({
                            ...address,
                            query: withCampaignTab(query, 'live'),
                          })}
                        >
                          See live campaigns
                        </AddressLink>
                      </Button>
                    ) : undefined,
                })}
          />
        )}
      </ResultsBox>
    );
  } else {
    results = (
      <>
        <div className="hidden lg:block">
          <ResultsTable
            page={page}
            address={address}
            readOnly={readOnly}
            busy={pending && !pageChanging}
            skeleton={skeleton}
            washes={washes}
            zone={zone}
            onAction={onAction}
            onUndo={onUndo}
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
              {page.rows.map((row) => (
                <Card
                  key={row.id}
                  row={row}
                  readOnly={readOnly}
                  stamp={washes.get(row.id) ?? 0}
                  zone={zone}
                  now={serverNow}
                  onAction={onAction}
                  onUndo={onUndo}
                />
              ))}
            </ul>
          )}
        </div>
      </>
    );
  }

  const placementSelect = (
    <ToolbarSelect
      label="Placement"
      value={query.placement}
      options={PLACEMENT_FILTERS.map((value) => ({ value, label: PLACEMENT_FILTER_LABELS[value] }))}
      onChange={(value) => {
        const placement = PLACEMENT_FILTERS.find((item) => item === value);
        if (placement) navigate({ ...address, query: { ...query, placement, page: 1 } });
      }}
    />
  );

  const viewLink = (view: 'list' | 'timeline') => {
    const current = address.view === view;
    const Icon = view === 'list' ? List : ChartGantt;
    return (
      <AddressLink
        href={campaignsHref({ ...address, view, from: view === 'timeline' ? address.from : null })}
        aria-current={current ? 'page' : undefined}
        className={cn(
          'inline-flex h-11 items-center gap-2 rounded-md px-3 text-body-5 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid',
          current ? 'bg-neutral-1 text-white' : 'text-neutral-1 hover:bg-neutral-7',
        )}
      >
        <Icon className="size-4" aria-hidden />
        {view === 'list' ? 'List' : 'Timeline'}
      </AddressLink>
    );
  };

  return (
    <AdminPage title="Campaigns">
      <div className="space-y-8 px-4 pt-4 pb-10 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-body-5 text-neutral-3">Times are Boston time.</p>
          {canCreate ? (
            <Button asChild size="touch" className="w-full md:w-auto">
              <Link href="/admin/campaigns/new">
                <Plus className="size-4" aria-hidden />
                New campaign
              </Link>
            </Button>
          ) : null}
        </div>
        <OnTheSiteNow
          data={now.data ?? null}
          failed={now.isError}
          loading={now.isPending}
          onRetry={() => void now.refetch()}
        />
        <section aria-labelledby="all-title" className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="all-title" className="text-body-2 font-semibold text-neutral-1">
              All campaigns
            </h2>
            <nav
              aria-label="View"
              className="flex gap-0.5 rounded-lg border border-neutral-5 p-0.5"
            >
              {viewLink('list')}
              {viewLink('timeline')}
            </nav>
          </div>
          {timelineView ? (
            <>
              <div className="flex flex-wrap items-end gap-3">{placementSelect}</div>
              {timeline.data ? (
                <CampaignTimeline
                  timeline={timeline.data}
                  zone={zone}
                  busy={timeline.isFetching}
                  hrefFor={(from) => campaignsHref({ ...address, view: 'timeline', from })}
                />
              ) : timeline.isError ? (
                <FormAlert
                  variant="error"
                  action={
                    <Button
                      type="button"
                      variant="outline"
                      size="touch"
                      className="bg-white"
                      onClick={() => void timeline.refetch()}
                    >
                      Try again
                    </Button>
                  }
                >
                  We couldn&apos;t load campaigns. Try again.
                </FormAlert>
              ) : (
                <div
                  aria-hidden
                  className="h-64 rounded-2xl bg-neutral-7 motion-safe:animate-skeleton"
                />
              )}
            </>
          ) : (
            <>
              <ListTabs
                label="Campaign status"
                current={query.tab}
                tabs={CAMPAIGN_TABS_IN_ORDER.map((tab) => ({
                  key: tab,
                  label: CAMPAIGN_TAB_LABELS[tab],
                  count: page.counts[tab],
                  href: campaignsHref({ ...address, query: withCampaignTab(query, tab) }),
                  name: campaignTabName(tab, page.counts[tab]),
                  menuText: `${CAMPAIGN_TAB_LABELS[tab]} (${page.counts[tab]})`,
                }))}
              />
              {offlineWait ? (
                <FormAlert variant="info" icon={WifiOff}>
                  {OFFLINE_LIST_WORDS}
                </FormAlert>
              ) : null}
              <div className="flex flex-wrap items-end gap-3">
                <ListSearch
                  label="Search title or code"
                  value={query.q}
                  onSearch={(q) =>
                    navigate({ ...address, query: { ...query, q, page: 1 } }, 'replace')
                  }
                />
                {placementSelect}
                <ToolbarSelect
                  label="Sort by"
                  className="lg:hidden"
                  value={campaignSortKey(query)}
                  options={campaignSortChoices(query.tab).map((choice) => ({
                    value: choice.key,
                    label: choice.label,
                  }))}
                  onChange={(value) => {
                    const choice = campaignSortChoices(query.tab).find(
                      (item) => item.key === value,
                    );
                    if (choice) {
                      navigate({
                        ...address,
                        query: { ...query, sort: choice.sort, dir: choice.dir, page: 1 },
                      });
                    }
                  }}
                />
              </div>
              {query.placement !== 'all' ? (
                <ul className="flex flex-wrap items-center gap-2">
                  <li>
                    <button
                      type="button"
                      onClick={() =>
                        navigate({ ...address, query: { ...query, placement: 'all', page: 1 } })
                      }
                      className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-neutral-5 bg-white px-3 text-body-5 font-medium text-neutral-1 hover:bg-neutral-7 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
                    >
                      <span aria-hidden>{PLACEMENT_FILTER_LABELS[query.placement]}</span>
                      <span className="sr-only">
                        Remove filter: {PLACEMENT_FILTER_LABELS[query.placement]}
                      </span>
                    </button>
                  </li>
                </ul>
              ) : null}
              <div>{results}</div>
              {failed ? null : (
                <ListPager
                  page={page.page}
                  pageCount={page.pageCount}
                  pageSize={page.pageSize}
                  total={page.total}
                  hrefFor={(target) =>
                    campaignsHref({ ...address, query: { ...query, page: target } })
                  }
                />
              )}
            </>
          )}
        </section>
      </div>
      {actions.dialogs}
    </AdminPage>
  );
}
