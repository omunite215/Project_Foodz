import type { Cuisine, PrismaClient } from '@/server/db/generated/client';

/*
 * Dishes in each state of the menu (F12.5 §1.1), made through the owner connection so a test can
 * prove a reader holds to the rule (§3): on the menu, hidden (put on once, then taken off) and a
 * draft (never put on). The caller removes them with removeDishes().
 */

export type DishState = 'on' | 'hidden' | 'draft';

export interface DishFixture {
  slug: string;
  title: string;
  state: DishState;
  cuisine?: Cuisine;
  priceCents?: number;
  flavors?: string[];
  soldCount?: number;
  isSpecial?: boolean;
  /** Sold out since this instant; never on a draft (menu_items_draft_available). */
  soldOutAt?: Date;
}

const HOUR = 3_600_000;

export async function addDish(migrator: PrismaClient, fixture: DishFixture, now = new Date()) {
  const published = fixture.state === 'draft' ? null : new Date(now.getTime() - 48 * HOUR);
  const { id } = await migrator.menuItem.create({
    data: {
      slug: fixture.slug,
      title: fixture.title,
      description: `${fixture.title}, made fresh to order with rice and pickles.`,
      priceCents: fixture.priceCents ?? 1450,
      cuisine: fixture.cuisine ?? 'KOREAN',
      images: [`/images/menu/${fixture.slug}.webp`],
      flavors: fixture.flavors ?? [],
      publishedAt: published,
      onMenuSince: fixture.state === 'on' ? published : null,
      hiddenAt: fixture.state === 'hidden' ? new Date(now.getTime() - HOUR) : null,
      position: 900_000,
      soldCount: fixture.soldCount ?? 0,
      isSpecial: fixture.isSpecial ?? false,
      isAvailable: fixture.soldOutAt === undefined,
      soldOutAt: fixture.soldOutAt ?? null,
    },
    select: { id: true },
  });
  return id;
}

/** Hides a dish on the menu, as a hide would (without its events or cancellations). */
export async function hideDish(migrator: PrismaClient, id: string, at = new Date()) {
  await migrator.menuItem.update({ where: { id }, data: { hiddenAt: at, onMenuSince: null } });
}

/** Puts a hidden dish back. */
export async function putBackDish(migrator: PrismaClient, id: string, at = new Date()) {
  await migrator.menuItem.update({ where: { id }, data: { hiddenAt: null, onMenuSince: at } });
}

export async function removeDishes(migrator: PrismaClient, ids: readonly string[]) {
  await migrator.menuItem.deleteMany({ where: { id: { in: [...ids] } } });
}

/**
 * Waits until the database's clock has passed an event's Undo window. The window ends by that
 * clock, and a container's clock can lag the test's by a moment.
 */
export async function untilUndoEnds(
  migrator: PrismaClient,
  eventId: string,
  deadline = Date.now() + 10_000,
): Promise<void> {
  const [row] = await migrator.$queryRaw<{ over: boolean }[]>`
    SELECT app_now() > undo_until AS over FROM menu_item_events WHERE id = ${eventId}::uuid`;
  if (row?.over) return;
  if (Date.now() > deadline) throw new Error(`the Undo window of ${eventId} did not end`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  return untilUndoEnds(migrator, eventId, deadline);
}
