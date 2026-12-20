'use client';

import { useSearchParams } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import type { RangeQuery, SectionOf, TodaySoFar } from '@/server/modules/analytics/schema';
import { AdminPage, useSessionPhase } from '@/components/admin/admin-page';
import { CsvButton, useCsvDownload } from '@/components/admin/csv-button';
import { SignedOutOverlay } from '@/components/admin/signed-out-overlay';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { Button } from '@/components/ui/button';
import {
  type OverviewQuery,
  overviewHref,
  overviewQueryOf,
  refusalWords,
} from '@/lib/analytics/address';
import type { FileId, IsoDate, OverviewLayout, SectionId } from '@/lib/analytics/sections';
import { figureText, overviewFileName, shortRange, weekdayMonthDay } from '@/lib/analytics/text';
import { cn } from '@/lib/utils';
import { type Compared, comparedOf } from './figure-parts';
import { type DishOptions, ReadError, useOverviewSection, useTodaySoFar } from './queries';
import { RangeBar } from './range-bar';
import {
  CampaignsBody,
  CodesBody,
  CouriersBody,
  DeliveryBody,
  DishesBody,
  OrdersBody,
  PaymentsBody,
  RefundsBody,
  SalesBody,
} from './section-bodies';

/*
 * The overview (F16 design 2): Today so far, the range bar, "Jump to", then the role's sections
 * in A214.3's order, each reading on its own. Half sections pair at `xl`. A section keeps its
 * figures while a new range comes, shows a skeleton before its first answer, and says so with
 * "Try again" when it can't read.
 */

const TITLES: Record<SectionId, string> = {
  sales: 'Sales',
  orders: 'Orders and customers',
  payments: 'Payments',
  refunds: 'Refunds and cancellations',
  codes: 'Codes',
  campaigns: 'Campaigns',
  dishes: 'Dishes',
  delivery: 'Delivery and kitchen',
  couriers: 'Couriers',
};

const HALF: ReadonlySet<SectionId> = new Set(['sales', 'orders', 'payments', 'refunds']);

/** Which CSV a section's foot offers: "daily" goes with the first of Sales, Orders, Payments. */
function fileOf(section: SectionId, layout: OverviewLayout): FileId | null {
  const daily = layout.sections.find(
    (id) => id === 'sales' || id === 'orders' || id === 'payments',
  );
  const file: FileId | null =
    section === daily
      ? 'daily'
      : section === 'refunds' ||
          section === 'codes' ||
          section === 'campaigns' ||
          section === 'dishes' ||
          section === 'delivery' ||
          section === 'couriers'
        ? section
        : null;
  return file && layout.files.includes(file) ? file : null;
}

const FILE_WORDS: Record<FileId, string> = {
  daily: 'One row per day: orders and, where you can see them, money.',
  refunds: 'What was given back and why orders were cancelled.',
  codes: 'One row per code used in the range.',
  campaigns: 'One row per campaign live in the range.',
  dishes: 'One row per dish sold in the range.',
  delivery: 'One row per day: deliveries, times and on-time share.',
  couriers: 'One row per courier who worked in the range.',
};

/** Half sections share a row with the next half section; every other one spans both columns. */
function spans(sections: readonly SectionId[]): Set<SectionId> {
  const full = new Set<SectionId>();
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index];
    if (!section) continue;
    const next = sections[index + 1];
    if (HALF.has(section) && next && HALF.has(next)) {
      index += 1;
      continue;
    }
    full.add(section);
  }
  return full;
}

