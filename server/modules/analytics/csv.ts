import { count, type CsvCell, type CsvNumber, money, toCsv } from '@/server/modules/earnings/csv';
import { addDays, type FileId, type IsoDate, type SectionId } from '@/lib/analytics/sections';
import { cancelReasonWords } from '@/lib/analytics/text';
import type { Figure, SectionOf } from './schema';
import { type DayFacts, type DoorMinutes, doorFigures, type Frame, ladderOf } from './shape';

/*
 * The overview's files (F16 A231, contract §8.2, trimmed to the kept figures). F9's writer:
 * UTF-8 with BOM, CRLF, money from cents with integer maths, the formula guard on every text
 * cell. No customer's name, email, phone or address is in any file: only dates, figures, code
 * and campaign words, dish names and (in the couriers file, as F9's report has it) courier names.
 */

export interface CsvFile {
  fileName: string;
  body: string;
  rows: number;
}

export interface CsvReaders {
  days: () => Promise<DayFacts[]>;
  minutes: () => Promise<DoorMinutes[]>;
  section: <S extends SectionId>(
    section: S,
    extra?: Record<string, string>,
  ) => Promise<SectionOf<S>>;
}

const ratio = (value: number, places = 4): CsvNumber => ({
  kind: 'number',
  value: value.toFixed(places),
});

/** A figure's cell: empty when there's no figure (never a 0 in its place). */
function figureCell(value: Figure | undefined): CsvCell {
  if (!value || 'suppressed' in value || value.value === null) return null;
  switch (value.kind) {
    case 'money':
      return money(value.value);
    case 'share':
      return ratio(value.value);
    case 'rate':
      return ratio(value.value, 1);
    case 'duration':
      return count(Math.round(value.value / 60));
    default:
      return count(value.value);
  }
}

/** Records written in the header's order: a column the role can't read is left out whole. */
function tableOf<C extends string>(
  columns: readonly C[],
  records: readonly Record<C, CsvCell>[],
): { header: readonly string[]; rows: CsvCell[][] } {
  return {
    header: columns,
    rows: records.map((record) => columns.map((column) => record[column])),
  };
}

const datesOf = (from: IsoDate, to: IsoDate): IsoDate[] => {
  const dates: IsoDate[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) dates.push(day);
  return dates;
};

const DAILY_MONEY = [
  'date',
  'orders',
  'card_orders',
  'cash_orders',
  'first_orders',
  'food',
  'code_discounts',
  'delivery_charged',
  'sales',
  'tax',
  'tips',
  'paid_card',
  'paid_cash',
  'paid_store_credit',
  'paid_by_customers',
  'card_refunds',
  'store_credit_given',
  'lost_disputes',
  'given_back',
  'kept_in_all',
  'cancelled',
  'unfinished_card_payments',
  'delivered',
  'on_time',
] as const;

/** SUPPORT's daily file (no read-sales): no sales, tax, tips or payment columns. */
const DAILY_SERVICE = [
  'date',
  'orders',
  'card_orders',
  'cash_orders',
  'first_orders',
  'card_refunds',
  'store_credit_given',
  'given_back',
  'cancelled',
  'unfinished_card_payments',
  'delivered',
  'on_time',
] as const;

function dailyRows(
  frame: Frame,
  days: DayFacts[],
): { header: readonly string[]; rows: CsvCell[][] } {
  const byDay = new Map(days.map((day) => [day.day, day]));
  const header = frame.shape.money ? DAILY_MONEY : DAILY_SERVICE;
  const rows = datesOf(frame.range.from, frame.range.to).map((date) => {
    const d = byDay.get(date);
    const value = (key: Exclude<keyof DayFacts, 'day'>) => d?.[key] ?? 0;
    const ladder = d ? ladderOf(d) : { sales: 0, paid: 0, kept: 0, average: null };
    const cells: Record<(typeof DAILY_MONEY)[number], CsvCell> = {
      date,
      orders: count(value('orders')),
      card_orders: count(value('cardOrders')),
      cash_orders: count(value('cashOrders')),
      first_orders: count(value('firstOrders')),
      food: money(value('food')),
      code_discounts: money(value('codeDiscounts')),
      delivery_charged: money(value('deliveryCharged')),
      sales: money(ladder.sales),
      tax: money(value('tax')),
      tips: money(value('tips')),
      paid_card: money(value('card')),
      paid_cash: money(value('cash')),
      paid_store_credit: money(value('creditSpent')),
      paid_by_customers: money(ladder.paid),
      card_refunds: money(value('cardRefunds')),
      store_credit_given: money(value('creditGiven')),
      lost_disputes: money(value('lostDisputes')),
      given_back: money(value('givenBack')),
      kept_in_all: money(ladder.kept),
      cancelled: count(value('cancelled')),
      unfinished_card_payments: count(value('unfinished')),
      delivered: count(value('delivered')),
      on_time: count(value('onTime')),
    };
    return header.map((column) => cells[column]);
  });
  return { header, rows };
}

