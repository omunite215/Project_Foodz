import 'server-only';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';

/*
 * F18 §21.6: the store settings' reads and the definer functions that write them. `foodz_app`
 * has no write grant on `site_settings`; every change goes through a function here.
 */

const STORE_COLUMNS = {
  storeName: true,
  addressText: true,
  lat: true,
  lng: true,
  timezone: true,
  deliveryRadiusKm: true,
  baseDeliveryFeeCents: true,
  perKmFeeCents: true,
  taxRateBps: true,
  openingHours: true,
  storeVersion: true,
  ordersPausedUntil: true,
  ordersPausedUntilClosing: true,
  ordersPausedAt: true,
} as const;

export function findStoreRow(ctx: DbContext) {
  return db(ctx).siteSettings.findUnique({ where: { id: 1 }, select: STORE_COLUMNS });
}
export type StoreRow = NonNullable<Awaited<ReturnType<typeof findStoreRow>>>;

/** Only the pause, read fresh (checkout's check, outside the catalog's cache). */
export function findOrdersPause(ctx: DbContext) {
  return db(ctx).siteSettings.findUnique({
    where: { id: 1 },
    select: { ordersPausedUntil: true, ordersPausedUntilClosing: true, timezone: true },
  });
}

export async function saveSection(
  ctx: DbContext,
  input: {
    section: string;
    values: Record<string, unknown>;
    baseVersion: number;
    key: string;
    codeChecked: boolean;
  },
) {
  const rows = await db(ctx).$queryRaw<{ version: number; serverNow: Date; replayed: boolean }[]>`
    SELECT version, server_now AS "serverNow", replayed
    FROM app_store_settings_save(${input.section}, ${JSON.stringify(input.values)}::jsonb,
      ${input.baseVersion}::int, ${input.key}::uuid, ${input.codeChecked})`;
  const row = rows[0];
  if (!row) throw new Error('the store save answered nothing');
  return row;
}

export async function pauseOrders(ctx: DbContext, until: Date, untilClosing: boolean) {
  const rows = await db(ctx).$queryRaw<{ until: Date; serverNow: Date }[]>`
    SELECT until, server_now AS "serverNow" FROM app_store_pause(${until}, ${untilClosing})`;
  const row = rows[0];
  if (!row) throw new Error('the pause answered nothing');
  return row;
}

export async function resumeOrders(ctx: DbContext) {
  const rows = await db(ctx).$queryRaw<{ pausedUntil: Date | null; serverNow: Date }[]>`
    SELECT paused_until AS "pausedUntil", server_now AS "serverNow" FROM app_store_resume()`;
  const row = rows[0];
  if (!row) throw new Error('the resume answered nothing');
  return row;
}

export async function ordersInProgress(ctx: DbContext): Promise<number> {
  const rows = await db(ctx).$queryRaw<{ count: number }[]>`
    SELECT app_store_orders_in_progress() AS count`;
  return rows[0]?.count ?? 0;
}

/**
 * The code a definer function raised (`store: <CODE>` with the same HINT), or `FORBIDDEN` for a
 * 42501 from the guard or a missing grant; null for anything else.
 */
export function storeFailure(error: unknown, depth = 0): string | null {
  if (!error || typeof error !== 'object' || depth > 5) return null;
  const field = (key: string): unknown => Reflect.get(error, key);
  const message = field('message');
  if (typeof message === 'string') {
    const match = /store: ([A-Z_]+)/.exec(message);
    if (match?.[1]) return match[1];
    if (/permission denied/i.test(message)) return 'FORBIDDEN';
  }
  if (field('code') === '42501' || field('originalCode') === '42501') return 'FORBIDDEN';
  for (const key of ['cause', 'meta', 'driverAdapterError']) {
    const found = storeFailure(field(key), depth + 1);
    if (found) return found;
  }
  return null;
}