export function OverviewPage({ layout, today }: { layout: OverviewLayout; today: IsoDate }) {
  const shell = useStaffShell();
  const params = useSearchParams();
  const [signedOut, setSignedOut] = useState(false);
  const sessionEnded = useSessionPhase(shell.sessionExpiresAt) === 'ended';
  const enabled = !signedOut && !sessionEnded;
  const { query, refusal } = useMemo(
    () => overviewQueryOf(Object.fromEntries(params.entries()), today),
    [params, today],
  );
  const navigate = useCallback((next: OverviewQuery) => {
    window.history.pushState(null, '', overviewHref(next));
  }, []);
  const full = spans(layout.sections);
  const onSignedOut = useCallback(() => setSignedOut(true), []);

  return (
    <AdminPage title="Overview">
      <div
        inert={signedOut || undefined}
        className="mx-auto w-full max-w-[1136px] space-y-4 px-4 pt-4 pb-10 md:space-y-6 md:px-6 md:pt-6"
      >
        {layout.demo ? (
          <p className="text-body-5 text-neutral-2">
            Only sample and demo orders count in the demo.
          </p>
        ) : null}
        {layout.today ? (
          <TodayCard
            enabled={enabled}
            money={layout.sections.includes('sales')}
            onSignedOut={onSignedOut}
          />
        ) : null}
        <RangeBar query={query} today={today} onChange={navigate} />
        {refusal ? (
          <div
            role="alert"
            className="rounded-xl border border-destructive/40 bg-white p-4 text-body-4 text-neutral-1"
          >
            {refusalWords(refusal)}
          </div>
        ) : (
          <>
            <JumpTo sections={layout.sections} />
            <div className="grid gap-4 md:gap-6 xl:grid-cols-2 xl:items-start">
              {layout.sections.map((section) => (
                <SectionBlock
                  key={section}
                  section={section}
                  half={!full.has(section)}
                  query={query}
                  enabled={enabled}
                  file={fileOf(section, layout)}
                  demo={layout.demo}
                  onSignedOut={onSignedOut}
                />
              ))}
            </div>
          </>
        )}
      </div>
      {signedOut || sessionEnded ? <SignedOutOverlay /> : null}
    </AdminPage>
  );
}

function JumpTo({ sections }: { sections: readonly SectionId[] }) {
  return (
    <nav aria-label="Jump to a section" className="print:hidden">
      <ul className="flex snap-x gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible">
        {sections.map((section) => (
          <li key={section} className="shrink-0 snap-start">
            <a
              href={`#${section}`}
              onClick={(event) => {
                event.preventDefault();
                const heading = document.getElementById(`${section}-heading`);
                heading?.scrollIntoView({ block: 'start' });
                heading?.focus({ preventScroll: true });
                window.history.replaceState(window.history.state, '', `#${section}`);
              }}
              className="inline-flex min-h-11 items-center rounded-md border border-neutral-6 bg-white px-3 text-body-5 font-medium text-neutral-1 hover:bg-neutral-7 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {TITLES[section]}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function SectionCard({
  section,
  half,
  busy,
  children,
  foot,
}: {
  section: SectionId;
  half: boolean;
  busy: boolean;
  children: ReactNode;
  foot?: ReactNode;
}) {
  return (
    <section
      id={section}
      aria-labelledby={`${section}-heading`}
      aria-busy={busy || undefined}
      className={cn(
        'min-w-0 scroll-mt-20 rounded-2xl border border-neutral-6 bg-white p-4 md:p-5 xl:p-6',
        !half && 'xl:col-span-2',
      )}
    >
      <h2
        id={`${section}-heading`}
        tabIndex={-1}
        className="mb-4 text-body-2 font-semibold text-neutral-1 outline-none"
      >
        {TITLES[section]}
      </h2>
      <div className={cn('transition-opacity', busy && 'opacity-60')}>{children}</div>
      {foot ? (
        <div className="mt-4 flex flex-col gap-2 border-t border-neutral-6 pt-4 md:flex-row md:items-center md:gap-4">
          {foot}
        </div>
      ) : null}
    </section>
  );
}

function SectionSkeleton({ half }: { half: boolean }) {
  return (
    <div aria-hidden className="space-y-4">
      <div
        className={cn(
          'grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 md:grid-cols-3',
          half ? 'xl:grid-cols-2' : 'xl:grid-cols-4',
        )}
      >
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="h-24 animate-pulse rounded-xl bg-neutral-7" />
        ))}
      </div>
      <div className="h-[200px] animate-pulse rounded-lg bg-neutral-7 md:h-[240px]" />
    </div>
  );
}

