'use client';

import {
  CircleExclamationPoint,
  FilePenLine,
  FilePlus,
  type LucideIcon,
  Power,
  PowerOff,
  TicketX,
  Undo2,
} from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import type { CouponHistoryEntry, CouponUseRow } from '@/server/modules/coupons/schema';
import { ListPager, ListSearch, ResultsBox, ToolbarSelect } from '@/components/admin/list-kit';
import { FormAlert } from '@/components/forms/form-alert';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { couponHref } from '@/lib/admin/promotions-url';
import { accountHref, orderHref } from '@/lib/admin/users-url';
import { formatPrice } from '@/lib/format';
import { cn } from '@/lib/utils';
import { CodeCheckedChip, FirstOrderTag, UseStatusChip } from './chips';
import {
  failureOf,
  useCouponFigures,
  useCouponHistory,
  useCouponUses,
  type UsesFilter,
} from './queries';

/*
 * A coupon's Uses and History (F12 design 6.6, 6.7, A115, A117.5): the figures as tiles, then
 * every use with its order, customer and status, filtered and paged; the history newest first.
 * Never an email, phone, address or card; the demo admin reads masked customers.
 */

function Customer({ row }: { row: CouponUseRow }) {
  const customer = row.customer;
  return (
    <>
      {customer.userId && !customer.masked ? (
        <Link
          href={accountHref(customer.userId)}
          className="underline-offset-4 [overflow-wrap:anywhere] hover:underline"
        >
          {customer.name}
        </Link>
      ) : (
        <span>{customer.name}</span>
      )}
      <span className="mt-1 flex flex-wrap gap-1.5">
        {customer.banned ? (
          <span className="inline-flex h-7 items-center gap-1.5 rounded-md bg-tag-4-bg px-2.5 text-body-5 font-medium text-neutral-1">
            <CircleExclamationPoint className="size-3.5 text-destructive" aria-hidden />
            Banned
          </span>
        ) : null}
        {customer.flags === null ? (
          <span className="text-body-5 text-neutral-3">Hidden for demo staff</span>
        ) : (
          customer.flags.map((flag) => (
            <span
              key={flag.kind}
              className="inline-flex min-h-7 items-center rounded-md border border-warning-strong bg-white px-2.5 py-1 text-body-5 font-medium text-neutral-1"
            >
              {flag.words}
            </span>
          ))
        )}
      </span>
    </>
  );
}

