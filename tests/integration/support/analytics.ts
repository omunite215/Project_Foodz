import { v7 as uuid } from 'uuid';
import type { UserActor } from '@/server/auth/session';
import type { PrismaClient } from '@/server/db/generated/client';

/*
 * Orders for the F16 suites, written as the table owner with every money column set, so each
 * test knows its sums to the cent. Times are real instants; the store day comes from the
 * database's own `app_store_date`.
 */

export const MINUTE = 60_000;
export const DAY = 86_400_000;

export async function customer(
  migrator: PrismaClient,
  name: string,
  flags: { demo?: boolean; sample?: boolean } = {},
) {
  const userId = uuid();
  await migrator.user.create({
    data: {
      id: userId,
      name,
      email: `an-${userId}@test.dev`,
      phone: '+16175550142',
      isDemo: flags.demo ?? false,
      isSample: flags.sample ?? false,
    },
  });
  return userId;
}

export const staffActor = (role: UserActor['role'], isDemo = false): UserActor => ({
  kind: 'user',
  userId: uuid(),
  role,
  isDemo,
});

export async function dishes(migrator: PrismaClient, count: number) {
  const ids: string[] = [];
  const cuisines = ['KOREAN', 'THAI', 'VIETNAMESE'] as const;
  for (let index = 0; index < count; index += 1) {
    const id = uuid();
    await migrator.menuItem.create({
      data: {
        id,
        slug: `an-dish-${id}`,
        // Dish titles are unique (F12.5), and several suites add their own. The tail of a v7 id is
        // random; its head is the clock, the same for calls in one minute.
        title: `Analytics dish ${String(index + 1).padStart(2, '0')} ${id.slice(-8)}`,
        description: 'A dish for the overview tests.',
        priceCents: 1000 + index * 100,
        cuisine: cuisines[index % 3] ?? 'KOREAN',
      },
    });
    ids.push(id);
  }
  return ids;
}

export interface OrderSpec {
  userId: string;
  at: Date;
  method?: 'CARD' | 'CASH';
  status?: 'PENDING_PAYMENT' | 'PLACED' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';
  paymentStatus?: 'UNPAID' | 'PAID' | 'PARTIALLY_REFUNDED' | 'REFUNDED';
  subtotal?: number;
  discount?: number;
  fee?: number;
  feeDiscount?: number;
  tax?: number;
  tip?: number;
  /** Minutes from placed to delivered; none: not delivered. */
  doorMinutes?: number;
  arrivalTo?: number | null;
  couponId?: string | null;
  storeCredit?: boolean;
  refunded?: number;
  credited?: number;
  dispute?: 'NONE' | 'OPEN' | 'WON' | 'LOST';
  cancelReason?: string;
  cancelCode?: string;
  placed?: boolean;
  items?: { menuItemId: string; quantity: number; price: number }[];
  redemption?: { couponId: string; discount: number; status?: 'REDEEMED' | 'RESERVED' };
}

let counter = 0;

