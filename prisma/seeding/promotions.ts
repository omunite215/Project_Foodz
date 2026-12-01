import { v5 as uuidv5 } from 'uuid';
import type { Tx } from './earnings';
import type { Prisma } from '../../server/db/generated/client';

/*
 * F12's fixtures (contract §23, story "Promotions fixtures"), placed relative to `at` (T): five
 * campaigns in every state with their versions and events as if made in the builder by Taylor
 * Brooks, the free-delivery bar's subtitle, THAI20 and FIRSTBITE, KBBQ5's five uses, LASTONE
 * reset and FIRST100 counted to its limit without orders. Local and CI only; runs as the
 * migrator, which owns these tables, with `foodz.seed_clear` on so its own published campaigns
 * can be cleared on a rerun.
 */

const NAMESPACE = '6f3c1e2a-8b4d-4f7e-a915-2c6d8e0b3a71';
export const promoSeedId = (name: string) => uuidv5(name, NAMESPACE);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const PROMO_FIXTURE_ORDERS = ['S4201', 'S4202', 'S4203', 'S4204', 'S4205'] as const;

export interface PromotionPeople {
  admin: { id: string; name: string };
  taylor: { id: string; name: string };
  mila: { id: string; name: string };
  ezra: { id: string; name: string };
  hana: { id: string; name: string };
  jordan: { id: string; name: string };
  sam: { id: string; name: string };
}

interface CampaignFixture {
  key: string;
  title: string;
  subtitle: string | null;
  placement: 'ANNOUNCEMENT_BAR' | 'HOME_CAROUSEL' | 'MENU_TOP';
  code: string | null;
  dishes: string[];
  startsAt: Date | null;
  endsAt: Date | null;
  state: 'draft' | 'scheduled' | 'live' | 'paused' | 'ended';
  priority: number;
}

function campaignsAt(at: Date): CampaignFixture[] {
  const spring = {
    starts: new Date('2027-03-14T02:00:00.000Z'),
    ends: new Date('2027-03-15T01:00:00.000Z'),
  };
  return [
    {
      key: 'thai-flash',
      title: 'Thai Friday flash',
      subtitle: '20% off Thai dishes until 9 pm with code THAI20',
      placement: 'ANNOUNCEMENT_BAR',
      code: 'THAI20',
      dishes: [],
      startsAt: new Date(at.getTime() + 30 * MINUTE),
      endsAt: new Date(at.getTime() + 3.5 * HOUR),
      state: 'scheduled',
      // First in the bar, over the free-delivery bar (1024).
      priority: 2048,
    },
    {
      key: 'lunar-new-year',
      title: 'Lunar New Year feast',
      subtitle: null,
      placement: 'HOME_CAROUSEL',
      code: null,
      dishes: ['Gimbap', 'Kimchi'],
      startsAt: null,
      endsAt: null,
      state: 'draft',
      priority: -1024,
    },
    {
      key: 'first-100',
      title: 'First 100 orders',
      subtitle: 'The first 100 orders get $5 off with code FIRST100',
      placement: 'HOME_CAROUSEL',
      code: 'FIRST100',
      dishes: [],
      startsAt: new Date(at.getTime() - 2 * DAY),
      endsAt: new Date(at.getTime() + 5 * DAY),
      state: 'live',
      priority: 0,
    },
    {
      key: 'noodle-night',
      title: 'Noodle night',
      subtitle: 'Bowls of noodles for cold evenings',
      placement: 'HOME_CAROUSEL',
      code: null,
      dishes: ['Simple Noodles', 'Beef Noodle Soup'],
      startsAt: new Date(at.getTime() - DAY),
      endsAt: new Date(at.getTime() + 6 * DAY),
      state: 'paused',
      priority: -2048,
    },
    {
      key: 'soup-special',
      title: 'Soup special',
      subtitle: 'Warm bowls for the first cold week',
      placement: 'MENU_TOP',
      code: null,
      dishes: ['Kimchi Jjigae', 'Beef Noodle Soup'],
      startsAt: new Date(at.getTime() - 7 * DAY),
      endsAt: new Date(at.getTime() - 4 * DAY),
      state: 'ended',
      priority: 0,
    },
    ...(spring.starts > at
      ? [
          {
            key: 'spring-tasting',
            title: 'Spring tasting',
            subtitle: 'A tasting menu for the first spring weekend',
            placement: 'HOME_CAROUSEL' as const,
            code: null,
            dishes: ['Bibimbap'],
            startsAt: spring.starts,
            endsAt: spring.ends,
            state: 'scheduled' as const,
            priority: -3072,
          },
        ]
      : []),
  ];
}

