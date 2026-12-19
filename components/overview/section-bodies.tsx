'use client';

import { type ReactNode, useId } from 'react';
import type {
  CampaignRow,
  CodeRow,
  CourierRow,
  DishRow,
  Figure,
  SectionOf,
} from '@/server/modules/analytics/schema';
import type { SectionId } from '@/lib/analytics/sections';
import { cancelReasonWords, durationText, figureText, shortRange } from '@/lib/analytics/text';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { plural } from '@/lib/format';
import {
  cellText,
  type Compared,
  FigureTable,
  FigureTile,
  isSuppressed,
  seriesById,
  type TableColumn,
  TileGrid,
  WordsTile,
} from './figure-parts';
import { type ChartLayer, OverviewChart } from './overview-chart';
import type { DishOptions } from './queries';

/*
 * Each section's body (F16 design 8): tiles, then lists or tables, then charts. Every word a
 * figure needs comes from `lib/analytics/text.ts`; the server already left out what the role
 * may not read, so a missing figure is simply not drawn.
 */

export interface BodyProps<S extends SectionId> {
  data: SectionOf<S>;
  compared: Compared | null;
  half: boolean;
}

const NO_ORDERS = 'No orders in this range.';

const countOf = (figure: Figure | undefined) =>
  figure && !isSuppressed(figure) ? figure.value : null;

/** "84 orders" under a tile, or nothing when the count is hidden. */
function ordersSub(figure: Figure) {
  const value = countOf(figure);
  return value === null ? null : plural(value, 'order');
}

/** A cell's main words and a muted second line. */
function twoLines(main: ReactNode, sub: ReactNode, strong = true) {
  return (
    <>
      <span className={strong ? 'font-medium' : undefined}>{main}</span>
      {sub ? <span className="block text-muted-foreground">{sub}</span> : null}
    </>
  );
}

function chartTitle(base: string, data: { range: { by: 'day' | 'week' } }) {
  return `${base} per ${data.range.by}`;
}

function layersOf(
  series: SectionOf<'sales'>['series'],
  spec: [string, string, ChartLayer['mark']][],
) {
  const layers: ChartLayer[] = [];
  for (const [id, name, mark] of spec) {
    const found = seriesById(series, id);
    if (found) layers.push({ series: found, name, mark });
  }
  return layers;
}

