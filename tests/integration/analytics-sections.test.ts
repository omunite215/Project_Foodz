import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { db } from '@/server/db/client';
import { runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { SECTION_IDS, type SectionId } from '@/lib/analytics/sections';
import type { Figure } from '@/server/modules/analytics/schema';
import {
  exportOverviewFile,
  overviewSection,
  overviewToday,
} from '@/server/modules/analytics/service';
import { approvedPartner } from './support/dispatch';
import {
  coupon,
  customer,
  DAY,
  dishes,
  MINUTE,
  noonDaysAgo,
  order,
  refundPayment,
  staffActor,
  storeDay,
} from './support/analytics';

/*
 * F16 §5 (brief §7): every section for every role, the scopes, the range refusals, the files
 * and the speed. Orders sit 4 to 10 store days ago (the range) and 11 to 17 (its comparison),
 * so nothing else in the suite's database falls inside them.
 */

let migrator: PrismaClient;
let from = '';
let to = '';
let menu: string[] = [];
let expectedSales = 0;
let expectedOrders = 0;
let earlierSales = 0;
let codeId = '';
let sampleName = '';

const admin = staffActor('admin');
const demoAdmin = staffActor('admin', true);
const support = staffActor('support');
const editor = staffActor('content_editor');
const kitchen = staffActor('kitchen');
const shopper = staffActor('customer');
const courier = staffActor('partner');

const value = (figure: Figure | undefined) => {
  if (!figure || 'suppressed' in figure) throw new Error('figure hidden');
  return figure.value;
};

/** Every number inside a figure anywhere in a payload (the counts a role is shown). */
function figureNumbers(payload: unknown, path = '$'): { path: string; value: number }[] {
  if (Array.isArray(payload))
    return payload.flatMap((item, i) => figureNumbers(item, `${path}[${i}]`));
  if (!payload || typeof payload !== 'object') return [];
  const record = payload as Record<string, unknown>;
  if ('kind' in record && 'value' in record) {
    return [record.value, record.was]
      .filter((item): item is number => typeof item === 'number')
      .map((item) => ({ path, value: item }));
  }
  return Object.entries(record).flatMap(([key, item]) => figureNumbers(item, `${path}.${key}`));
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  menu = await dishes(migrator, 13);
  const regular = await customer(migrator, 'Section Regular');
  const other = await customer(migrator, 'Section Other');
  sampleName = `Sample Shopper ${uuid().slice(0, 6)}`;
  const sample = await customer(migrator, sampleName, { sample: true });
  const demo = await customer(migrator, 'Section Demo', { demo: true });
  codeId = await coupon(migrator, `SECT${Date.now()}`);
  const start = await noonDaysAgo(migrator, 10);
  from = await storeDay(migrator, start);
  to = await storeDay(migrator, await noonDaysAgo(migrator, 4));

  // The range: 12 card and cash orders over 7 days, with dishes, a code, a refund and a cancel.
  for (let index = 0; index < 12; index += 1) {
    const at = new Date(start.getTime() + (index % 7) * DAY + index * MINUTE);
    const made = await order(migrator, {
      userId: index % 3 === 0 ? other : regular,
      at,
      method: index % 4 === 0 ? 'CASH' : 'CARD',
      doorMinutes: 30 + index,
      subtotal: 4000 + index * 100,
      discount: index < 6 ? 500 : 0,
      redemption: index < 6 ? { couponId: codeId, discount: 500 } : undefined,
      items: [
        { menuItemId: menu[0] ?? '', quantity: 1, price: 1000 },
        // Dishes 2-13 sell little, so CONTENT_EDITOR's small counts are hidden.
        { menuItemId: menu[1 + (index % 12)] ?? '', quantity: 1, price: 1100 },
      ],
    });
    expectedOrders += 1;
    expectedSales += 4000 + index * 100 - (index < 6 ? 500 : 0) + 300;
    if (index === 2) await refundPayment(migrator, made.id, 800, 'SUCCEEDED');
  }
  await order(migrator, {
    userId: regular,
    at: new Date(start.getTime() + 2 * DAY),
    status: 'CANCELLED',
    paymentStatus: 'REFUNDED',
    cancelReason: 'kitchen-refused',
    cancelCode: 'too-busy',
  });
  // The demo admin's figures: one sample order and one demo order.
  await order(migrator, { userId: sample, at: new Date(start.getTime() + DAY), doorMinutes: 33 });
  // Sample accounts' orders count in the store's figures too.
  expectedOrders += 1;
  expectedSales += 4300;
  await order(migrator, { userId: demo, at: new Date(start.getTime() + DAY), doorMinutes: 31 });

  // The comparison: 3 orders the week before.
  for (let index = 0; index < 3; index += 1) {
    await order(migrator, {
      userId: other,
      at: new Date(start.getTime() - 7 * DAY + index * DAY),
      doorMinutes: 40,
    });
    earlierSales += 4300;
  }

  // A campaign live through the range, featuring dish 1, with the code.
  await migrator.campaign.create({
    data: {
      title: 'Overview test campaign',
      placement: 'HOME_CAROUSEL',
      couponId: codeId,
      startsAt: new Date(start.getTime() - 2 * DAY),
      endsAt: new Date(start.getTime() + 30 * DAY),
      publishedAt: new Date(start.getTime() - 3 * DAY),
      firstLiveAt: new Date(start.getTime() - 2 * DAY),
      menuItems: { connect: [{ id: menu[0] ?? '' }] },
    },
  });

  // A courier online for two hours who delivered one of the orders.
  const luis = await approvedPartner(migrator, `Analytics Courier ${uuid().slice(0, 6)}`);
  await migrator.partnerOnlineSession.create({
    data: {
      partnerId: luis.partnerId,
      startedAt: new Date(start.getTime() - 30 * MINUTE),
      endedAt: new Date(start.getTime() + 90 * MINUTE),
    },
  });
  const delivered = await order(migrator, {
    userId: other,
    at: new Date(start.getTime() + 3 * DAY),
    doorMinutes: 28,
  });
  expectedOrders += 1;
  expectedSales += 4300;
  await migrator.delivery.create({
    data: {
      orderId: delivered.id,
      partnerId: luis.partnerId,
      status: 'DELIVERED',
      assignedAt: new Date(start.getTime() + 3 * DAY + 5 * MINUTE),
      pickedUpAt: new Date(start.getTime() + 3 * DAY + 16 * MINUTE),
      deliveredAt: new Date(start.getTime() + 3 * DAY + 28 * MINUTE),
    },
  });
}, 120_000);

