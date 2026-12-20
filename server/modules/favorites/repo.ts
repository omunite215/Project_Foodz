import 'server-only';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import { onMenuWhere } from '@/server/modules/menu/on-menu';

/*
 * Row-level security limits every query here to the caller's own favorites (favorites_access:
 * user_id = the signed-in user, for reads and writes alike). The user id filters below say the
 * same thing in the query.
 */

/** Serialises one account's favorite changes, so the 100 limit holds under double taps. */
export async function lockFavorites(ctx: DbContext, userId: string) {
  await db(ctx)
    .$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`favorites:${userId}`}, 0))`;
}

/** Most recently saved first. */
export function listOwn(ctx: DbContext, userId: string) {
  return db(ctx).favorite.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }, { menuItemId: 'asc' }],
    select: { menuItemId: true, createdAt: true },
  });
}

/** For the data export: the dish name with each favorite. */
export function listOwnWithTitles(ctx: DbContext, userId: string) {
  return db(ctx).favorite.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }, { menuItemId: 'asc' }],
    select: { createdAt: true, menuItem: { select: { title: true } } },
  });
}

/** Favorites of dishes on the menu: the number the limit counts (F12.5 §9.5). */
export function countOwn(ctx: DbContext, userId: string) {
  return db(ctx).favorite.count({ where: { userId, menuItem: onMenuWhere } });
}

/** Favorites of hidden dishes, most recently saved first, with the name customers saw. */
export function listOwnHidden(ctx: DbContext, userId: string) {
  return db(ctx).favorite.findMany({
    where: { userId, menuItem: { onMenu: false, publishedAt: { not: null } } },
    orderBy: [{ createdAt: 'desc' }, { menuItemId: 'asc' }],
    select: { menuItemId: true, createdAt: true, menuItem: { select: { title: true } } },
  });
}

export function findOwn(ctx: DbContext, userId: string, menuItemId: string) {
  return db(ctx).favorite.findUnique({
    where: { userId_menuItemId: { userId, menuItemId } },
    select: { menuItemId: true },
  });
}

/**
 * The dish to save, with whether it is on the menu (sold-out dishes are; they can still be
 * favorites). A hidden dish is found, to be refused by name; a draft never is (row-level
 * security), so it answers like a dish that doesn't exist.
 */
export function findDishToSave(ctx: DbContext, menuItemId: string) {
  return db(ctx).menuItem.findUnique({
    where: { id: menuItemId },
    select: { title: true, onMenu: true },
  });
}

export async function insert(ctx: DbContext, userId: string, menuItemId: string) {
  await db(ctx).favorite.create({ data: { userId, menuItemId }, select: { menuItemId: true } });
}

export async function remove(ctx: DbContext, userId: string, menuItemId: string) {
  const result = await db(ctx).favorite.deleteMany({ where: { userId, menuItemId } });
  return result.count;
}