export function SalesBody({ data, compared, half }: BodyProps<'sales'>) {
  const f = data.figures;
  const ladder: { key: string; label: string; figure: Figure; total?: boolean }[] = [
    { key: 'food', label: 'Food', figure: f.food },
    { key: 'codes', label: 'Code discounts', figure: f.codeDiscounts },
    { key: 'delivery', label: 'Delivery charged', figure: f.deliveryCharged },
    { key: 'sales', label: 'Sales', figure: f.sales, total: true },
    { key: 'tax', label: 'Tax', figure: f.tax },
    { key: 'tips', label: 'Tips', figure: f.tips },
    { key: 'paid', label: 'Paid by customers', figure: f.paid, total: true },
    { key: 'back', label: 'Given back', figure: f.givenBack },
    { key: 'kept', label: 'Kept in all', figure: f.kept, total: true },
  ];
  return (
    <>
      <TileGrid half={half}>
        <FigureTile label="Sales" figure={f.sales} compared={compared} />
        <FigureTile label="Paid by customers" figure={f.paid} compared={compared} />
        <FigureTile label="Kept in all" figure={f.kept} compared={compared} />
        <FigureTile label="Average order" figure={f.average} compared={compared} />
      </TileGrid>
      <div className="mt-4 overflow-x-auto rounded-2xl border border-neutral-6">
        <table className="w-full text-left text-body-5">
          <caption className="sr-only">From food to what Foodz kept</caption>
          <thead className="bg-neutral-7 font-medium text-neutral-2">
            <tr>
              <th scope="col" className="px-3 py-2.5 md:px-4">
                Line
              </th>
              <th scope="col" className="px-3 py-2.5 text-right md:px-4">
                Amount
              </th>
            </tr>
          </thead>
          <tbody className="text-neutral-1">
            {ladder.map((line) => (
              <tr
                key={line.key}
                className={
                  line.total
                    ? 'border-t-2 border-neutral-5 font-semibold'
                    : 'border-t border-neutral-6'
                }
              >
                <th scope="row" className="px-3 py-2.5 text-left font-[inherit] md:px-4">
                  {line.label}
                </th>
                <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums md:px-4">
                  {line.key === 'codes' || line.key === 'back' ? '−' : ''}
                  {cellText(line.figure)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <OverviewChart
        id="sales"
        title={chartTitle('Sales', data)}
        layers={layersOf(data.series, [
          ['sales', 'Sales', 'bar'],
          ['kept', 'Kept in all', 'line'],
        ])}
        earlier={compared ? `${compared.column}: sales` : null}
        includesToday={data.range.includesToday}
        empty={data.empty}
        emptyText={NO_ORDERS}
      />
    </>
  );
}

export function OrdersBody({ data, compared, half }: BodyProps<'orders'>) {
  const f = data.figures;
  const card = countOf(f.cardOrders);
  const cash = countOf(f.cashOrders);
  return (
    <>
      <TileGrid half={half}>
        <FigureTile
          label="Orders"
          figure={f.orders}
          compared={compared}
          sub={card !== null && cash !== null ? `${card} card, ${cash} cash` : null}
        />
        <FigureTile label="Customers" figure={f.customers} compared={compared} />
        <FigureTile label="First orders" figure={f.firstOrders} compared={compared} />
        <FigureTile label="Returning customers" figure={f.returning} compared={compared} />
        {f.average ? (
          <FigureTile label="Average order" figure={f.average} compared={compared} />
        ) : null}
      </TileGrid>
      <OverviewChart
        id="card-cash"
        title={chartTitle('Card and cash orders', data)}
        layers={layersOf(data.series, [
          ['cardOrders', 'Card orders', 'bar'],
          ['cashOrders', 'Cash orders', 'bar'],
        ])}
        earlier={null}
        includesToday={data.range.includesToday}
        empty={data.empty}
        emptyText={NO_ORDERS}
      />
    </>
  );
}

export function PaymentsBody({ data, compared, half }: BodyProps<'payments'>) {
  const f = data.figures;
  return (
    <TileGrid half={half}>
      <FigureTile label="Card" figure={f.card} compared={compared} sub={ordersSub(f.cardOrders)} />
      <FigureTile label="Cash" figure={f.cash} compared={compared} sub={ordersSub(f.cashOrders)} />
      <FigureTile
        label="Store credit spent"
        figure={f.creditSpent}
        compared={compared}
        sub={ordersSub(f.creditSpentOrders)}
      />
      <FigureTile label="Paid by customers" figure={f.paid} compared={compared} />
      <FigureTile label="Card share of orders" figure={f.cardShareOfOrders} compared={compared} />
      <FigureTile label="Card share of money" figure={f.cardShareOfMoney} compared={compared} />
      <FigureTile label="Card refunds" figure={f.cardRefunds} compared={compared} />
      <FigureTile label="Store credit given" figure={f.creditGiven} compared={compared} />
    </TileGrid>
  );
}

export function RefundsBody({ data, compared, half }: BodyProps<'refunds'>) {
  const f = data.figures;
  const givenBackOrders = countOf(f.givenBackOrders);
  const rate = isSuppressed(f.cancelRate) ? null : f.cancelRate.value;
  return (
    <>
      <TileGrid half={half}>
        <FigureTile
          label="Given back"
          figure={f.givenBack}
          compared={compared}
          sub={givenBackOrders === null ? null : plural(givenBackOrders, 'order')}
        />
        <FigureTile label="Card refunds" figure={f.cardRefunds} compared={compared} />
        <FigureTile label="Store credit given" figure={f.creditGiven} compared={compared} />
        <FigureTile label="Lost disputes" figure={f.lostDisputes} compared={compared} />
        <FigureTile
          label="Cancelled orders"
          figure={f.cancelled}
          compared={compared}
          sub={rate === null ? null : `${figureText(rate, 'share')} of orders`}
        />
        <FigureTile
          label="Cancelled orders were worth"
          figure={f.cancelledWorth}
          compared={compared}
        />
        <FigureTile label="Not finished yet" figure={f.unfinished} compared={compared} />
      </TileGrid>
      {data.pendingRefunds && data.pendingRefunds.count > 0 ? (
        <p className="mt-3 text-body-5 text-neutral-2">
          {plural(data.pendingRefunds.count, 'refund')} on the way (
          {figureText(data.pendingRefunds.cents, 'money')}), counted once they settle.
        </p>
      ) : null}
      <FigureTable
        label="Why orders were cancelled"
        rowHeader="reason"
        rowKey={(row) => row.reason}
        rows={data.byCancelReason}
        emptyText="No cancelled orders in this range."
        columns={[
          { key: 'reason', header: 'Reason', cell: (row) => cancelReasonWords(row.reason) },
          {
            key: 'orders',
            header: 'Orders',
            numeric: true,
            cell: (row) => figureText(row.orders, 'count'),
          },
        ]}
      />
      <OverviewChart
        id="given-back"
        title={chartTitle('Given back', data)}
        layers={layersOf(data.series, [['givenBack', 'Given back', 'bar']])}
        earlier={compared ? `${compared.column}: given back` : null}
        includesToday={data.range.includesToday}
        empty={data.empty}
        emptyText={NO_ORDERS}
      />
    </>
  );
}

const figureColumn = <Row,>(
  key: string,
  header: string,
  read: (row: Row) => Figure | undefined,
): TableColumn<Row> => ({ key, header, numeric: true, cell: (row) => cellText(read(row)) });

export function CodesBody({ data, compared }: BodyProps<'codes'>) {
  const f = data.figures;
  const columns: TableColumn<CodeRow>[] = [
    {
      key: 'code',
      header: 'Code',
      cell: (row) =>
        twoLines(row.coupon.code, row.coupon.firstOrderOnly ? 'First orders only' : null),
    },
    figureColumn('uses', 'Uses', (row) => row.uses),
    figureColumn('gaveAway', 'Gave away', (row) => row.gaveAway),
    figureColumn('firstOrders', 'First orders', (row) => row.firstOrders),
    figureColumn('paid', 'Paid', (row) => row.paid),
    figureColumn('averagePaid', 'Average paid', (row) => row.averagePaid),
    figureColumn('givenBack', 'Given back', (row) => row.givenBack),
    figureColumn('netPaid', 'Kept', (row) => row.netPaid),
  ];
  return (
    <>
      <TileGrid half={false}>
        <FigureTile label="Codes gave away" figure={f.gaveAway} compared={compared} />
        <FigureTile label="Orders with a code" figure={f.uses} compared={compared} />
        <FigureTile label="Share of orders" figure={f.ordersShare} compared={compared} />
        {f.fullPrice ? (
          <FigureTile label="Full price of those orders" figure={f.fullPrice} compared={compared} />
        ) : null}
        {f.shareOfFullPrice ? (
          <FigureTile label="Share of full price" figure={f.shareOfFullPrice} compared={compared} />
        ) : null}
      </TileGrid>
      <FigureTable
        label="Codes used in this range"
        rowHeader="code"
        rowKey={(row) => row.coupon.id}
        rows={data.rows}
        columns={columns}
        emptyText="No codes were used in this range."
      />
    </>
  );
}

export function CampaignsBody({ data }: BodyProps<'campaigns'>) {
  const hasPaid = data.rows.some((row) => row.code?.paid !== undefined);
  const columns: TableColumn<CampaignRow>[] = [
    {
      key: 'campaign',
      header: 'Campaign',
      cell: (row) => twoLines(row.campaign.title, row.campaign.placement),
    },
    {
      key: 'live',
      header: 'Live',
      cell: (row) =>
        twoLines(
          shortRange(row.liveDays.first, row.liveDays.last),
          `${row.liveDays.days} of ${plural(row.liveDays.ofRange, 'day')}${row.includesToday ? ', today so far' : ''}`,
          false,
        ),
    },
    { key: 'code', header: 'Code', cell: (row) => row.code?.coupon.code ?? '–' },
    figureColumn('uses', 'Uses', (row) => row.code?.uses),
    figureColumn('gaveAway', 'Gave away', (row) => row.code?.gaveAway),
    figureColumn('firstOrders', 'First orders', (row) => row.code?.firstOrders),
    ...(hasPaid ? [figureColumn<CampaignRow>('paid', 'Paid', (row) => row.code?.paid)] : []),
    {
      key: 'featured',
      header: 'Featured dishes sold',
      numeric: true,
      cell: (row) =>
        row.featured
          ? twoLines(
              cellText(row.featured.quantity),
              row.featured.perDay === null
                ? null
                : `${figureText(row.featured.perDay, 'rate')} a day`,
              false,
            )
          : '–',
    },
  ];
  return (
    <FigureTable
      label="Campaigns live in this range"
      rowHeader="campaign"
      rowKey={(row) => row.campaign.id}
      rows={data.rows}
      columns={columns}
      emptyText="No campaign was live in this range."
    />
  );
}

const CUISINE_WORDS = { KOREAN: 'Korean', THAI: 'Thai', VIETNAMESE: 'Vietnamese' } as const;

export function DishesBody({
  data,
  options,
  onOptions,
}: BodyProps<'dishes'> & { options: DishOptions; onOptions: (next: DishOptions) => void }) {
  const cuisineId = useId();
  const money = data.rows.some((row) => row.itemSales !== undefined);
  const columns: TableColumn<DishRow>[] = [
    { key: 'rank', header: '#', numeric: true, cell: (row) => row.rank },
    {
      key: 'dish',
      header: 'Dish',
      cell: (row) => twoLines(row.dish.name, CUISINE_WORDS[row.dish.cuisine]),
    },
    figureColumn('sold', 'Sold', (row) => row.sold),
    ...(money
      ? [
          figureColumn<DishRow>('itemSales', 'Item sales', (row) => row.itemSales),
          figureColumn<DishRow>('share', 'Share of food', (row) => row.shareOfFood),
        ]
      : []),
  ];
  const foot: { key: string; cells: ReactNode[]; total?: boolean }[] = [];
  if (data.others) {
    foot.push({
      key: 'others',
      cells: [
        '',
        plural(data.others.dishes, 'other dish', 'other dishes'),
        cellText(data.others.sold),
        ...(money ? [cellText(data.others.itemSales), ''] : []),
      ],
    });
  }
  if (data.totals) {
    foot.push({
      key: 'totals',
      total: true,
      cells: [
        '',
        'All dishes',
        cellText(data.totals.sold),
        ...(money ? [cellText(data.totals.itemSales), ''] : []),
      ],
    });
  }
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        {money ? (
          <ToggleGroup
            type="single"
            variant="outline"
            aria-label="Rank dishes by"
            value={options.sort}
            onValueChange={(sort) => {
              if (sort === 'sold' || sort === 'sales') onOptions({ ...options, sort });
            }}
          >
            <ToggleGroupItem value="sold" className="h-11 px-3 text-body-5">
              Most sold
            </ToggleGroupItem>
            <ToggleGroupItem value="sales" className="h-11 px-3 text-body-5">
              Most sales
            </ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        <div className="flex flex-col gap-1">
          <label htmlFor={cuisineId} className="text-body-5 font-medium text-neutral-2">
            Cuisine
          </label>
          <NativeSelect
            id={cuisineId}
            value={options.cuisine}
            onChange={(event) => {
              const cuisine = event.target.value;
              if (
                cuisine === 'all' ||
                cuisine === 'korean' ||
                cuisine === 'thai' ||
                cuisine === 'vietnamese'
              ) {
                onOptions({ ...options, cuisine });
              }
            }}
            className="h-11 min-w-40"
          >
            <NativeSelectOption value="all">All cuisines</NativeSelectOption>
            <NativeSelectOption value="korean">Korean</NativeSelectOption>
            <NativeSelectOption value="thai">Thai</NativeSelectOption>
            <NativeSelectOption value="vietnamese">Vietnamese</NativeSelectOption>
          </NativeSelect>
        </div>
      </div>
      <FigureTable
        label="Top dishes in this range"
        rowHeader="dish"
        rowKey={(row) => row.dish.id}
        rows={data.rows}
        columns={columns}
        foot={foot}
        emptyText="No dishes sold in this range."
      />
    </>
  );
}

export function DeliveryBody({ data, compared }: BodyProps<'delivery'>) {
  const f = data.figures;
  const onTimeCount = countOf(f.onTimeCount);
  return (
    <>
      <TileGrid half={false}>
        <FigureTile label="Delivered" figure={f.delivered} compared={compared} />
        {data.tooFew ? (
          <WordsTile
            label="Placed to door"
            words={
              data.tooFew.minutes.length > 0
                ? `${data.tooFew.minutes.join(', ')} min`
                : 'No deliveries'
            }
            sub="Too few deliveries for a typical time"
          />
        ) : (
          <>
            <FigureTile label="Placed to door, typical" figure={f.doorMedian} compared={compared} />
            <FigureTile label="9 in 10 arrive within" figure={f.doorP90} compared={compared} />
          </>
        )}
        <FigureTile
          label="On time"
          figure={f.onTime}
          compared={compared}
          sub={onTimeCount === null ? null : plural(onTimeCount, 'order')}
        />
        <FigureTile label="Late" figure={f.late} compared={compared} />
        <FigureTile label="Refused by the kitchen" figure={f.refused} compared={compared} />
      </TileGrid>
      <OverviewChart
        id="door"
        title={chartTitle('Placed to door', data)}
        layers={layersOf(data.series, [
          ['doorMedian', 'Typical', 'line'],
          ['doorP90', '9 in 10 within', 'dotted'],
        ])}
        earlier={compared ? `${compared.column}: typical` : null}
        includesToday={data.range.includesToday}
        empty={data.empty}
        emptyText="No deliveries in this range."
      />
    </>
  );
}

export function CouriersBody({ data, compared }: BodyProps<'couriers'>) {
  const f = data.figures;
  const columns: TableColumn<CourierRow>[] = [
    { key: 'courier', header: 'Courier', cell: (row) => row.courier.name },
    { key: 'online', header: 'Online', numeric: true, cell: (row) => durationText(row.online) },
    {
      key: 'deliveries',
      header: 'Deliveries',
      numeric: true,
      cell: (row) => figureText(row.deliveries, 'count'),
    },
    {
      key: 'perHour',
      header: 'Per hour online',
      numeric: true,
      cell: (row) => figureText(row.deliveriesPerHour, 'rate'),
    },
    {
      key: 'road',
      header: 'Average on the road',
      numeric: true,
      cell: (row) => (row.roadAverage === null ? '–' : durationText(row.roadAverage)),
    },
    {
      key: 'earned',
      header: 'Earned',
      numeric: true,
      cell: (row) => figureText(row.earned, 'money'),
    },
  ];
  return (
    <>
      <TileGrid half={false}>
        <FigureTile label="Couriers who worked" figure={f.couriers} compared={compared} />
        <FigureTile label="Time online" figure={f.online} compared={compared} />
        <FigureTile label="Deliveries" figure={f.deliveries} compared={compared} />
        <FigureTile
          label="Deliveries per hour online"
          figure={f.deliveriesPerHour}
          compared={compared}
        />
        <FigureTile label="Couriers earned" figure={f.earned} compared={compared} />
      </TileGrid>
      <FigureTable
        label="Couriers in this range"
        rowHeader="courier"
        rowKey={(row) => row.courier.id}
        rows={data.rows}
        columns={columns}
        emptyText="No courier was online in this range."
      />
      <OverviewChart
        id="deliveries"
        title={chartTitle('Deliveries', data)}
        layers={layersOf(data.series, [['deliveries', 'Deliveries', 'bar']])}
        earlier={compared ? `${compared.column}: deliveries` : null}
        includesToday={data.range.includesToday}
        empty={data.empty}
        emptyText="No deliveries in this range."
      />
    </>
  );
}