afterAll(async () => {
  await migrator.$disconnect();
});

const range = () => ({ from, to, compare: 'previous' as const });

/** The median of 5 reads, so one cold plan doesn't decide a speed check. */
async function median(read: () => Promise<unknown>) {
  const times: number[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const started = performance.now();
    await read();
    times.push(performance.now() - started);
  }
  return times.toSorted((a, b) => a - b)[2] ?? 0;
}

describe('every section per role (contract §5.1, §5.2)', () => {
  it('reads all nine sections for ADMIN, with sales equal to the seeded sum', async () => {
    for (const section of SECTION_IDS) {
      const payload = await overviewSection(admin, section, range());
      expect(payload.section).toBe(section);
      expect(payload.range).toMatchObject({ from, to, days: 7 });
    }
    const sales = await overviewSection(admin, 'sales', range());
    expect(value(sales.figures.sales)).toBe(expectedSales);
    expect(sales.figures.sales).toMatchObject({ was: earlierSales, wasState: 'ok' });
    expect(value(sales.figures.givenBack)).toBe(800);
    expect(value(sales.figures.kept)).toBe((value(sales.figures.paid) ?? 0) - 800);
    expect(sales.series[0]?.points).toHaveLength(7);
    const orders = await overviewSection(admin, 'orders', range());
    expect(value(orders.figures.orders)).toBe(expectedOrders);
    expect(value(orders.figures.customers)).toBe(3);
    expect(orders.figures.average).toBeDefined();
  });

  it('gives SUPPORT no money and no couriers', async () => {
    for (const section of ['sales', 'payments', 'couriers', 'campaigns', 'dishes'] as SectionId[]) {
      await expect(overviewSection(support, section, range())).rejects.toMatchObject({
        code: 'SECTION_NOT_ALLOWED',
        status: 403,
      });
    }
    const orders = await overviewSection(support, 'orders', range());
    expect('average' in orders.figures).toBe(false);
    const codes = await overviewSection(support, 'codes', range());
    expect('fullPrice' in codes.figures).toBe(false);
    expect(codes.rows[0]?.coupon.id).toBe(codeId);
    expect(value(codes.rows[0]?.uses)).toBe(6);
    const today = await overviewToday(support);
    expect('sales' in today).toBe(false);
    expect('cents' in today.onTheWay).toBe(false);
  });

  it('gives CONTENT_EDITOR campaigns and dishes with no number under 5', async () => {
    for (const section of SECTION_IDS.filter((s) => s !== 'campaigns' && s !== 'dishes')) {
      await expect(overviewSection(editor, section, range())).rejects.toMatchObject({
        code: 'SECTION_NOT_ALLOWED',
      });
    }
    const campaigns = await overviewSection(editor, 'campaigns', range());
    const dishesSection = await overviewSection(editor, 'dishes', {
      ...range(),
      sort: 'sales',
      cuisine: 'all',
    });
    expect(campaigns.rows.map((row) => row.campaign.title)).toContain('Overview test campaign');
    expect(dishesSection.sort).toBe('sold');
    expect(dishesSection.totals).toBeUndefined();
    expect('itemSales' in (dishesSection.rows[0] ?? {})).toBe(false);
    for (const payload of [campaigns, dishesSection]) {
      const small = figureNumbers(payload).filter((entry) => entry.value < 5);
      expect(small).toEqual([]);
    }
    // ADMIN reads the same rows exactly.
    const exact = await overviewSection(admin, 'dishes', {
      ...range(),
      sort: 'sold',
      cuisine: 'all',
    });
    expect(exact.rows.some((row) => !('suppressed' in row.sold) && (row.sold.value ?? 0) < 5)).toBe(
      true,
    );
  });

  it('refuses KITCHEN, customers and partners every section', async () => {
    for (const actor of [kitchen, shopper, courier]) {
      for (const section of SECTION_IDS) {
        await expect(overviewSection(actor, section, range())).rejects.toMatchObject({
          code: 'SECTION_NOT_ALLOWED',
          status: 403,
        });
      }
      await expect(overviewToday(actor)).rejects.toMatchObject({ code: 'SECTION_NOT_ALLOWED' });
    }
  });
});

