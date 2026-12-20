import 'server-only';
import type { UserActor } from '@/server/auth/session';
import { getPickableCoupons } from '@/server/modules/coupons/directory';
import { openingHoursSchema } from '@/server/modules/menu/schema';
import { listMenu } from '@/server/modules/menu/service';
import type { BuilderDish } from '@/components/promotions/dish-sheet';
import { loadCatalog } from '@/lib/storefront-data';

/**
 * What the builder needs beside the campaign (F12 design 2): the menu for dishes and links, the
 * public codes it may pick, and the store's zone and hours for the schedule's presets.
 */
export async function loadBuilderData(actor: UserActor) {
  const [catalog, menu, coupons] = await Promise.all([
    loadCatalog(),
    listMenu(),
    getPickableCoupons(actor).catch(() => []),
  ]);
  const dishes: BuilderDish[] = menu.map((dish) => ({
    id: dish.id,
    slug: dish.slug,
    title: dish.title,
    cuisine: dish.cuisine,
    priceCents: dish.priceCents,
    image: dish.image,
    isAvailable: dish.isAvailable,
  }));
  const hours = openingHoursSchema.safeParse(catalog.settings.openingHours);
  return {
    dishes,
    coupons,
    timeZone: catalog.settings.timezone,
    openingHours: hours.success ? hours.data : {},
  };
}
