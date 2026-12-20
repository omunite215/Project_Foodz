import { menuItems } from '../../../prisma/seeding/menu';

/**
 * Seeded dishes on the menu. Suites share one database in turn and add dishes of their own,
 * drafts among them, so a suite that wants "a few dishes" picks from these.
 */
export const seededDishOnMenu = { onMenu: true, slug: { in: menuItems.map((item) => item.slug) } };