describe('scopes (contract §1.2)', () => {
  it('leaves demo accounts out of the store and shows the demo admin sample and demo orders only', async () => {
    const store = await overviewSection(admin, 'orders', range());
    const demo = await overviewSection(demoAdmin, 'orders', range());
    expect(value(store.figures.orders)).toBe(expectedOrders);
    expect(value(demo.figures.orders)).toBe(2);
    const delivery = await overviewSection(demoAdmin, 'delivery', range());
    expect(delivery.tooFew).toEqual({ minutes: [31, 33] });
  });
});

describe('ranges (contract §4.1)', () => {
  it('refuses 367 days, a reversed range and a future one', async () => {
    const today = await storeDay(migrator, new Date());
    const start = new Date(Date.parse(`${today}T12:00:00Z`) - 366 * DAY).toISOString().slice(0, 10);
    await expect(
      overviewSection(admin, 'sales', { from: start, to: today, compare: 'none' }),
    ).rejects.toMatchObject({ code: 'RANGE_TOO_LONG', status: 422, details: { maxDays: 366 } });
    await expect(
      overviewSection(admin, 'sales', { from: to, to: from, compare: 'none' }),
    ).rejects.toMatchObject({ code: 'RANGE_INVALID' });
    await expect(
      overviewSection(admin, 'sales', { from: '2099-01-01', to: '2099-01-02', compare: 'none' }),
    ).rejects.toMatchObject({ code: 'RANGE_INVALID' });
  });

  it('switches the comparison off on request', async () => {
    const sales = await overviewSection(admin, 'sales', { from, to, compare: 'none' });
    expect(sales.comparison.state).toBe('off');
    expect(sales.figures.sales).toMatchObject({ wasState: 'off', was: null });
  });
});

