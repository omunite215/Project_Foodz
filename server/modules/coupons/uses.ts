import 'server-only';
import type { UserActor } from '@/server/auth/session';
import { runAs } from '@/server/db/context';
import { notFound } from '@/server/errors';
import { logger } from '@/server/logger';
import { dateTimeWords } from '@/server/modules/promotions/words';
import { FLAG_WORDS } from '@/server/modules/users/text';
import { requireCouponRead, zoneAt } from './access';
import { isPublic } from './directory';
import * as repo from './repo';
import { figuresOf, useStatusOf } from './rules';
import {
  type CouponFigures,
  type CouponUseRow,
  type CouponUsesPage,
  couponIdInput,
  couponUsesInput,
} from './schema';
import {
  countedWords,
  figuresTiles,
  gaveWords,
  REFUNDS_WORDS,
  USE_STATUS_WORDS,
  usesCaption,
  usesCountWords,
  USES_DEMO_WORDS,
} from './text';

/*
 * A code's uses and figures (contract §10.3, Z11): one row per redemption from the masking view,
 * never an email, phone, address or card. The demo admin, a shared login, reads only sample and
 * demo customers' uses (the view keeps the rest out), so its figures count those alone.
 */

const dayStart = (date: string) => new Date(`${date}T00:00:00Z`);

const SHARED_FLAGS = ['shared-phone', 'shared-card'] as const;

export async function getCouponUses(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CouponUsesPage> {
  requireCouponRead(actor, 'read-uses');
  const parsed = couponUsesInput.parse(input);
  const zone = await zoneAt(now);
  const pageSize = 50;
  return runAs(actor, async (ctx) => {
    const coupon = await repo.findCoupon(ctx, parsed.couponId);
    if (!coupon || !isPublic(coupon)) throw notFound('That coupon');
    const { rows, total } = await repo.findUses(ctx, {
      couponId: coupon.id,
      status: parsed.status ?? 'all',
      from: parsed.from ? dayStart(parsed.from) : null,
      to: parsed.to ? new Date(dayStart(parsed.to).getTime() + 86_400_000) : null,
      first: parsed.first ?? false,
      q: parsed.q,
      offset: (parsed.page - 1) * pageSize,
      limit: pageSize,
    });
    const visible = rows.flatMap((row) => (row.user_id && !row.masked ? [row.user_id] : []));
    let flags: { user_id: string; kind: string }[] = [];
    try {
      flags = await repo.userFlags(ctx, visible);
    } catch (error) {
      // Flags inform; the list stands without them.
      logger.warn({ err: error }, 'use flags unavailable');
    }
    const useRows: CouponUseRow[] = rows.map((row) => {
      const status = useStatusOf({
        redemptionStatus: row.redemption_status,
        orderStatus: row.order_status,
        cancelReason: row.cancel_reason,
      });
      const placedAt = row.placed_at ?? row.order_created_at;
      const own = row.masked
        ? null
        : flags
            .filter((f) => f.user_id === row.user_id)
            .flatMap((f) => {
              const kind = SHARED_FLAGS.find((k) => k === f.kind);
              return kind ? [{ kind, words: FLAG_WORDS[kind] }] : [];
            });
      return {
        redemptionId: row.redemption_id,
        orderId: row.order_id,
        orderNumber: row.order_number,
        placedAt: placedAt.toISOString(),
        placedWords: dateTimeWords(placedAt, zone, now),
        customer: {
          userId: row.masked ? null : row.user_id,
          name: row.customer_name,
          masked: row.masked,
          banned: row.banned,
          flags: own,
        },
        firstOrder: row.first_order,
        gaveCents: row.discount_cents,
        gaveWords: gaveWords({
          foodDiscountCents: row.food_discount_cents,
          deliveryDiscountCents: row.delivery_discount_cents,
          discountCents: row.discount_cents,
        }),
        orderTotalCents: row.total_cents,
        status,
        statusWords: USE_STATUS_WORDS[status](row.order_number),
      };
    });
    const filtered =
      Boolean(parsed.status && parsed.status !== 'all') ||
      Boolean(parsed.from || parsed.to || parsed.first || parsed.q);
    return {
      serverNow: now.toISOString(),
      rows: useRows,
      total,
      page: parsed.page,
      pageCount: Math.max(1, Math.ceil(total / pageSize)),
      pageSize,
      captionWords: usesCaption(coupon.code, total),
      countWords: usesCountWords(total),
      emptyWords: total === 0 ? (filtered ? 'No uses match these filters.' : 'No uses yet.') : null,
      demoWords: actor.isDemo ? USES_DEMO_WORDS : null,
    };
  });
}

export async function getCouponFigures(actor: UserActor, input: unknown): Promise<CouponFigures> {
  requireCouponRead(actor, 'read-uses');
  const parsed = couponIdInput.parse(input);
  return runAs(actor, async (ctx) => {
    const coupon = await repo.findCoupon(ctx, parsed.couponId);
    if (!coupon || !isPublic(coupon)) throw notFound('That coupon');
    const { rows } = await repo.findUses(ctx, {
      couponId: coupon.id,
      status: 'all',
      from: null,
      to: null,
      first: false,
      q: '',
      offset: 0,
      limit: null,
    });
    const figures = figuresOf(
      rows.map((row) => ({
        redemptionStatus: row.redemption_status,
        orderStatus: row.order_status,
        cancelReason: row.cancel_reason,
        // Masked rows still count as distinct customers by their redemption.
        userId: row.user_id ?? `masked-${row.redemption_id}`,
        discountCents: row.discount_cents,
        orderTotalCents: row.total_cents,
        firstOrder: row.first_order,
      })),
      // The demo admin's rows are only some of the uses: count those, so nothing reads as set
      // directly.
      actor.isDemo
        ? rows.filter((row) => row.redemption_status !== 'RELEASED').length
        : coupon.usedCount,
    );
    const keptByLatePayment =
      coupon.usageLimit !== null && !actor.isDemo
        ? Math.max(0, coupon.usedCount - coupon.usageLimit)
        : 0;
    if (figures.countedDirectly > 0 && process.env.FOODZ_DEPLOYMENT === 'production') {
      logger.warn(
        { alert: 'coupon-uses-counted-directly', couponId: coupon.id },
        'uses counted without orders',
      );
    }
    return {
      ...figures,
      keptByLatePayment,
      tiles: figuresTiles(figures),
      countedWords: countedWords(figures.counted, figures.usedCount + figures.onHold),
      refundsWords: REFUNDS_WORDS,
      demoWords: actor.isDemo ? USES_DEMO_WORDS : null,
    };
  });
}