function SectionBlock({
  section,
  half,
  query,
  enabled,
  file,
  demo,
  onSignedOut,
}: {
  section: SectionId;
  half: boolean;
  query: OverviewQuery;
  enabled: boolean;
  file: FileId | null;
  demo: boolean;
  onSignedOut: () => void;
}) {
  const [dishes, setDishes] = useState<DishOptions>({ sort: 'sold', cuisine: 'all' });
  const rangeQuery: RangeQuery = query;
  const read = useOverviewSection(
    section,
    rangeQuery,
    section === 'dishes' ? dishes : null,
    enabled,
  );
  const data = read.data;
  const unauthenticated =
    read.error instanceof ReadError && read.error.failure.code === 'UNAUTHENTICATED';
  useEffect(() => {
    if (unauthenticated) onSignedOut();
  }, [unauthenticated, onSignedOut]);
  const failed = read.isError && (read.isPlaceholderData || !data);
  const busy = read.isFetching && read.isPlaceholderData;
  const compared: Compared | null = data ? comparedOf(data.comparison) : null;

  const body = (() => {
    if (failed) {
      return (
        <div role="alert" className="flex flex-col items-start gap-3 rounded-xl bg-neutral-8 p-4">
          <p className="text-body-4 text-neutral-1">
            Couldn’t load {TITLES[section].toLowerCase()}. Check your connection and try again.
          </p>
          <Button type="button" variant="outline" size="touch" onClick={() => void read.refetch()}>
            Try again
          </Button>
        </div>
      );
    }
    if (!data) return <SectionSkeleton half={half} />;
    switch (data.section) {
      case 'sales':
        return <SalesBody data={data} compared={compared} half={half} />;
      case 'orders':
        return <OrdersBody data={data} compared={compared} half={half} />;
      case 'payments':
        return <PaymentsBody data={data} compared={compared} half={half} />;
      case 'refunds':
        return <RefundsBody data={data} compared={compared} half={half} />;
      case 'codes':
        return <CodesBody data={data} compared={compared} half={half} />;
      case 'campaigns':
        return <CampaignsBody data={data} compared={compared} half={half} />;
      case 'dishes':
        return (
          <DishesBody
            data={data}
            compared={compared}
            half={half}
            options={dishes}
            onOptions={setDishes}
          />
        );
      case 'delivery':
        return <DeliveryBody data={data} compared={compared} half={half} />;
      default:
        return <CouriersBody data={data} compared={compared} half={half} />;
    }
  })();

  return (
    <SectionCard
      section={section}
      half={half}
      busy={busy}
      foot={file && data ? <SectionCsv file={file} data={data} demo={demo} /> : undefined}
    >
      {data?.range.clampedFrom ? (
        <p className="mb-3 text-body-5 text-neutral-2">
          Figures start on {weekdayMonthDay(data.range.from)}, the first day with orders.
        </p>
      ) : null}
      {body}
    </SectionCard>
  );
}

function SectionCsv({
  file,
  data,
  demo,
}: {
  file: FileId;
  data: SectionOf<SectionId>;
  demo: boolean;
}) {
  const { from, to } = data.range;
  const body = useCallback(() => ({ file, from, to }), [file, from, to]);
  const csv = useCsvDownload({
    endpoint: '/admin/overview/export',
    body,
    fallbackFileName: overviewFileName(file, from, to, demo),
  });
  return (
    <>
      <CsvButton
        label="Download CSV"
        srSuffix={`of ${file === 'daily' ? 'daily figures' : file} for ${shortRange(from, to)}`}
        pending={csv.pending}
        onPress={() => void csv.download()}
        className="print:hidden"
      />
      <p className="text-body-5 text-muted-foreground">{FILE_WORDS[file]}</p>
      {csv.error ? (
        <p role="alert" className="text-body-5 text-destructive">
          {csv.error}
        </p>
      ) : null}
    </>
  );
}