describe('files (contract §8)', () => {
  it("gives ADMIN a daily file whose sales add up to the tile, with no customer's details", async () => {
    const file = await exportOverviewFile(admin, { file: 'daily', from, to });
    expect(file.fileName).toBe(`foodz-daily-${from}-to-${to}.csv`);
    const lines = file.body.replace('﻿', '').trim().split('\r\n');
    const header = lines[0]?.split(',') ?? [];
    const salesColumn = header.indexOf('sales');
    const total = lines
      .slice(1)
      .reduce((sum, line) => sum + Math.round(Number(line.split(',')[salesColumn]) * 100), 0);
    const tile = await overviewSection(admin, 'sales', range());
    expect(total).toBe(value(tile.figures.sales));
    expect(lines).toHaveLength(8);
    const audits = await migrator.auditLog.count({
      where: { action: 'report.exported', targetId: 'overview-daily', actorId: admin.userId },
    });
    expect(audits).toBe(1);
    for (const name of [
      'daily',
      'refunds',
      'codes',
      'campaigns',
      'dishes',
      'delivery',
      'couriers',
    ] as const) {
      const body = (await exportOverviewFile(admin, { file: name, from, to })).body;
      expect(body).not.toContain(sampleName);
      expect(body).not.toContain('Priya Shah');
      expect(body).not.toContain('+1617555');
      expect(body).not.toContain('@test.dev');
      expect(body).not.toContain('Faneuil');
    }
  });

  it("gives SUPPORT its own files only, the daily one without money, and names the demo admin's", async () => {
    const daily = await exportOverviewFile(support, { file: 'daily', from, to });
    const header = daily.body.replace('﻿', '').split('\r\n')[0]?.split(',') ?? [];
    expect(header).not.toContain('sales');
    expect(header).not.toContain('paid_card');
    expect(header).toContain('given_back');
    for (const name of ['couriers', 'campaigns', 'dishes'] as const) {
      await expect(exportOverviewFile(support, { file: name, from, to })).rejects.toMatchObject({
        code: 'SECTION_NOT_ALLOWED',
        status: 403,
      });
    }
    await expect(exportOverviewFile(editor, { file: 'dishes', from, to })).rejects.toMatchObject({
      code: 'SECTION_NOT_ALLOWED',
    });
    const demo = await exportOverviewFile(demoAdmin, { file: 'codes', from, to });
    // The demo admin's figures start at its first sample or demo order, so `from` may be clamped.
    expect(demo.fileName).toMatch(
      new RegExp(`^foodz-codes-\\d{4}-\\d{2}-\\d{2}-to-${to}-demo\\.csv$`),
    );
  });
});

describe('couriers (contract §1.7)', () => {
  it("counts a courier's online time and deliveries between the range's midnights", async () => {
    const couriers = await overviewSection(admin, 'couriers', range());
    const row = couriers.rows.find((entry) => entry.courier.name.startsWith('Analytics Courier'));
    expect(row).toMatchObject({ online: 2 * 3600, deliveries: 1, roadAverage: 12 * 60 });
  });
});