export function CouponUses({ couponId, enabled }: { couponId: string; enabled: boolean }) {
  const id = useId();
  const [filter, setFilter] = useState<UsesFilter>({ page: 1 });
  const figures = useCouponFigures(couponId, enabled);
  const uses = useCouponUses(couponId, filter, enabled);
  const page = uses.data;
  const failure = failureOf(uses.error) ?? failureOf(figures.error);
  const set = (patch: UsesFilter) => setFilter((current) => ({ ...current, ...patch, page: 1 }));
  const filtered = Boolean(
    filter.q ||
    filter.from ||
    filter.to ||
    filter.first ||
    (filter.status && filter.status !== 'all'),
  );

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-4">
      <h2 id={`${id}-title`} tabIndex={-1} data-panel-title className="sr-only">
        Uses
      </h2>
      {figures.data ? (
        <>
          <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {figures.data.tiles.map((tile) => (
              <div key={tile.label} className="rounded-xl border border-neutral-6 bg-neutral-8 p-4">
                <dt className="text-body-5 text-neutral-3">{tile.label}</dt>
                <dd className="mt-1 text-body-2 font-semibold text-neutral-1 tabular-nums">
                  {tile.valueWords}
                </dd>
                {tile.subWords ? (
                  <dd className="text-body-5 text-neutral-3">{tile.subWords}</dd>
                ) : null}
              </div>
            ))}
          </dl>
          {figures.data.countedWords ? (
            <FormAlert variant="info">{figures.data.countedWords}</FormAlert>
          ) : null}
          {figures.data.demoWords ? (
            <FormAlert variant="info">{figures.data.demoWords}</FormAlert>
          ) : null}
          <p className="text-body-5 text-neutral-3">{figures.data.refundsWords}</p>
        </>
      ) : figures.isPending ? (
        <div aria-hidden className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {[0, 1, 2, 3].map((index) => (
            <div
              key={index}
              className="h-24 rounded-xl bg-neutral-7 motion-safe:animate-skeleton"
            />
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-end gap-3">
        <ListSearch
          label="Search order number or customer"
          value={filter.q ?? ''}
          onSearch={(q) => set({ q })}
        />
        <ToolbarSelect
          label="Status"
          value={filter.status ?? 'all'}
          options={[
            { value: 'all', label: 'All uses' },
            { value: 'used', label: 'Used' },
            { value: 'on-hold', label: 'On hold' },
            { value: 'given-back', label: 'Given back' },
          ]}
          onChange={(value) => {
            const status = (['all', 'used', 'on-hold', 'given-back'] as const).find(
              (item) => item === value,
            );
            if (status) set({ status });
          }}
        />
        {(['from', 'to'] as const).map((key) => (
          <div key={key}>
            <label
              htmlFor={`${id}-${key}`}
              className="block text-body-5 font-medium text-neutral-2"
            >
              {key === 'from' ? 'From' : 'To'}
            </label>
            <input
              id={`${id}-${key}`}
              type="date"
              value={filter[key] ?? ''}
              onChange={(event) => set({ [key]: event.target.value || undefined })}
              className="mt-1.5 h-11 rounded-xl border border-input bg-white px-3 text-body-4 text-neutral-2"
            />
          </div>
        ))}
        <label className="flex min-h-11 items-center gap-3 text-body-4 text-neutral-1">
          <input
            type="checkbox"
            className="size-5 accent-brand-strong"
            checked={filter.first ?? false}
            onChange={(event) => set({ first: event.target.checked || undefined })}
          />
          First orders only
        </label>
      </div>
      {page?.demoWords ? <FormAlert variant="info">{page.demoWords}</FormAlert> : null}
      {uses.isError && !page ? (
        <FormAlert
          variant="error"
          action={
            failure?.code === 'RATE_LIMITED' ? undefined : (
              <Button
                type="button"
                variant="outline"
                size="touch"
                className="bg-white"
                onClick={() => void uses.refetch()}
              >
                Try again
              </Button>
            )
          }
        >
          {failure?.code === 'RATE_LIMITED'
            ? failure.message
            : "We couldn't load the uses. Try again."}
        </FormAlert>
      ) : !page ? (
        <div aria-hidden className="h-40 rounded-2xl bg-neutral-7 motion-safe:animate-skeleton" />
      ) : page.total === 0 ? (
        <ResultsBox>
          <EmptyState
            title={filtered ? 'No uses match these filters.' : (page.emptyWords ?? 'No uses yet.')}
            description=""
            {...(filtered
              ? {
                  action: (
                    <Button
                      type="button"
                      variant="outline"
                      size="touch"
                      onClick={() => setFilter({ page: 1 })}
                    >
                      Clear filters
                    </Button>
                  ),
                }
              : {})}
          />
        </ResultsBox>
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-2xl border border-neutral-6 bg-white lg:block">
            <table className="w-full table-fixed" aria-busy={uses.isFetching || undefined}>
              <caption className="sr-only">{page.captionWords}</caption>
              <thead className="bg-neutral-7">
                <tr>
                  {[
                    ['Placed', 'w-[14%]'],
                    ['Order', 'w-[12%]'],
                    ['Customer', 'w-[26%]'],
                    ['Gave', 'w-[12%] text-right'],
                    ['Order total', 'w-[12%] text-right'],
                    ['Status', 'w-[24%]'],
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
                </tr>
              </thead>
              <tbody>
                {page.rows.map((row) => (
                  <tr key={row.redemptionId} className="border-t border-neutral-6 align-top">
                    <td className="px-3 py-3 text-body-5 text-neutral-1">{row.placedWords}</td>
                    <td className="px-3 py-3 text-body-5 text-neutral-1">
                      <Link
                        href={orderHref(row.orderId)}
                        className="underline-offset-4 hover:underline"
                      >
                        {row.orderNumber}
                      </Link>
                      {row.firstOrder ? (
                        <span className="mt-1 block">
                          <FirstOrderTag label="First order" />
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-3 text-body-5 text-neutral-1">
                      <Customer row={row} />
                    </td>
                    <td className="px-3 py-3 text-right text-body-5 text-neutral-1 tabular-nums">
                      {row.gaveWords}
                    </td>
                    <td className="px-3 py-3 text-right text-body-5 text-neutral-1 tabular-nums">
                      {formatPrice(row.orderTotalCents)}
                    </td>
                    <td className="px-3 py-3">
                      <UseStatusChip status={row.status} words={row.statusWords} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-3 lg:hidden">
            {page.rows.map((row) => (
              <li
                key={row.redemptionId}
                className="rounded-2xl border border-neutral-6 bg-white p-4"
              >
                <p className="flex flex-wrap items-center gap-2 text-body-4 font-semibold text-neutral-1">
                  <Link
                    href={orderHref(row.orderId)}
                    className="underline-offset-4 hover:underline"
                  >
                    Order {row.orderNumber}
                  </Link>
                  {row.firstOrder ? <FirstOrderTag label="First order" /> : null}
                </p>
                <div className="mt-2">
                  <UseStatusChip status={row.status} words={row.statusWords} />
                </div>
                <div className="mt-2 text-body-5 text-neutral-1">
                  <Customer row={row} />
                </div>
                <p className="mt-2 flex flex-wrap gap-x-3 text-body-5 text-neutral-3 tabular-nums">
                  <span>{row.placedWords}</span>
                  <span>{row.gaveWords}</span>
                  <span>{formatPrice(row.orderTotalCents)}</span>
                </p>
              </li>
            ))}
          </ul>
          <UsesPager
            couponId={couponId}
            page={page.page}
            pageCount={page.pageCount}
            total={page.total}
            onPage={(target) => setFilter((current) => ({ ...current, page: target }))}
          />
        </>
      )}
    </section>
  );
}

/** Uses page by page (the uses keep their filters in the page's state). */
function UsesPager({
  couponId,
  page,
  pageCount,
  total,
  onPage,
}: {
  couponId: string;
  page: number;
  pageCount: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (pageCount <= 1) {
    return (
      <ListPager
        page={page}
        pageCount={pageCount}
        pageSize={50}
        total={total}
        hrefFor={() => couponHref(couponId, 'uses')}
      />
    );
  }
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-body-5 text-neutral-3 tabular-nums">
        Showing {(page - 1) * 50 + 1}–{Math.min(total, page * 50)} of {total}
      </p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="touch"
          aria-disabled={page <= 1 || undefined}
          onClick={() => page > 1 && onPage(page - 1)}
        >
          Previous
        </Button>
        <span className="text-body-5 text-neutral-2 tabular-nums">
          Page {page} of {pageCount}
        </span>
        <Button
          type="button"
          variant="outline"
          size="touch"
          aria-disabled={page >= pageCount || undefined}
          onClick={() => page < pageCount && onPage(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

const HISTORY_ICONS: Record<CouponHistoryEntry['kind'], LucideIcon> = {
  created: FilePlus,
  updated: FilePenLine,
  'switched-off': PowerOff,
  'switched-on': Power,
  undone: Undo2,
  'used-up': TicketX,
};

export function CouponHistory({ couponId, enabled }: { couponId: string; enabled: boolean }) {
  const history = useCouponHistory(couponId, enabled);
  const entries = history.data?.pages.flatMap((page) => page.entries) ?? [];
  const days: { day: string; entries: CouponHistoryEntry[] }[] = [];
  for (const entry of entries) {
    const last = days.at(-1);
    if (last && last.day === entry.dayWords) last.entries.push(entry);
    else days.push({ day: entry.dayWords, entries: [entry] });
  }
  return (
    <section aria-labelledby="coupon-history-title" className="max-w-[760px]">
      <h2
        id="coupon-history-title"
        tabIndex={-1}
        data-panel-title
        className="text-body-2 font-semibold text-neutral-1 outline-none"
      >
        History
      </h2>
      {history.isError && entries.length === 0 ? (
        <FormAlert variant="error" className="mt-4">
          We couldn&apos;t load the history. Try again.
        </FormAlert>
      ) : history.isPending ? (
        <p className="mt-4 text-body-5 text-neutral-3">Loading…</p>
      ) : days.length === 0 ? (
        <p className="mt-4 text-body-5 text-neutral-3">Nothing has changed yet.</p>
      ) : (
        days.map((day) => (
          <div key={day.day}>
            <h3 className="mt-6 text-body-5 font-semibold text-neutral-3">{day.day}</h3>
            <ol className="mt-1">
              {day.entries.map((entry) => {
                const Icon = HISTORY_ICONS[entry.kind];
                return (
                  <li key={entry.id} className="relative flex gap-3 py-3">
                    <span
                      aria-hidden
                      className="relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full bg-neutral-7"
                    >
                      <Icon className="size-3.5 text-neutral-3" />
                    </span>
                    <div className="min-w-0 flex-1">
                      {entry.lines.map((line) => (
                        <p
                          key={line}
                          className="text-body-4 text-neutral-1 [overflow-wrap:anywhere]"
                        >
                          {line}
                        </p>
                      ))}
                      {entry.details.map((detail) => (
                        <p
                          key={detail}
                          className="mt-0.5 text-body-5 text-neutral-2 [overflow-wrap:anywhere]"
                        >
                          {detail}
                        </p>
                      ))}
                      {entry.codeChecked ? (
                        <div className="mt-1">
                          <CodeCheckedChip />
                        </div>
                      ) : null}
                    </div>
                    <span className="shrink-0 text-body-5 text-neutral-3 tabular-nums">
                      {entry.timeWords}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        ))
      )}
      {history.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="touch"
          className="mt-4 bg-white"
          aria-disabled={history.isFetchingNextPage || undefined}
          onClick={() => {
            if (!history.isFetchingNextPage) void history.fetchNextPage();
          }}
        >
          {history.isFetchingNextPage ? 'Loading…' : 'Show older entries'}
        </Button>
      ) : null}
    </section>
  );
}