/** Removes this seed's own rows so a rerun starts clean. */
async function clearPromotionFixtures(tx: Tx) {
  await tx.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`;
  const campaignIds = campaignsAt(new Date(0))
    .concat(campaignsAt(new Date('2026-01-01T00:00:00Z')))
    .map((c) => promoSeedId(`campaign:${c.key}`));
  await tx.$executeRaw`DELETE FROM campaigns WHERE id = ANY (${[...new Set(campaignIds)]}::uuid[])`;
  const orderIds = PROMO_FIXTURE_ORDERS.map((n) => promoSeedId(`order:${n}`));
  await tx.$executeRaw`DELETE FROM coupon_redemptions WHERE order_id = ANY (${orderIds}::uuid[])`;
  await tx.$executeRaw`DELETE FROM order_items WHERE order_id = ANY (${orderIds}::uuid[])`;
  await tx.$executeRaw`DELETE FROM order_events WHERE order_id = ANY (${orderIds}::uuid[])`;
  await tx.$executeRaw`DELETE FROM orders WHERE id = ANY (${orderIds}::uuid[])`;
  // The fixture codes keep their rows (orders may hold them); their history starts again.
  await tx.$executeRaw`DELETE FROM coupon_events c USING coupons k
    WHERE c.coupon_id = k.id AND k.code IN ('THAI20', 'FIRSTBITE', 'LASTONE')`;
}

async function couponId(tx: Tx, code: string) {
  return (await tx.coupon.findUnique({ where: { code }, select: { id: true } }))?.id ?? null;
}

async function dishIdsByTitle(tx: Tx, titles: readonly string[]) {
  if (titles.length === 0) return [];
  const rows = await tx.menuItem.findMany({
    where: { title: { in: [...titles] } },
    orderBy: { title: 'asc' },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/** The coupons this seed owns or puts back. */
async function seedCoupons(tx: Tx, people: PromotionPeople, at: Date) {
  const made = [
    {
      id: promoSeedId('coupon:THAI20'),
      code: 'THAI20',
      description: '20% off Thai dishes, up to $8',
      type: 'PERCENT' as const,
      value: 20,
      maxDiscountCents: 800,
      cuisines: ['THAI' as const],
      perUserLimit: 1,
      usageLimit: 200,
      startsAt: new Date(at.getTime() + 30 * MINUTE),
      endsAt: new Date(at.getTime() + 3.5 * HOUR),
      firstOrderOnly: false,
      minSubtotalCents: 0,
    },
    {
      id: promoSeedId('coupon:FIRSTBITE'),
      code: 'FIRSTBITE',
      description: '$8 off your first order over $25',
      type: 'FIXED' as const,
      value: 800,
      maxDiscountCents: null,
      cuisines: [],
      perUserLimit: 1,
      usageLimit: 500,
      startsAt: new Date(at.getTime() - DAY),
      endsAt: null,
      firstOrderOnly: true,
      minSubtotalCents: 2500,
    },
  ];
  for (const { id: fixtureId, ...coupon } of made) {
    const existing = await couponId(tx, coupon.code);
    const terms = {
      ...coupon,
      isActive: true,
      usedCount: 0,
      version: 1,
      disabledAt: null,
      disabledBy: null,
      createdBy: people.admin.id,
      updatedBy: people.admin.id,
    };
    if (existing) await tx.coupon.update({ where: { id: existing }, data: terms });
    else await tx.coupon.create({ data: { id: fixtureId, ...terms, createdAt: at } });
    const id = existing ?? fixtureId;
    await tx.$executeRaw`
      INSERT INTO coupon_events (coupon_id, kind, changes, step_up, actor_kind, actor_id, actor_name, actor_role, version, at)
      SELECT c.id, 'created', app_jsonb_changes('{}'::jsonb, app_coupon_terms(c)), 'entered', 'staff',
        ${people.admin.id}::uuid, ${people.admin.name}, 'admin', 1, ${at}::timestamp(3)
      FROM coupons c WHERE c.id = ${id}::uuid`;
  }
  // LASTONE is on with its one use back (a switch-off a run left behind goes too); FIRST100
  // counted to its limit with no orders (A115.4).
  await tx.coupon.updateMany({
    where: { code: 'LASTONE' },
    data: { usedCount: 0, isActive: true, disabledAt: null, disabledBy: null },
  });
  const first100 = await couponId(tx, 'FIRST100');
  if (first100) {
    await tx.coupon.update({ where: { id: first100 }, data: { usedCount: 100, usageLimit: 100 } });
  } else {
    await tx.coupon.create({
      data: {
        id: promoSeedId('coupon:FIRST100'),
        code: 'FIRST100',
        description: '$5 off for the first 100 orders',
        type: 'FIXED',
        value: 500,
        usageLimit: 100,
        usedCount: 100,
        startsAt: new Date(at.getTime() - 3 * DAY),
        createdAt: at,
      },
    });
  }
}

async function seedCampaign(tx: Tx, fixture: CampaignFixture, people: PromotionPeople, at: Date) {
  const id = promoSeedId(`campaign:${fixture.key}`);
  const coupon = fixture.code ? await couponId(tx, fixture.code) : null;
  const dishes = await dishIdsByTitle(tx, fixture.dishes);
  const published = fixture.state !== 'draft';
  const createdAt = new Date(Math.min((fixture.startsAt ?? at).getTime(), at.getTime()) - DAY);
  await tx.campaign.create({
    data: {
      id,
      title: fixture.title,
      subtitle: fixture.subtitle,
      placement: fixture.placement,
      couponId: coupon,
      priority: fixture.priority,
      startsAt: fixture.startsAt,
      endsAt: fixture.endsAt,
      createdAt,
      publishedAt: published ? createdAt : null,
      firstLiveAt:
        fixture.state === 'live' || fixture.state === 'ended' || fixture.state === 'paused'
          ? fixture.startsAt
          : null,
      endRecordedAt: fixture.state === 'ended' ? fixture.endsAt : null,
      pausedAt: fixture.state === 'paused' ? new Date(at.getTime() - 2 * HOUR) : null,
      pausedBy: fixture.state === 'paused' ? people.taylor.id : null,
      version: 1,
      scheduleVersion: published ? (fixture.state === 'paused' ? 2 : 1) : 0,
      createdBy: people.taylor.id,
      updatedBy: people.taylor.id,
      menuItems: { connect: dishes.map((dishId) => ({ id: dishId })) },
    },
  });
  await tx.campaignVersion.create({
    data: {
      campaignId: id,
      version: 1,
      kind: 'created',
      placement: fixture.placement,
      title: fixture.title,
      subtitle: fixture.subtitle,
      couponId: coupon,
      dishIds: dishes.toSorted(),
      startsAt: fixture.startsAt,
      endsAt: fixture.endsAt,
      priority: fixture.priority,
      actorKind: 'staff',
      actorId: people.taylor.id,
      actorName: people.taylor.name,
      actorRole: 'content_editor',
      at: createdAt,
    },
  });
  const event = (
    kind: string,
    sv: number,
    eventAt: Date,
    data: Prisma.InputJsonObject = {},
    system = false,
  ) =>
    tx.campaignEvent.create({
      data: {
        campaignId: id,
        kind,
        scheduleVersion: sv,
        actorKind: system ? 'system' : 'staff',
        actorId: system ? null : people.taylor.id,
        actorName: system ? 'Foodz (automatic)' : people.taylor.name,
        actorRole: system ? 'system' : 'content_editor',
        data,
        at: eventAt,
      },
    });
  if (!published || !fixture.startsAt || !fixture.endsAt) return;
  await event('scheduled', 1, createdAt, {
    startsAt: fixture.startsAt.toISOString(),
    endsAt: fixture.endsAt.toISOString(),
  });
  if (fixture.startsAt <= at) {
    await event('started', 1, fixture.startsAt, { startsAt: fixture.startsAt.toISOString() }, true);
  }
  if (fixture.state === 'paused') await event('paused', 2, new Date(at.getTime() - 2 * HOUR));
  if (fixture.state === 'ended') {
    await event('ended', 1, fixture.endsAt, { endsAt: fixture.endsAt.toISOString() }, true);
  }
}

/** Korean BBQ weekend gains v2 and v3 by Taylor (subtitle, then dishes), for History and Restore. */
async function seedBbqHistory(tx: Tx, people: PromotionPeople, at: Date) {
  const bbq = await tx.campaign.findFirst({
    where: { title: 'Korean BBQ weekend' },
    select: {
      id: true,
      version: true,
      placement: true,
      couponId: true,
      ctaLabel: true,
      ctaHref: true,
      startsAt: true,
      endsAt: true,
      priority: true,
      menuItems: { select: { id: true } },
    },
  });
  if (!bbq || bbq.version !== 1) return 0;
  const dishes = bbq.menuItems.map((d) => d.id).toSorted();
  const v2Subtitle = '$5 off Korean dishes over $25 with code KBBQ5. This weekend only.';
  const v3Dishes = dishes.slice(0, Math.max(1, dishes.length - 1));
  const base = {
    campaignId: bbq.id,
    placement: bbq.placement,
    title: 'Korean BBQ weekend',
    couponId: bbq.couponId,
    ctaLabel: bbq.ctaLabel,
    ctaHref: bbq.ctaHref,
    startsAt: bbq.startsAt,
    endsAt: bbq.endsAt,
    priority: bbq.priority,
    kind: 'saved',
    actorKind: 'staff',
    actorId: people.taylor.id,
    actorName: people.taylor.name,
    actorRole: 'content_editor',
  };
  await tx.campaignVersion.create({
    data: {
      ...base,
      version: 2,
      subtitle: v2Subtitle,
      dishIds: dishes,
      changedFields: ['subtitle'],
      at: new Date(at.getTime() - 2 * DAY),
    },
  });
  await tx.campaignVersion.create({
    data: {
      ...base,
      version: 3,
      subtitle: v2Subtitle,
      dishIds: v3Dishes,
      changedFields: ['dishes'],
      at: new Date(at.getTime() - DAY),
    },
  });
  await tx.campaign.update({
    where: { id: bbq.id },
    data: {
      subtitle: v2Subtitle,
      version: 3,
      updatedBy: people.taylor.id,
      menuItems: { set: v3Dishes.map((id) => ({ id })) },
    },
  });
  return 2;
}

/** KBBQ5's uses (A115): four delivered cash orders with $5 off, and Ezra's, cancelled and given back. */
async function seedKbbqUses(tx: Tx, people: PromotionPeople, at: Date) {
  const kbbq5 = await couponId(tx, 'KBBQ5');
  const bulgogi = await tx.menuItem.findFirst({
    where: { title: 'Bulgogi' },
    select: { id: true, priceCents: true },
  });
  if (!kbbq5 || !bulgogi) return 0;
  const uses: {
    number: (typeof PROMO_FIXTURE_ORDERS)[number];
    who: { id: string; name: string };
    cancelled: boolean;
    hoursAgo: number;
  }[] = [
    { number: 'S4201', who: people.ezra, cancelled: true, hoursAgo: 30 },
    { number: 'S4202', who: people.mila, cancelled: false, hoursAgo: 26 },
    { number: 'S4203', who: people.hana, cancelled: false, hoursAgo: 20 },
    { number: 'S4204', who: people.jordan, cancelled: false, hoursAgo: 8 },
    // Sam's, before his ban.
    { number: 'S4205', who: people.sam, cancelled: false, hoursAgo: 72 },
  ];
  for (const use of uses) {
    const placedAt = new Date(at.getTime() - use.hoursAgo * HOUR);
    const subtotal = bulgogi.priceCents * 2;
    const discount = 500;
    const tax = Math.floor(((subtotal - discount) * 700 * 2 + 10_000) / 20_000);
    const fee = 264;
    const order = await tx.order.create({
      data: {
        id: promoSeedId(`order:${use.number}`),
        number: use.number,
        userId: use.who.id,
        status: use.cancelled ? 'CANCELLED' : 'DELIVERED',
        paymentMethod: 'CASH',
        paymentStatus: use.cancelled ? 'UNPAID' : 'PAID',
        contactName: use.who.name,
        contactPhone: '+16175550144',
        addressText: '30 Tremont Street, Boston, MA 02108',
        addressCity: 'Boston, MA 02108',
        addressLat: 42.3584,
        addressLng: -71.0598,
        distanceKm: 1.3,
        subtotalCents: subtotal,
        discountCents: discount,
        deliveryFeeCents: fee,
        taxCents: tax,
        taxRateBps: 700,
        totalCents: subtotal - discount + fee + tax,
        couponId: kbbq5,
        promoCode: 'KBBQ5',
        placedAt,
        ...(use.cancelled
          ? { cancelledAt: new Date(placedAt.getTime() + 3 * MINUTE), cancelReason: 'customer' }
          : { deliveredAt: new Date(placedAt.getTime() + 40 * MINUTE) }),
        createdAt: new Date(placedAt.getTime() - MINUTE),
        items: {
          create: [
            {
              menuItemId: bulgogi.id,
              title: 'Bulgogi',
              unitPriceCents: bulgogi.priceCents,
              quantity: 2,
              flavors: [],
            },
          ],
        },
      },
      select: { id: true },
    });
    await tx.couponRedemption.create({
      data: {
        couponId: kbbq5,
        userId: use.who.id,
        orderId: order.id,
        status: use.cancelled ? 'RELEASED' : 'REDEEMED',
        discountCents: discount,
        createdAt: placedAt,
      },
    });
  }
  await tx.coupon.update({ where: { id: kbbq5 }, data: { usedCount: 4 } });
  return uses.length;
}

export const FREE_DELIVERY_SUBTITLE = "Spend $30 and delivery's on us. Use code FREEDELIVERY.";

export async function resetPromotionFixtures(tx: Tx, people: PromotionPeople, at: Date) {
  await clearPromotionFixtures(tx);
  await seedCoupons(tx, people, at);
  const fixtures = campaignsAt(at);
  for (const fixture of fixtures) await seedCampaign(tx, fixture, people, at);
  await tx.$executeRaw`
    UPDATE campaigns SET subtitle = ${FREE_DELIVERY_SUBTITLE}
    WHERE placement = 'ANNOUNCEMENT_BAR' AND title = 'Free delivery on orders over $30'`;
  const versions = await seedBbqHistory(tx, people, at);
  const uses = await seedKbbqUses(tx, people, at);
  return {
    campaigns: fixtures.length,
    scheduled: fixtures
      .filter((f) => f.state === 'scheduled')
      .map((f) => promoSeedId(`campaign:${f.key}`)),
    coupons: 2,
    versions,
    uses,
  };
}
