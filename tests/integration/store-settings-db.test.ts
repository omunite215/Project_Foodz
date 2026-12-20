import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { db } from '@/server/db/client';
import { type Actor, runAs, runAsSystem } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { siteSettings } from '../../prisma/seeding/content';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders, switchBrowser } from './support/browser';
import {
  closeAllWeek,
  customer,
  dishIds,
  openAllDay,
  press,
  restoreHours,
} from './support/checkout';
import { signedInAgo, type StaffMember, staffMember } from './support/staff';

/*
 * F18 store settings at the database and through their actions (contract §21.5-§21.8, §9, §11,
 * S1): `foodz_app` can't write `site_settings`; the writer functions refuse the demo admin,
 * SUPPORT and a banned admin; the guard stops a store column moved by any other definer
 * function; the location trigger; the save's replay, stale version, code step, ticks and move
 * rules; pausing; and checkout refusing while new orders are paused.
 */

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: [] })),
  publish: vi.fn<(channel: string, event: string, data: unknown) => Promise<void>>(
    async () => undefined,
  ),
}));
vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/realtime/pusher', () => ({
  publish: mocks.publish,
  signSubscription: vi.fn<() => void>(),
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const actions = await import('@/server/modules/store-settings/actions');
const service = await import('@/server/modules/store-settings/service');
const { placeOrderAction } = await import('@/server/modules/orders/actions');
const { moveMeters } = await import('@/server/modules/store-settings/rules');

const DENIED = /permission denied|insufficient_privilege|42501/i;

let migrator: PrismaClient;
let admin: StaffMember;
let support: StaffMember;
let kitchen: StaffMember;
let demoAdmin: StaffMember;
let bannedAdmin: StaffMember;
let dish: Record<string, string> = {};

const version = async () =>
  (await migrator.siteSettings.findUniqueOrThrow({ where: { id: 1 } })).storeVersion;

const delivery = (over: Record<string, number> = {}) => ({
  section: 'delivery' as const,
  values: {
    deliveryRadiusKm: siteSettings.deliveryRadiusKm,
    baseDeliveryFeeCents: siteSettings.baseDeliveryFeeCents,
    perKmFeeCents: siteSettings.perKmFeeCents,
    ...over,
  },
});

const kitchenAt = (lat: number, lng: number) => ({
  section: 'kitchen' as const,
  values: {
    storeName: siteSettings.storeName,
    addressText: siteSettings.addressText,
    point: { lat, lng },
  },
});

const as = (member: StaffMember) => {
  switchBrowser(member.browser);
  return member;
};

const clearPause = () =>
  migrator.siteSettings.update({
    where: { id: 1 },
    data: { ordersPausedUntil: null, ordersPausedAt: null, ordersPausedUntilClosing: false },
  });

const callAs = (actor: Actor, sql: string) => runAs(actor, (ctx) => db(ctx).$queryRawUnsafe(sql));

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  dish = await dishIds(migrator);
  admin = await staffMember(migrator, 'admin', { name: 'Robin Hayes' });
  support = await staffMember(migrator, 'support');
  kitchen = await staffMember(migrator, 'kitchen');
  demoAdmin = await staffMember(migrator, 'admin', { demo: true });
  bannedAdmin = await staffMember(migrator, 'admin');
  await migrator.user.update({ where: { id: bannedAdmin.userId }, data: { banned: true } });
  await openAllDay(migrator);
}, 120_000);

/** The seeded values again (the table owner passes the guard, as fixtures do). */
async function resetStore() {
  await migrator.siteSettings.update({
    where: { id: 1 },
    data: {
      storeName: siteSettings.storeName,
      addressText: siteSettings.addressText,
      lat: siteSettings.lat,
      lng: siteSettings.lng,
      deliveryRadiusKm: siteSettings.deliveryRadiusKm,
      baseDeliveryFeeCents: siteSettings.baseDeliveryFeeCents,
      perKmFeeCents: siteSettings.perKmFeeCents,
      taxRateBps: siteSettings.taxRateBps,
    },
  });
}

afterAll(async () => {
  await clearPause();
  await restoreHours(migrator);
  await resetStore();
  await migrator.$disconnect();
});

