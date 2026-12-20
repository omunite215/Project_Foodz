import 'server-only';
import { type CreditLine, creditLineOf, type PhotoMadeAs } from '@/lib/photo-credit';
import { parsePictureLink, parseSiteLink } from '@/lib/site-links';
import { runAs } from '@/server/db/context';
import type { CampaignPlacement, CouponType, Cuisine, DishTag } from '@/server/db/enums';
import { logger } from '@/server/logger';
import { publicUrl } from '@/server/storage/s3';
import {
  databaseNow,
  findBestSellerIds,
  findCampaignPictureKeys,
  findHiddenDishes,
  findSnapshotAddresses,
  findSnapshotCampaigns,
  findSnapshotDishes,
  findStoreSettings,
} from './repo';
import { dishSlugSchema } from './schema';

/*
 * One catalog snapshot (F12 §8.1): the menu is small, so a single plain-JSON object serves every
 * storefront render, read in one anonymous transaction. It holds nothing personal: campaign codes
 * are public, personal and store-credit codes can't be attached (and row-level security hides
 * them from a visitor anyway), and quotes are never part of it. Whether a campaign shows is
 * decided outside the cache, from its instants and the database's clock (`catalogNow`).
 */

/** A live photo as customers see it: `alt` is '' when decorative; the credit as parts. */
export interface SnapshotPhoto {
  url: string;
  alt: string;
  credit: CreditLine | null;
}

/** A dish on the menu with its card and page fields (plain values, so the cache can keep it). */
export interface SnapshotDish {
  id: string;
  slug: string;
  title: string;
  cuisine: Cuisine;
  priceCents: number;
  images: string[];
  ratingAvg: number;
  ratingCount: number;
  isSpecial: boolean;
  isAvailable: boolean;
  description: string;
  flavors: string[];
  prepMinutes: number;
  soldCount: number;
  /** F12.5 §8.1. */
  photos: SnapshotPhoto[];
  tags: DishTag[];
  position: number;
  soldOutAt: string | null;
}

/** Where an old address leads, and whether that dish is on the menu or hidden (§8.1). */
export interface SnapshotAddress {
  to: string;
  state: 'on' | 'hidden';
}

export interface SnapshotHiddenDish {
  slug: string;
  title: string;
  cuisine: Cuisine;
}

export interface SnapshotCoupon {
  id: string;
  code: string;
  description: string | null;
  type: CouponType;
  value: number;
  minSubtotalCents: number;
  maxDiscountCents: number | null;
  cuisines: Cuisine[];
  isActive: boolean;
  startsAt: string;
  endsAt: string | null;
  usageLimit: number | null;
  usedCount: number;
  firstOrderOnly: boolean;
}

export interface SnapshotCampaign {
  id: string;
  placement: CampaignPlacement;
  title: string;
  subtitle: string | null;
  picture: { src: string; alt: string } | null;
  cta: { label: string; href: string } | null;
  startsAt: string;
  endsAt: string;
  priority: number;
  dishIds: string[];
  coupon: SnapshotCoupon | null;
}

export interface CatalogSnapshot {
  /** When it was read; never shown as "now". */
  readAt: string;
  /** The database's clock minus this server's at the read (`catalogNow`). */
  clockOffsetMs: number;
  settings: {
    storeName: string;
    addressText: string;
    contactPhone: string;
    contactEmail: string;
    footerLinks: unknown;
    /** F15: Contact and footer's words; optional so older fixtures still compile. */
    contactLine?: string;
    hoursNote?: string | null;
    footerLine?: string;
    timezone: string;
    openingHours: unknown;
    deliveryRadiusKm: number;
    baseDeliveryFeeCents: number;
    perKmFeeCents: number;
    /** F18: new orders paused until then (an ISO string once cached). */
    ordersPausedUntil?: string | Date | null;
    ordersPausedUntilClosing?: boolean;
  };
  dishes: SnapshotDish[];
  bestSellerIds: string[];
  campaigns: SnapshotCampaign[];
  /** Every old address of a dish on the menu or hidden, to its current address. No drafts. */
  addresses: Record<string, SnapshotAddress>;
  /** Hidden dishes: public names and addresses customers once saw, nothing else. */
  hiddenDishes: SnapshotHiddenDish[];
}