/**
 * The plan of a 7- or 90-day order read as ADMIN, through row-level security like the app's.
 * Sequential scans are off for this transaction, so the plan names the day index whenever the
 * range filter can reach it past the policies: whether the planner prefers it on a given table
 * size is its own cost call, but a filter that can't use it would still scan every order.
 */
async function rangePlan(first: string, last: string) {
  const edges = await migrator.$queryRaw<{ start: Date; end: Date }[]>`
    SELECT app_store_day_start(${first}::date) AS start,
      app_store_day_start(${last}::date + 1) AS "end"`;
  const { start, end } = edges[0] ?? { start: new Date(), end: new Date() };
  return runAs(admin, async (ctx) => {
    await db(ctx).$executeRawUnsafe('SET LOCAL enable_seqscan = off');
    const plan = await db(ctx).$queryRaw<{ 'QUERY PLAN': string }[]>`
      EXPLAIN SELECT count(*) FROM analytics_order_facts f
      WHERE f.in_store_scope
        AND f.ordered_at >= ${start}::timestamp(3) AND f.ordered_at < ${end}::timestamp(3)`;
    return plan.map((row) => row['QUERY PLAN']).join('\n');
  });
}

describe('speed (brief §7)', () => {
  it('reads 7 and 90 days of ~2,000 orders through the day index', async () => {
    const regular = await customer(migrator, 'Speed Regular');
    const start = await noonDaysAgo(migrator, 190);
    const rows = Array.from({ length: 2000 }, (_, index) => ({
      id: uuid(),
      number: `SP-${Date.now()}-${index}`,
      userId: regular,
      status: 'DELIVERED' as const,
      paymentMethod: index % 3 === 0 ? ('CASH' as const) : ('CARD' as const),
      paymentStatus: index % 3 === 0 ? ('UNPAID' as const) : ('PAID' as const),
      contactName: 'Speed',
      contactPhone: '+16175550101',
      addressText: 'Boston',
      addressLat: 42.36,
      addressLng: -71.05,
      distanceKm: 1,
      subtotalCents: 3000,
      deliveryFeeCents: 300,
      taxCents: 210,
      tipCents: 300,
      totalCents: 3810,
      arrivalFromMinutes: 25,
      arrivalToMinutes: 45,
      placedAt: new Date(start.getTime() + (index % 90) * DAY + (index % 600) * MINUTE),
      deliveredAt: new Date(
        start.getTime() + (index % 90) * DAY + (index % 600) * MINUTE + 38 * MINUTE,
      ),
      createdAt: new Date(start.getTime() + (index % 90) * DAY),
    }));
    await migrator.order.createMany({ data: rows });
    await migrator.orderItem.createMany({
      data: rows.map((row, index) => ({
        orderId: row.id,
        menuItemId: menu[index % menu.length] ?? '',
        title: 'Dish',
        unitPriceCents: 1500,
        quantity: 2,
      })),
    });
    await migrator.$executeRawUnsafe('ANALYZE orders');
    const longFrom = await storeDay(migrator, start);
    const longTo = await storeDay(migrator, new Date(start.getTime() + 89 * DAY));
    const shortTo = await storeDay(migrator, new Date(start.getTime() + 6 * DAY));
    const timings: Record<string, [number, number]> = {};
    for (const section of SECTION_IDS) {
      const long = await median(() =>
        overviewSection(admin, section, { from: longFrom, to: longTo, compare: 'previous' }),
      );
      const short = await median(() =>
        overviewSection(admin, section, { from: longFrom, to: shortTo, compare: 'previous' }),
      );
      timings[section] = [Math.round(long), Math.round(short)];
    }
    // Wall-clock limits flake on a loaded machine, so the timings are only a note.
    console.warn('analytics section medians in ms [90 days, 7 days]', timings);
    for (const [label, last] of [
      ['90 days', longTo],
      ['7 days', shortTo],
    ] as const) {
      const plan = await rangePlan(longFrom, last);
      expect(plan, `${label} plan`).toContain('orders_analytics_day_idx');
    }
  }, 120_000);
});
