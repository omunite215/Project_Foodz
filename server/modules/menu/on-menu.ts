/*
 * The one rule for "on the menu" (F12.5 §3, H6): put on the menu and not hidden. The database
 * keeps it as the generated column `menu_items.on_menu`; Prisma readers spread `onMenuWhere`, SQL
 * readers write `m.on_menu`. Only the menu admin's own reads (`dishes/directory.ts`) see every
 * dish. No runtime imports.
 */
export const onMenuWhere = { onMenu: true } as const;