/** The hosts an https picture may come from: those the page's CSP allows for images. */
export function pictureHosts(env: Record<string, string | undefined> = process.env): string[] {
  try {
    return env.S3_PUBLIC_URL ? [new URL(env.S3_PUBLIC_URL).host] : [];
  } catch {
    return [];
  }
}

type CampaignRow = Awaited<ReturnType<typeof findSnapshotCampaigns>>[number];
type DishRow = Awaited<ReturnType<typeof findSnapshotDishes>>[number];

const MADE_AS: Record<DishRow['photos'][number]['madeAs'], PhotoMadeAs> = {
  CUTOUT: 'cutout',
  CIRCLE: 'circle',
  SEEDED: 'seeded',
};

function photoOf(photo: DishRow['photos'][number]): SnapshotPhoto {
  const credit =
    photo.creditSource && photo.creditAuthor !== null
      ? {
          source: photo.creditSource,
          author: photo.creditAuthor,
          authorUrl: photo.creditAuthorUrl,
          originalUrl: photo.creditOriginalUrl,
          title: photo.creditTitle,
          license: photo.creditLicense,
        }
      : null;
  return {
    url: photo.url,
    alt: photo.decorative ? '' : (photo.alt ?? ''),
    credit: creditLineOf(credit, MADE_AS[photo.madeAs], (field) =>
      logger.warn({ photoId: photo.id, field }, 'photo credit link failed its check; left out'),
    ),
  };
}

function toSnapshotDish(row: DishRow): SnapshotDish {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    cuisine: row.cuisine,
    priceCents: row.priceCents,
    images: row.images,
    ratingAvg: row.ratingAvg,
    ratingCount: row.ratingCount,
    isSpecial: row.isSpecial,
    isAvailable: row.isAvailable,
    description: row.description,
    flavors: row.flavors,
    prepMinutes: row.prepMinutes,
    soldCount: row.soldCount,
    photos: row.photos.map(photoOf),
    tags: row.tags,
    position: row.position,
    soldOutAt: row.isAvailable ? null : (row.soldOutAt?.toISOString() ?? null),
  };
}

function pictureOf(row: CampaignRow, keys: Map<string, string>): SnapshotCampaign['picture'] {
  const alt = row.imageDecorative ? '' : (row.imageAlt ?? '');
  if (row.imageUploadId) {
    const key = keys.get(row.id);
    if (key) return { src: publicUrl(key), alt };
    logger.warn({ campaignId: row.id }, 'campaign picture upload is not a ready banner; hidden');
    return null;
  }
  if (!row.imageUrl) return null;
  const parsed = parsePictureLink(row.imageUrl, pictureHosts());
  if (parsed.ok) return { src: parsed.link.href, alt };
  logger.warn({ campaignId: row.id }, 'campaign picture address is not allowed; hidden');
  return null;
}

/** What a campaign button may lead to: a dish on the menu, by its address or an old one. */
interface DishAddresses {
  onMenu: ReadonlySet<string>;
  old: Readonly<Record<string, SnapshotAddress>>;
}

/** A button to a hidden dish, a draft or a deleted one leads nowhere for now: it isn't shown (U20). */
const leadsToDishOnMenu = (slug: string, addresses: DishAddresses) =>
  addresses.onMenu.has(slug) || addresses.old[slug]?.state === 'on';

