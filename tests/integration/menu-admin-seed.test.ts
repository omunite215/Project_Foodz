import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import {
  ensureRobinEllis,
  MENU_ADMIN_DISHES,
  menuAdminSeedId,
  type MenuAdminPeople,
  resetMenuAdminFixtures,
  ROBIN_ELLIS,
} from '../../prisma/seeding/menu-admin';

/*
 * `seed:menu-admin` (contract §19): Mango Sticky Rice hidden and sold out, Copy of Kimchi as
 * Robin's draft, S4301 to S4303, Naengmyeon sold out since the Monday before T, two favorites,
 * and a rerun that starts clean. T is Friday, Dec 11, 4:00 pm in Boston.
 */

let migrator: PrismaClient;
let people: Omit<MenuAdminPeople, 'robin'>;
const at = new Date('2026-12-11T21:00:00.000Z');

async function person(name: string, role = 'customer') {
  const id = uuid();
  await migrator.user.create({
    data: {
      id,
      name,
      email: `${name.split(' ')[0]?.toLowerCase()}-${id}@test.dev`,
      role,
      emailVerified: true,
    },
  });
  return { id, name };
}

/** Thrown at the end so the fixtures never reach the suites that share this database. */
const ROLLBACK = new Error('roll back the menu admin fixtures');

const twoFactor = { twoFactor: { secret: 'sealed-secret', backupCodes: 'sealed-codes' } };

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  people = {
    admin: await person('Foodz Admin', 'admin'),
    alex: await person('Alex Kim', 'kitchen'),
    priya: await person('Priya Shah'),
    hana: await person('Hana Kim'),
    mila: await person('Mila Novak'),
    jordan: await person('Jordan Lee'),
  };
});

afterAll(async () => {
  await migrator.$disconnect();
});

describe('seed:menu-admin', () => {
  it('puts the hidden, draft, ordered and sold-out dishes in place, and runs again cleanly', async () => {
    const checked = migrator.$transaction(
      async (tx) => {
        const robin = await ensureRobinEllis(tx, { ...twoFactor, passwordHash: null }, at);
        const all = { ...people, robin };
        await resetMenuAdminFixtures(tx, all, at);
        const again = await ensureRobinEllis(tx, { ...twoFactor, passwordHash: null }, at);
        expect(again).toEqual(robin);
        expect(await resetMenuAdminFixtures(tx, all, at)).toEqual({
          dishes: 2,
          orders: 3,
          favorites: 2,
          reviews: 1,
        });

        expect(
          await tx.user.findUniqueOrThrow({
            where: { email: ROBIN_ELLIS.email },
            select: { name: true, role: true, twoFactorEnabled: true, isSample: true },
          }),
        ).toEqual({ name: 'Robin Ellis', role: 'admin', twoFactorEnabled: true, isSample: true });
        expect(await tx.twoFactor.count({ where: { userId: robin.id } })).toBe(1);

        // Mango Sticky Rice: published, hidden Sat, Oct 31, sold out the evening before.
        const mango = await tx.menuItem.findUniqueOrThrow({
          where: { id: MENU_ADMIN_DISHES.mango },
          select: {
            onMenu: true,
            publishedAt: true,
            hiddenAt: true,
            hiddenById: true,
            hiddenReason: true,
            isAvailable: true,
            soldOutAt: true,
            soldOutById: true,
          },
        });
        expect(mango).toMatchObject({
          onMenu: false,
          hiddenAt: new Date('2026-10-31T14:05:00.000Z'),
          hiddenById: people.admin.id,
          hiddenReason: 'Out of season',
          isAvailable: false,
          soldOutAt: new Date('2026-10-31T00:15:00.000Z'),
          soldOutById: people.alex.id,
        });
        expect(mango.publishedAt).not.toBeNull();
        const history = await tx.menuItemEvent.findMany({
          where: { menuItemId: MENU_ADMIN_DISHES.mango },
          orderBy: [{ at: 'asc' }, { seq: 'asc' }],
          select: { kind: true, source: true },
        });
        expect(history).toEqual([
          { kind: 'created', source: null },
          { kind: 'put-on', source: null },
          { kind: 'sold-out', source: 'board' },
          { kind: 'hidden', source: null },
        ]);

        // Copy of Kimchi: Robin's draft, with Kimchi's photo as a seeded one.
        const copy = await tx.menuItem.findUniqueOrThrow({
          where: { id: MENU_ADMIN_DISHES.copy },
          select: { title: true, publishedAt: true, createdById: true, images: true },
        });
        expect(copy).toMatchObject({
          title: 'Copy of Kimchi',
          publishedAt: null,
          createdById: robin.id,
        });
        const photos = await tx.menuItemPhoto.findMany({
          where: { menuItemId: MENU_ADMIN_DISHES.copy },
          select: { position: true, madeAs: true, url: true },
        });
        expect(photos).toEqual(
          copy.images.map((url, index) => ({ position: index + 1, madeAs: 'SEEDED', url })),
        );

        // S4301 (Bulgogi, 4 stars), S4302 and S4303 (Mango Sticky Rice), each delivered once.
        const orders = await tx.order.findMany({
          where: { number: { in: ['S4301', 'S4302', 'S4303'] } },
          orderBy: { number: 'asc' },
          select: {
            number: true,
            status: true,
            userId: true,
            items: { select: { menuItemId: true } },
          },
        });
        const bulgogi = await tx.menuItem.findUniqueOrThrow({
          where: { slug: 'bulgogi' },
          select: { id: true },
        });
        expect(orders).toEqual([
          {
            number: 'S4301',
            status: 'DELIVERED',
            userId: people.priya.id,
            items: [{ menuItemId: bulgogi.id }],
          },
          {
            number: 'S4302',
            status: 'DELIVERED',
            userId: people.priya.id,
            items: [{ menuItemId: MENU_ADMIN_DISHES.mango }],
          },
          {
            number: 'S4303',
            status: 'DELIVERED',
            userId: people.hana.id,
            items: [{ menuItemId: MENU_ADMIN_DISHES.mango }],
          },
        ]);
        expect(
          await tx.review.findMany({
            where: { orderId: menuAdminSeedId('order:S4301') },
            select: { menuItemId: true, rating: true },
          }),
        ).toEqual([{ menuItemId: bulgogi.id, rating: 4 }]);

        // Naengmyeon: sold out by Alex since Monday, Dec 7, 6:40 pm.
        expect(
          await tx.menuItem.findUniqueOrThrow({
            where: { slug: 'naengmyeon' },
            select: { onMenu: true, isAvailable: true, soldOutAt: true, soldOutById: true },
          }),
        ).toEqual({
          onMenu: true,
          isAvailable: false,
          soldOutAt: new Date('2026-12-07T23:40:00.000Z'),
          soldOutById: people.alex.id,
        });

        // Mila's Mango Sticky Rice and Jordan's Bulgogi, once each.
        const favorites = await tx.favorite.findMany({
          where: { userId: { in: [people.mila.id, people.jordan.id] } },
          select: { userId: true, menuItemId: true },
        });
        expect(favorites).toHaveLength(2);
        expect(favorites).toEqual(
          expect.arrayContaining([
            { userId: people.mila.id, menuItemId: MENU_ADMIN_DISHES.mango },
            { userId: people.jordan.id, menuItemId: bulgogi.id },
          ]),
        );
        throw ROLLBACK;
      },
      { timeout: 60_000 },
    );
    await expect(checked).rejects.toBe(ROLLBACK);
    expect(await migrator.menuItem.count({ where: { id: MENU_ADMIN_DISHES.mango } })).toBe(0);
  });
});