/** One order; total = food − discount + fee − free delivery + tax + tip. */
export async function order(migrator: PrismaClient, spec: OrderSpec) {
  counter += 1;
  const method = spec.method ?? 'CARD';
  const status = spec.status ?? 'DELIVERED';
  const placed = spec.placed ?? status !== 'PENDING_PAYMENT';
  const subtotal = spec.subtotal ?? 4000;
  const discount = spec.discount ?? 0;
  const fee = spec.fee ?? 300;
  const feeDiscount = spec.feeDiscount ?? 0;
  const tax = spec.tax ?? 280;
  const tip = spec.tip ?? 500;
  const total = subtotal - discount + fee - feeDiscount + tax + tip;
  const delivered =
    spec.doorMinutes === undefined ? null : new Date(spec.at.getTime() + spec.doorMinutes * MINUTE);
  const id = uuid();
  await migrator.order.create({
    data: {
      id,
      number: `AN-${Date.now()}-${counter}`,
      userId: spec.userId,
      status,
      paymentMethod: method,
      paymentStatus: spec.paymentStatus ?? (method === 'CARD' && placed ? 'PAID' : 'UNPAID'),
      contactName: 'Priya Shah',
      contactPhone: '+16175550101',
      addressText: '1 Faneuil Hall Square, Boston, MA 02109',
      addressLat: 42.3601,
      addressLng: -71.0549,
      distanceKm: 1.3,
      subtotalCents: subtotal,
      discountCents: discount,
      deliveryFeeCents: fee,
      deliveryDiscountCents: feeDiscount,
      taxCents: tax,
      tipCents: tip,
      totalCents: total,
      refundedCents: spec.refunded ?? 0,
      creditedCents: spec.credited ?? 0,
      couponId: spec.couponId ?? spec.redemption?.couponId ?? null,
      disputeStatus: spec.dispute ?? 'NONE',
      arrivalFromMinutes: spec.arrivalTo === null ? null : 25,
      arrivalToMinutes: spec.arrivalTo === undefined ? 45 : spec.arrivalTo,
      placedAt: placed ? spec.at : null,
      pickedUpAt: delivered ? new Date(delivered.getTime() - 12 * MINUTE) : null,
      deliveredAt: delivered,
      cancelledAt: status === 'CANCELLED' ? new Date(spec.at.getTime() + 5 * MINUTE) : null,
      cancelReason: spec.cancelReason ?? (status === 'CANCELLED' ? 'customer' : null),
      cancelCode: spec.cancelCode ?? null,
      createdAt: spec.at,
      items: spec.items
        ? {
            create: spec.items.map((item) => ({
              menuItemId: item.menuItemId,
              title: 'Dish',
              unitPriceCents: item.price,
              quantity: item.quantity,
            })),
          }
        : undefined,
    },
  });
  if (spec.redemption) {
    await migrator.couponRedemption.create({
      data: {
        couponId: spec.redemption.couponId,
        userId: spec.userId,
        orderId: id,
        status: spec.redemption.status ?? 'REDEEMED',
        discountCents: spec.redemption.discount,
      },
    });
  }
  return { id, total };
}

export async function coupon(
  migrator: PrismaClient,
  code: string,
  options: { storeCredit?: boolean; firstOrderOnly?: boolean; ownerUserId?: string } = {},
) {
  const row = await migrator.coupon.create({
    data: {
      code,
      type: 'FIXED',
      value: 500,
      isStoreCredit: options.storeCredit ?? false,
      firstOrderOnly: options.firstOrderOnly ?? false,
      ownerUserId: options.ownerUserId ?? null,
    },
    select: { id: true },
  });
  return row.id;
}

export async function refundPayment(
  migrator: PrismaClient,
  orderId: string,
  amount: number,
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'SAMPLE',
) {
  await migrator.refundPayment.create({
    data: {
      orderId,
      kind: 'auto-retry',
      amountCents: amount,
      idempotencyKey: `an-${uuid()}`,
      status,
      createdAt: new Date(),
      settledAt: status === 'SUCCEEDED' || status === 'SAMPLE' ? new Date() : null,
    },
  });
}

/** The store date of an instant, as the database reads it. */
export async function storeDay(migrator: PrismaClient, at: Date): Promise<string> {
  const rows = await migrator.$queryRaw<{ day: string }[]>`
    SELECT app_store_date(${at}::timestamp(3))::text AS day`;
  return rows[0]?.day ?? '';
}

/** Noon in Boston, `days` store days before today (the clocks never shift it off its day). */
export async function noonDaysAgo(migrator: PrismaClient, days: number): Promise<Date> {
  const rows = await migrator.$queryRaw<{ at: Date }[]>`
    SELECT app_store_day_start(app_store_date(app_now()) - ${days}::int) + interval '12 hours' AS at`;
  const at = rows[0]?.at;
  if (!at) throw new Error('store clock unavailable');
  return at;
}