function TodayCard({
  enabled,
  money,
  onSignedOut,
}: {
  enabled: boolean;
  money: boolean;
  onSignedOut: () => void;
}) {
  const read = useTodaySoFar(enabled);
  const data = read.data;
  const unauthenticated =
    read.error instanceof ReadError && read.error.failure.code === 'UNAUTHENTICATED';
  useEffect(() => {
    if (unauthenticated) onSignedOut();
  }, [unauthenticated, onSignedOut]);
  return (
    <section
      aria-labelledby="today-heading"
      aria-busy={(read.isFetching && !data) || undefined}
      className="rounded-2xl border border-neutral-6 bg-white p-4 md:p-5 xl:p-6"
    >
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="today-heading" className="text-body-2 font-semibold text-neutral-1">
          Today so far
        </h2>
        {data ? (
          <p className="text-body-5 text-muted-foreground">
            Compared with {weekdayMonthDay(data.compare.day)} up to the same time
          </p>
        ) : null}
      </div>
      {read.isError && !data ? (
        <div role="alert" className="flex flex-col items-start gap-3">
          <p className="text-body-4 text-neutral-1">
            Couldn’t load today’s figures. Check your connection and try again.
          </p>
          <Button type="button" variant="outline" size="touch" onClick={() => void read.refetch()}>
            Try again
          </Button>
        </div>
      ) : !data ? (
        <div
          aria-hidden
          className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-5"
        >
          {[0, 1, 2, 3, 4].map((index) => (
            <div key={index} className="h-24 animate-pulse rounded-xl bg-neutral-7" />
          ))}
        </div>
      ) : (
        <TodayTiles data={data} money={money} />
      )}
    </section>
  );
}

function TodayTile({ label, value, sub }: { label: string; value: string; sub?: string | null }) {
  return (
    <div className="flex flex-col rounded-xl border border-neutral-6 bg-neutral-8 p-4">
      <dt className="text-body-5 font-medium text-neutral-2">{label}</dt>
      <dd className="mt-1 text-body-2 font-semibold text-neutral-1 tabular-nums">{value}</dd>
      {sub ? <dd className="mt-1 text-body-5 text-neutral-2">{sub}</dd> : null}
    </div>
  );
}

function TodayTiles({ data, money }: { data: TodaySoFar; money: boolean }) {
  const delivery =
    data.delivery === null
      ? 'No deliveries yet'
      : data.delivery.tooFew
        ? data.delivery.minutes.length > 0
          ? `${data.delivery.minutes.join(', ')} min`
          : 'No deliveries yet'
        : figureText(data.delivery.median, 'minutes');
  return (
    <dl className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
      <TodayTile
        label="Orders"
        value={figureText(data.orders, 'count')}
        sub={`${data.cardOrders} card, ${data.cashOrders} cash · was ${data.compare.orders}`}
      />
      {money && data.sales !== undefined ? (
        <TodayTile
          label="Sales"
          value={figureText(data.sales, 'money')}
          sub={
            data.compare.sales === undefined
              ? null
              : `was ${figureText(data.compare.sales, 'money')}`
          }
        />
      ) : null}
      <TodayTile
        label="On the way"
        value={figureText(data.onTheWay.count, 'count')}
        sub={data.onTheWay.cents === undefined ? null : figureText(data.onTheWay.cents, 'money')}
      />
      <TodayTile
        label="Cancelled"
        value={figureText(data.cancelled, 'count')}
        sub={data.refused > 0 ? `${data.refused} refused by the kitchen` : null}
      />
      <TodayTile
        label="Placed to door"
        value={delivery}
        sub={data.delivery && !data.delivery.tooFew ? 'typical today' : null}
      />
    </dl>
  );
}