function toSnapshotCampaign(
  row: CampaignRow,
  keys: Map<string, string>,
  addresses: DishAddresses,
): SnapshotCampaign[] {
  if (!row.startsAt || !row.endsAt) return [];
  const coupon = row.coupon;
  // A code this reader can't see (a personal one) hides the campaign: never shown without it.
  if (row.couponId !== null && (!coupon || coupon.isStoreCredit || coupon.ownerUserId !== null)) {
    logger.warn({ campaignId: row.id }, 'campaign code is not public; campaign hidden');
    return [];
  }
  let cta: SnapshotCampaign['cta'] = null;
  if (row.ctaLabel && row.ctaHref) {
    const link = parseSiteLink(row.ctaHref);
    if (!link.ok) {
      logger.warn({ campaignId: row.id }, 'campaign link is not a path on this site; hidden');
    } else if (link.link.kind === 'dish' && !leadsToDishOnMenu(link.link.slug, addresses)) {
      logger.info({ campaignId: row.id }, 'campaign button leads to a dish off the menu; hidden');
    } else {
      cta = { label: row.ctaLabel, href: link.href };
    }
  }
  const dishIds: string[] = [];
  for (const dish of row.menuItems) {
    if (dishSlugSchema.safeParse(dish.slug).success) dishIds.push(dish.id);
    else
      logger.warn(
        { campaignId: row.id, dishId: dish.id },
        'featured dish slug is invalid; left out',
      );
  }
  return [
    {
      id: row.id,
      placement: row.placement,
      title: row.title,
      subtitle: row.subtitle,
      picture: pictureOf(row, keys),
      cta,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      priority: row.priority,
      dishIds,
      coupon: coupon
        ? {
            id: coupon.id,
            code: coupon.code,
            description: coupon.description,
            type: coupon.type,
            value: coupon.value,
            minSubtotalCents: coupon.minSubtotalCents,
            maxDiscountCents: coupon.maxDiscountCents,
            cuisines: coupon.cuisines,
            isActive: coupon.isActive,
            startsAt: coupon.startsAt.toISOString(),
            endsAt: coupon.endsAt?.toISOString() ?? null,
            usageLimit: coupon.usageLimit,
            usedCount: coupon.usedCount,
            firstOrderOnly: coupon.firstOrderOnly,
          }
        : null,
    },
  ];
}

/**
 * The instant a snapshot's campaigns and codes are decided at: this server's clock moved by the
 * offset read with the rows. Starts, pauses and ends are stamped by the database's clock, which
 * drifts from this server's, so a campaign the database has just started (or not yet ended)
 * reads that way here too, however long the snapshot stays cached.
 */
export function catalogNow(snapshot: CatalogSnapshot, appNow = new Date()): Date {
  const offset = snapshot.clockOffsetMs;
  // A snapshot cached before the offset was kept has none.
  return new Date(appNow.getTime() + (Number.isFinite(offset) ? offset : 0));
}

/** The uncached core: one anonymous transaction, its queries one after another. */
export function readCatalogSnapshot(at = new Date()): Promise<CatalogSnapshot> {
  return runAs({ kind: 'anonymous' }, async (ctx) => {
    // The instant row-level security holds a visitor to for this whole transaction.
    const dbNow = await databaseNow(ctx);
    const clockOffsetMs = dbNow.getTime() - Date.now();
    const settings = await findStoreSettings(ctx);
    if (!settings) throw new Error('Store settings are missing. Run the seed.');
    const dishes = await findSnapshotDishes(ctx);
    const addresses = await findSnapshotAddresses(ctx);
    const hiddenDishes = await findHiddenDishes(ctx);
    const bestSellerIds = await findBestSellerIds(ctx);
    const campaigns = await findSnapshotCampaigns(ctx, dbNow);
    const keys = await findCampaignPictureKeys(
      ctx,
      campaigns.filter((row) => row.imageUploadId).map((row) => row.id),
    );
    const old: Record<string, SnapshotAddress> = Object.fromEntries(
      addresses.map((row) => [
        row.slug,
        { to: row.to, state: row.on_menu ? 'on' : 'hidden' } satisfies SnapshotAddress,
      ]),
    );
    const leads: DishAddresses = { onMenu: new Set(dishes.map((dish) => dish.slug)), old };
    return {
      readAt: at.toISOString(),
      clockOffsetMs,
      settings: {
        storeName: settings.storeName,
        addressText: settings.addressText,
        contactPhone: settings.contactPhone,
        contactEmail: settings.contactEmail,
        footerLinks: settings.footerLinks,
        contactLine: settings.contactLine,
        hoursNote: settings.hoursNote,
        footerLine: settings.footerLine,
        timezone: settings.timezone,
        openingHours: settings.openingHours,
        deliveryRadiusKm: settings.deliveryRadiusKm,
        baseDeliveryFeeCents: settings.baseDeliveryFeeCents,
        perKmFeeCents: settings.perKmFeeCents,
        ordersPausedUntil: settings.ordersPausedUntil?.toISOString() ?? null,
        ordersPausedUntilClosing: settings.ordersPausedUntilClosing,
      },
      dishes: dishes.map(toSnapshotDish),
      bestSellerIds,
      campaigns: campaigns.flatMap((row) => toSnapshotCampaign(row, keys, leads)),
      addresses: old,
      hiddenDishes: hiddenDishes.map((row) => ({
        slug: row.slug,
        title: row.title,
        cuisine: row.cuisine,
      })),
    };
  });
}
