import 'server-only';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import { liveCampaignWhere } from '@/server/modules/campaigns/live-filter';
import { onMenuWhere } from '@/server/modules/menu/on-menu';

/*
 * Reads for a price breakdown, made as the caller:
 *   - the menu, campaigns and store settings are public catalog data (no row-level security);
 *   - coupons have row-level security: a personal or store-credit code is visible only to its
 *     owner (and staff), so for anyone else it is simply not there;
 *   - redemptions and orders are the caller's own rows only.
 */

export function findPricingSettings(ctx: DbContext) {
  return db(ctx).siteSettings.findUnique({
    where: { id: 1 },
    select: {
      taxRateBps: true,
      baseDeliveryFeeCents: true,
      perKmFeeCents: true,
      deliveryRadiusKm: true,
      contactPhone: true,
    },
  });
}

/**
 * The cart's dishes that are on the menu (F12.5 §9.1): a hidden dish or a draft is not found, so
 * its line is `removed`, exactly like a deleted dish's.
 */
export function findDishes(ctx: DbContext, ids: string[]) {
  return db(ctx).menuItem.findMany({
    where: { id: { in: ids }, ...onMenuWhere },
    select: {
      id: true,
      slug: true,
      title: true,
      cuisine: true,
      priceCents: true,
      images: true,
      flavors: true,
      isAvailable: true,
      soldOutAt: true,
      prepMinutes: true,
    },
  });
}

const couponFields = {
  id: true,
  code: true,
  description: true,
  type: true,
  value: true,
  minSubtotalCents: true,
  maxDiscountCents: true,
  usageLimit: true,
  usedCount: true,
  perUserLimit: true,
  cuisines: true,
  ownerUserId: true,
  isStoreCredit: true,
  isActive: true,
  startsAt: true,
  endsAt: true,
  firstOrderOnly: true,
} as const;

export function findCouponByCode(ctx: DbContext, code: string) {
  return db(ctx).coupon.findUnique({
    where: { code },
    // F10: a store credit's receipt names the order it came from (the owner's own order).
    select: { ...couponFields, sourceOrder: { select: { number: true } } },
  });
}

/**
 * Running campaigns that promote a code, with that code (S4.10), decided at the database's clock
 * read in the same transaction, like the menu's campaigns (F12): starts, pauses and ends are
 * stamped by that clock, and this server's can drift from it.
 */
export async function findOfferCampaigns(ctx: DbContext) {
  const [clock] = await db(ctx).$queryRaw<{ now: Date }[]>`SELECT app_now() AS "now"`;
  return db(ctx).campaign.findMany({
    where: { ...liveCampaignWhere(clock?.now ?? new Date()), couponId: { not: null } },
    orderBy: [{ endsAt: 'asc' }, { id: 'asc' }],
    take: 20,
    select: { title: true, endsAt: true, coupon: { select: couponFields } },
  });
}

/**
 * F12 (§13.4): whether the customer has a counted order: placed (cash) or paid (card), and not
 * cancelled or failed. Read as the customer, from their own rows.
 */
export async function hasCountedOrder(ctx: DbContext, userId: string): Promise<boolean> {
  const row = await db(ctx).order.findFirst({
    where: { userId, placedAt: { not: null }, status: { notIn: ['CANCELLED', 'FAILED'] } },
    select: { id: true },
  });
  return row !== null;
}

/**
 * F12 (U15): the customer's latest card order with this code that failed (a decline, or a
 * payment that never started) since `since`: when it failed and when it was created. Null once
 * the grace is spent: any later order of hers with this code that didn't fail used it.
 */
export async function findRecentDeclinedAttempt(
  ctx: DbContext,
  userId: string,
  couponId: string,
  since: Date,
): Promise<{ at: Date; startedAt: Date } | null> {
  const row = await db(ctx).order.findFirst({
    where: {
      userId,
      couponId,
      paymentMethod: 'CARD',
      status: 'FAILED',
      events: { some: { type: 'payment-failed', createdAt: { gte: since } } },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      createdAt: true,
      events: {
        where: { type: 'payment-failed' },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { createdAt: true },
      },
    },
  });
  const failed = row?.events[0];
  if (!row || !failed) return null;
  const later = await db(ctx).order.findFirst({
    where: { userId, couponId, createdAt: { gt: row.createdAt }, status: { not: 'FAILED' } },
    select: { id: true },
  });
  return later ? null : { at: failed.createdAt, startedAt: row.createdAt };
}

/** The caller's uses of these codes: completed ones and those held by an unpaid order. */
export function findRedemptions(ctx: DbContext, userId: string, couponIds: string[]) {
  return db(ctx).couponRedemption.findMany({
    where: { userId, couponId: { in: couponIds }, status: { in: ['REDEEMED', 'RESERVED'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      couponId: true,
      status: true,
      order: { select: { number: true, status: true } },
    },
  });
}