function deliveryRows(frame: Frame, days: DayFacts[], minutes: DoorMinutes[]) {
  const byDay = new Map(days.map((day) => [day.day, day]));
  const minutesBy = new Map<IsoDate, DoorMinutes[]>();
  for (const row of minutes) minutesBy.set(row.day, [...(minutesBy.get(row.day) ?? []), row]);
  const header = [
    'date',
    'delivered',
    'placed_to_door_median_minutes',
    'nine_in_ten_within_minutes',
    'on_time',
    'late',
    'refused',
  ];
  const rows = datesOf(frame.range.from, frame.range.to).map((date): CsvCell[] => {
    const d = byDay.get(date);
    const door = doorFigures(minutesBy.get(date) ?? []);
    return [
      date,
      count(d?.delivered ?? 0),
      door.median === null ? null : count(door.median),
      door.p90 === null ? null : count(door.p90),
      count(d?.onTime ?? 0),
      count(d?.late ?? 0),
      count(d?.refused ?? 0),
    ];
  });
  return { header, rows };
}

/** One file's header and rows, from the page's own readers. */
export async function overviewCsv(
  file: FileId,
  frame: Frame,
  readers: CsvReaders,
): Promise<{ body: string; rows: number; from: IsoDate; to: IsoDate }> {
  const { from, to } = frame.range;
  let table: { header: readonly string[]; rows: CsvCell[][] };
  switch (file) {
    case 'daily':
      table = dailyRows(frame, await readers.days());
      break;
    case 'delivery':
      table = deliveryRows(frame, await readers.days(), await readers.minutes());
      break;
    case 'refunds': {
      const section = await readers.section('refunds');
      const f = section.figures;
      table = {
        header: ['group', 'item', 'orders', 'given_back', 'from', 'to'],
        rows: [
          [
            'Given back',
            'Card refunds',
            figureCell(f.cardRefundOrders),
            figureCell(f.cardRefunds),
            from,
            to,
          ],
          [
            'Given back',
            'Store credit given',
            figureCell(f.creditGivenOrders),
            figureCell(f.creditGiven),
            from,
            to,
          ],
          ['Given back', 'Lost disputes', null, figureCell(f.lostDisputes), from, to],
          [
            'Given back',
            'All given back',
            figureCell(f.givenBackOrders),
            figureCell(f.givenBack),
            from,
            to,
          ],
          ...section.byCancelReason.map((row): CsvCell[] => [
            'Cancelled',
            cancelReasonWords(row.reason),
            count(row.orders),
            null,
            from,
            to,
          ]),
        ],
      };
      break;
    }
    case 'codes': {
      const section = await readers.section('codes');
      table = {
        header: [
          'code',
          'uses',
          'gave_away',
          'first_orders',
          'paid_on_orders_with_it',
          'average_paid',
          'refunds_on_them',
          'net_paid',
          'on_its_way',
          'from',
          'to',
        ],
        rows: section.rows.map((row): CsvCell[] => [
          row.coupon.code,
          figureCell(row.uses),
          figureCell(row.gaveAway),
          figureCell(row.firstOrders),
          figureCell(row.paid),
          figureCell(row.averagePaid),
          figureCell(row.givenBack),
          figureCell(row.netPaid),
          count(row.onTheWay?.count ?? 0),
          from,
          to,
        ]),
      };
      break;
    }
    case 'campaigns': {
      const section = await readers.section('campaigns');
      const columns = [
        'campaign',
        'placement',
        'live_from',
        'live_to',
        'live_days',
        'code',
        'code_uses',
        'gave_away',
        'first_orders',
        'paid',
        'featured_sold',
        'featured_per_day',
      ] as const;
      table = tableOf(
        frame.shape.money ? columns : columns.filter((column) => column !== 'paid'),
        section.rows.map((row) => ({
          campaign: row.campaign.title,
          placement: row.campaign.placement,
          live_from: row.liveDays.first,
          live_to: row.liveDays.last,
          live_days: count(row.liveDays.days),
          code: row.code?.coupon.code ?? null,
          code_uses: figureCell(row.code?.uses),
          gave_away: figureCell(row.code?.gaveAway),
          first_orders: figureCell(row.code?.firstOrders),
          paid: figureCell(row.code?.paid),
          featured_sold: figureCell(row.featured?.quantity),
          featured_per_day:
            row.featured && row.featured.perDay !== null ? ratio(row.featured.perDay, 1) : null,
        })),
      );
      break;
    }
    case 'dishes': {
      const section = await readers.section('dishes', { sort: 'sold', cuisine: 'all' });
      const columns = [
        'rank',
        'dish',
        'cuisine',
        'sold',
        'item_sales',
        'share_of_food_sales',
      ] as const;
      table = tableOf(
        frame.shape.money ? columns : columns.slice(0, 4),
        section.rows.map((row) => ({
          rank: count(row.rank),
          dish: row.dish.name,
          cuisine: row.dish.cuisine.toLowerCase(),
          sold: figureCell(row.sold),
          item_sales: figureCell(row.itemSales),
          share_of_food_sales: figureCell(row.shareOfFood),
        })),
      );
      break;
    }
    case 'couriers': {
      const section = await readers.section('couriers');
      table = {
        header: [
          'courier',
          'online_minutes',
          'deliveries',
          'deliveries_per_hour',
          'average_on_road_minutes',
          'earned',
        ],
        rows: section.rows.map((row): CsvCell[] => [
          row.courier.name,
          count(Math.round(row.online / 60)),
          count(row.deliveries),
          row.deliveriesPerHour === null ? null : ratio(row.deliveriesPerHour, 1),
          row.roadAverage === null ? null : count(Math.round(row.roadAverage / 60)),
          money(row.earned),
        ]),
      };
      break;
    }
  }
  return { body: toCsv(table.header, table.rows), rows: table.rows.length, from, to };
}