describe('who writes site_settings (§21.5, §21.8)', () => {
  it.each([
    ['UPDATE', "UPDATE site_settings SET store_name = 'Hacked' WHERE id = 1"],
    ['UPDATE of a content column', "UPDATE site_settings SET contact_phone = 'x' WHERE id = 1"],
    ['DELETE', 'DELETE FROM site_settings'],
  ])('%s is refused to the app role, even for the system and a real admin', async (_l, sql) => {
    await expect(runAsSystem('tamper', (ctx) => db(ctx).$executeRawUnsafe(sql))).rejects.toThrow(
      DENIED,
    );
    await expect(runAs(admin.actor, (ctx) => db(ctx).$executeRawUnsafe(sql))).rejects.toThrow(
      DENIED,
    );
  });

  it('every writer function refuses the demo admin, support, the kitchen and a banned admin', async () => {
    const v = await version();
    const calls = [
      `SELECT * FROM app_store_settings_save('tax', '{"taxRateBps":700}', ${v}, '${uuid()}', true)`,
      `SELECT * FROM app_store_pause(now() + interval '15 minutes', false)`,
      'SELECT * FROM app_store_resume()',
      'SELECT app_store_orders_in_progress()',
    ];
    for (const sql of calls) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time
      await expect(callAs(demoAdmin.actor, sql)).rejects.toThrow(/DEMO_READ_ONLY/);
      for (const who of [support, kitchen, bannedAdmin]) {
        // oxlint-disable-next-line no-await-in-loop -- one role at a time
        await expect(callAs(who.actor, sql)).rejects.toThrow(DENIED);
      }
    }
  });

  it('the guard stops another definer function moving a store column, but not a content one', async () => {
    await migrator.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_f15_style_write(p_store boolean) RETURNS void
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      BEGIN
        IF p_store THEN
          UPDATE site_settings SET tax_rate_bps = 0 WHERE id = 1;
        ELSE
          UPDATE site_settings SET seo = seo WHERE id = 1;
        END IF;
      END $$`);
    await migrator.$executeRawUnsafe(
      'GRANT EXECUTE ON FUNCTION test_f15_style_write(boolean) TO foodz_app',
    );
    try {
      await expect(
        callAs(admin.actor, 'SELECT (SELECT 1 FROM test_f15_style_write(true)) = 1 AS done'),
      ).rejects.toThrow(DENIED);
      await expect(
        callAs(admin.actor, 'SELECT (SELECT 1 FROM test_f15_style_write(false)) = 1 AS done'),
      ).resolves.toEqual([{ done: true }]);
    } finally {
      await migrator.$executeRawUnsafe('DROP FUNCTION test_f15_style_write(boolean)');
    }
  });

  it("refuses a time zone other than the store's, even to the owner", async () => {
    await expect(
      migrator.siteSettings.update({ where: { id: 1 }, data: { timezone: 'Europe/Paris' } }),
    ).rejects.toThrow(/site_settings_timezone_pinned|check constraint/i);
  });

  it('refuses a risky change without the code step at the function', async () => {
    const v = await version();
    await expect(
      callAs(
        admin.actor,
        `SELECT * FROM app_store_settings_save('tax', '{"taxRateBps":650}', ${v}, '${uuid()}', false)`,
      ),
    ).rejects.toThrow(/STEP_UP_REQUIRED/);
  });
});

describe('saving a section (§9.3)', () => {
  it('saves the hours, replays the same key and refuses an older version', async () => {
    as(admin);
    const before = await version();
    const key = uuid();
    const weeklyHours = (['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const).map(
      (weekday) => ({ weekday, hours: { open: '00:00', close: '00:00' } }),
    );
    const change = { section: 'hours' as const, values: { weeklyHours } };
    const first = await actions.saveStoreSectionAction({
      change,
      baseVersion: before,
      key,
      ticks: [],
    });
    expect(first?.serverError).toBeUndefined();
    expect(first?.data).toMatchObject({ version: before + 1, replayed: false });
    const again = await actions.saveStoreSectionAction({
      change,
      baseVersion: before,
      key,
      ticks: [],
    });
    expect(again?.data).toMatchObject({ version: before + 1, replayed: true });
    expect(await version()).toBe(before + 1);
    const stale = await actions.saveStoreSectionAction({
      change,
      baseVersion: before,
      key: uuid(),
      ticks: [],
    });
    expect(stale?.serverError?.code).toBe('STALE_VERSION');
    const entry = await migrator.auditLog.findFirst({
      where: { action: 'settings.changed', actorId: admin.userId },
      orderBy: { id: 'desc' },
    });
    expect(entry?.data).toMatchObject({
      version: before + 1,
      section: 'hours',
      codeChecked: false,
    });
  });

  it('asks for the code once the window has passed, and accepts a good one', async () => {
    as(admin);
    await signedInAgo(migrator, admin.userId, 30);
    const v = await version();
    const change = delivery({ perKmFeeCents: 60 });
    const refused = await actions.saveStoreSectionAction({
      change,
      baseVersion: v,
      key: uuid(),
      ticks: [],
    });
    expect(refused?.serverError?.code).toBe('STEP_UP_REQUIRED');
    const saved = await actions.saveStoreSectionAction({
      change,
      baseVersion: v,
      key: uuid(),
      ticks: [],
      stepUp: { method: 'totp', code: await admin.code() },
    });
    expect(saved?.serverError).toBeUndefined();
    const row = await migrator.siteSettings.findUniqueOrThrow({ where: { id: 1 } });
    expect(row.perKmFeeCents).toBe(60);
    const step = await migrator.auditLog.findFirst({
      where: { action: 'staff.step-up', actorId: admin.userId },
      orderBy: { id: 'desc' },
    });
    expect(step?.data).toMatchObject({ outcome: 'passed', for: 'settings' });
  });

  it('needs the tick for a big tax or fee change (CONFIRM_REQUIRED)', async () => {
    as(admin);
    const v = await version();
    const tax = { section: 'tax' as const, values: { taxRateBps: 1500 } };
    const refused = await actions.saveStoreSectionAction({
      change: tax,
      baseVersion: v,
      key: uuid(),
      ticks: [],
    });
    expect(refused?.serverError).toMatchObject({
      code: 'CONFIRM_REQUIRED',
      details: { ticks: ['tax'] },
    });
    const fee = await actions.saveStoreSectionAction({
      change: delivery({ baseDeliveryFeeCents: 0, perKmFeeCents: 0 }),
      baseVersion: v,
      key: uuid(),
      ticks: [],
    });
    expect(fee?.serverError).toMatchObject({
      code: 'CONFIRM_REQUIRED',
      details: { ticks: ['fee'] },
    });
    const preview = await actions.previewStoreChangeAction({ change: tax, baseVersion: v });
    expect(preview?.data?.ticks.map((tick) => tick.key)).toEqual(['tax']);
    expect(preview?.data?.changes).toEqual([{ label: 'Tax', from: '7.00%', to: '15.00%' }]);
  });

  it('refuses a move over 25 km, and over 1 km while open', async () => {
    as(admin);
    const v = await version();
    const far = await actions.saveStoreSectionAction({
      change: kitchenAt(siteSettings.lat + 1, siteSettings.lng),
      baseVersion: v,
      key: uuid(),
      ticks: ['move'],
    });
    expect(far?.serverError?.code).toBe('MOVE_TOO_FAR');
    const open = await actions.saveStoreSectionAction({
      change: kitchenAt(siteSettings.lat + 0.02, siteSettings.lng),
      baseVersion: v,
      key: uuid(),
      ticks: ['move'],
    });
    expect(open?.serverError?.code).toBe('MOVE_WHILE_OPEN');
  });

  it('moves the point a little and keeps `location` with it', async () => {
    as(admin);
    const v = await version();
    const to = { lat: siteSettings.lat + 0.002, lng: siteSettings.lng + 0.001 };
    const saved = await actions.saveStoreSectionAction({
      change: kitchenAt(to.lat, to.lng),
      baseVersion: v,
      key: uuid(),
      ticks: [],
    });
    expect(saved?.serverError).toBeUndefined();
    const rows = await migrator.$queryRaw<{ off: number; moved: number }[]>`
      SELECT ST_Distance(location, ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography) AS off,
             ST_Distance(location, ST_SetSRID(ST_MakePoint(${siteSettings.lng}, ${siteSettings.lat}), 4326)::geography) AS moved
      FROM site_settings WHERE id = 1`;
    expect(rows[0]?.off).toBeLessThan(0.01);
    const ts = moveMeters({ lat: siteSettings.lat, lng: siteSettings.lng }, to);
    expect(Math.abs((rows[0]?.moved ?? 0) - ts)).toBeLessThan(2);
  });

  it('refuses unknown keys such as the time zone', async () => {
    as(admin);
    const result = await actions.saveStoreSectionAction({
      // @ts-expect-error the time zone is never a field
      change: { section: 'tax', values: { taxRateBps: 700, timezone: 'Europe/Paris' } },
      baseVersion: await version(),
      key: uuid(),
      ticks: [],
    });
    expect(result?.validationErrors).toBeDefined();
  });
});

describe('who reads and writes through the actions', () => {
  it('the demo admin reads every value read-only, and every write says read-only', async () => {
    as(demoAdmin);
    const page = await actions.storeSettingsAction();
    expect(page?.data).toMatchObject({ readOnly: true, canPause: false });
    const v = await version();
    const save = await actions.saveStoreSectionAction({
      change: { section: 'tax', values: { taxRateBps: 700 } },
      baseVersion: v,
      key: uuid(),
      ticks: [],
    });
    expect(save?.serverError?.code).toBe('DEMO_READ_ONLY');
    expect((await actions.pauseOrdersAction({ minutes: 15, key: uuid() }))?.serverError?.code).toBe(
      'DEMO_READ_ONLY',
    );
  });

  it.each([
    ['support', () => support],
    ['the kitchen', () => kitchen],
  ])('%s gets 403 on every store settings action', async (_l, who) => {
    as(who());
    expect((await actions.storeSettingsAction())?.serverError?.code).toBe('FORBIDDEN');
    expect((await actions.pauseOrdersAction({ minutes: 15, key: uuid() }))?.serverError?.code).toBe(
      'FORBIDDEN',
    );
    expect((await actions.resumeOrdersAction({ key: uuid() }))?.serverError?.code).toBe(
      'FORBIDDEN',
    );
  });

  it('staff without two-factor are stopped first', async () => {
    const noCode = await staffMember(migrator, 'admin', { twoFactor: false });
    as(noCode);
    expect((await actions.storeSettingsAction())?.serverError?.code).toBe('TWO_FACTOR_REQUIRED');
  });
});

describe('pausing new orders (§11) and checkout (S1)', () => {
  it('pauses for 15 minutes, refuses a second pause, refuses an order, then resumes', async () => {
    await clearPause();
    await resetStore();
    as(admin);
    const paused = await actions.pauseOrdersAction({ minutes: 15, key: uuid() });
    expect(paused?.serverError).toBeUndefined();
    expect(paused?.data?.words).toMatch(/^New orders are paused until \d/);
    const twice = await actions.pauseOrdersAction({ minutes: 30, key: uuid() });
    expect(twice?.serverError?.code).toBe('INVALID_STATE');
    const page = await actions.storeSettingsAction();
    expect(page?.data?.ordersNow.state).toBe('paused');

    const maya = await customer(migrator, { tag: 'paused' });
    const refused = await placeOrderAction(press(maya, dish));
    expect(refused?.serverError).toMatchObject({ code: 'STORE_PAUSED' });
    expect(refused?.serverError?.message).toMatch(/Nothing was charged, and your cart is saved\./);
    expect(await migrator.order.count({ where: { userId: maya.userId } })).toBe(0);

    as(admin);
    const resumed = await actions.resumeOrdersAction({ key: uuid() });
    expect(resumed?.data?.words).toBe('Taking new orders again.');
    expect((await actions.resumeOrdersAction({ key: uuid() }))?.serverError?.code).toBe(
      'INVALID_STATE',
    );
    const entries = await migrator.auditLog.findMany({
      where: { actorId: admin.userId, action: { in: ['orders.paused', 'orders.resumed'] } },
      orderBy: { id: 'asc' },
    });
    expect(entries.map((entry) => entry.action)).toEqual(['orders.paused', 'orders.resumed']);

    switchBrowser(maya.browser);
    const placed = await placeOrderAction(press(maya, dish));
    expect(placed?.serverError).toBeUndefined();
  });

  it('a pause whose end has passed no longer refuses (it ends by itself)', async () => {
    await migrator.siteSettings.update({
      where: { id: 1 },
      data: {
        ordersPausedUntil: new Date(Date.now() - 60_000),
        ordersPausedAt: new Date(Date.now() - 16 * 60_000),
      },
    });
    expect(await service.currentOrdersPause()).toBeNull();
    await clearPause();
  });

  it('refuses a pause while the kitchen is closed', async () => {
    await closeAllWeek(migrator);
    try {
      as(admin);
      const closed = await actions.pauseOrdersAction({ untilClosing: true, key: uuid() });
      expect(closed?.serverError?.code).toBe('STORE_CLOSED');
    } finally {
      await openAllDay(migrator);
    }
  });

  it('a tax change between the quote and the press answers PRICE_CHANGED', async () => {
    await clearPause();
    const dana = await customer(migrator, { tag: 'tax' });
    await migrator.siteSettings.update({ where: { id: 1 }, data: { taxRateBps: 625 } });
    try {
      const refused = await placeOrderAction(press(dana, dish));
      expect(refused?.serverError?.code).toBe('PRICE_CHANGED');
    } finally {
      await migrator.siteSettings.update({ where: { id: 1 }, data: { taxRateBps: 700 } });
    }
  });
});
