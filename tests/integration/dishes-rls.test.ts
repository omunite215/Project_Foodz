import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Role } from '@/server/auth/roles';
import { db } from '@/server/db/client';
import { type Actor, runAs, runAsSystem } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';

/*
 * The menu admin's tables against the real database with the service bypassed (F12.5 §17.2):
 * who reads drafts, their photos, old addresses, the history and the tab versions; what the app
 * role may write on the menu; the guard, the address triggers and the append-only history.
 */

let migrator: PrismaClient;
let readonly: PrismaClient;
const DENIED = /permission denied|insufficient_privilege|row-level security/i;
const UNIQUE = /Unique constraint|duplicate key|unique_violation/i;
const TAG = uuid().slice(-8);

const as = (userId: string, role: Role, isDemo = false): Actor => ({
  kind: 'user',
  userId,
  role,
  isDemo,
});
const anonymous: Actor = { kind: 'anonymous' };

const people: Partial<Record<Role | 'demoAdmin', Actor>> = {};
const actor = (name: Role | 'demoAdmin') => people[name] as Actor;

let onId: string;
let draftId: string;
let draftPhotoId: string;
let removedPhotoId: string;
let draftOldSlug: string;
let onOldSlug: string;

async function person(role: Role, demo = false) {
  const id = uuid();
  await migrator.user.create({
    data: {
      id,
      name: `${role} ${id.slice(-6)}`,
      email: `${role}-${id}@test.dev`,
      role,
      isDemo: demo,
      twoFactorEnabled: role !== 'customer',
      emailVerified: true,
    },
  });
  return as(id, role, demo);
}

const dish = (slug: string, title: string, published: boolean) =>
  migrator.menuItem.create({
    data: {
      slug,
      title,
      description: 'A dish for the row-level security suite.',
      cuisine: 'KOREAN',
      priceCents: 1299,
      publishedAt: published ? new Date() : null,
      onMenuSince: published ? new Date() : null,
    },
    select: { id: true },
  });

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  const url = new URL(inject('migratorUrl'));
  url.username = 'foodz_readonly';
  url.password = 'test-readonly';
  readonly = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  for (const role of [
    'customer',
    'partner',
    'kitchen',
    'support',
    'content_editor',
    'admin',
  ] as const) {
    people[role] = await person(role);
  }
  people.demoAdmin = await person('admin', true);

  onId = (await dish(`rls-on-${TAG}`, `Rls on ${TAG}`, true)).id;
  draftId = (await dish(`rls-draft-${TAG}`, `Rls draft ${TAG}`, false)).id;
  draftPhotoId = (
    await migrator.menuItemPhoto.create({
      data: {
        menuItemId: draftId,
        position: 1,
        url: '/Menu/rls-draft.webp',
        madeAs: 'SEEDED',
        decorative: true,
        addedAt: new Date(),
      },
      select: { id: true },
    })
  ).id;
  removedPhotoId = (
    await migrator.menuItemPhoto.create({
      data: {
        menuItemId: onId,
        position: null,
        url: '/Menu/rls-removed.webp',
        madeAs: 'SEEDED',
        addedAt: new Date(),
        removedAt: new Date(),
      },
      select: { id: true },
    })
  ).id;
  draftOldSlug = `rls-draft-old-${TAG}`;
  onOldSlug = `rls-on-old-${TAG}`;
  await migrator.menuItemOldSlug.createMany({
    data: [
      { slug: draftOldSlug, menuItemId: draftId, replacedAt: new Date() },
      { slug: onOldSlug, menuItemId: onId, replacedAt: new Date() },
    ],
  });
});

afterAll(async () => {
  await migrator.menuItem.deleteMany({ where: { id: { in: [onId, draftId] } } });
  await migrator.$disconnect();
  await readonly.$disconnect();
});

const seenDishes = (who: Actor) =>
  runAs(who, async (ctx) =>
    (
      await db(ctx).menuItem.findMany({
        where: { id: { in: [onId, draftId] } },
        select: { id: true },
      })
    ).map((row) => row.id),
  );

describe('drafts (§17.2)', () => {
  it.each(['anonymous', 'customer', 'partner', 'kitchen', 'support'] as const)(
    'reach no %s read',
    async (name) => {
      const who = name === 'anonymous' ? anonymous : actor(name);
      expect(await seenDishes(who)).toEqual([onId]);
      const raw = await runAs(
        who,
        (ctx) =>
          db(ctx).$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM menu_items WHERE id = ${draftId}::uuid`,
      );
      expect(raw[0]?.n).toBe(0);
    },
  );

  it.each(['admin', 'content_editor', 'demoAdmin'] as const)('are read by %s', async (name) => {
    expect((await seenDishes(actor(name))).toSorted()).toEqual([onId, draftId].toSorted());
  });

  it('are read by the platform', async () => {
    const ids = await runAsSystem('test', (ctx) =>
      db(ctx).menuItem.findMany({ where: { id: { in: [onId, draftId] } }, select: { id: true } }),
    );
    expect(ids).toHaveLength(2);
  });

  it("hide a draft's photos and old addresses with it, and removed photos from customers", async () => {
    for (const who of [anonymous, actor('customer'), actor('kitchen'), actor('support')]) {
      const photos = await runAs(who, (ctx) =>
        db(ctx).menuItemPhoto.findMany({
          where: { id: { in: [draftPhotoId, removedPhotoId] } },
          select: { id: true },
        }),
      );
      expect(photos).toEqual([]);
      const slugs = await runAs(who, (ctx) =>
        db(ctx).menuItemOldSlug.findMany({
          where: { slug: { in: [draftOldSlug, onOldSlug] } },
          select: { slug: true },
        }),
      );
      expect(slugs.map((row) => row.slug)).toEqual([onOldSlug]);
    }
    const staff = await runAs(actor('content_editor'), (ctx) =>
      db(ctx).menuItemPhoto.findMany({
        where: { id: { in: [draftPhotoId, removedPhotoId] } },
        select: { id: true },
      }),
    );
    expect(staff).toHaveLength(2);
  });

  it('keep the history and the tab versions for the menu staff', async () => {
    await migrator.menuItem.update({ where: { id: onId }, data: { isAvailable: false } });
    await migrator.menuItem.update({ where: { id: onId }, data: { isAvailable: true } });
    for (const who of [
      anonymous,
      actor('customer'),
      actor('kitchen'),
      actor('support'),
      actor('partner'),
    ]) {
      const events = await runAs(who, (ctx) =>
        db(ctx).menuItemEvent.count({ where: { menuItemId: onId } }),
      );
      const orders = await runAs(who, (ctx) => db(ctx).menuOrder.count());
      expect([events, orders]).toEqual([0, 0]);
    }
    const events = await runAs(actor('content_editor'), (ctx) =>
      db(ctx).menuItemEvent.count({ where: { menuItemId: onId } }),
    );
    expect(events).toBeGreaterThanOrEqual(2);
    expect(await runAs(actor('admin'), (ctx) => db(ctx).menuOrder.count())).toBe(3);
  });

  it('give the read-only role nothing on the new tables', async () => {
    for (const table of [
      'menu_item_photos',
      'menu_item_old_slugs',
      'menu_item_events',
      'menu_orders',
    ]) {
      await expect(readonly.$queryRawUnsafe(`SELECT 1 FROM ${table} LIMIT 1`)).rejects.toThrow(
        DENIED,
      );
    }
  });
});

describe('writes from the app role (§17.2)', () => {
  it('never insert or delete a dish, whoever asks', async () => {
    await expect(
      runAs(
        actor('admin'),
        (ctx) =>
          db(ctx).$executeRaw`
          INSERT INTO menu_items (id, slug, title, description, price_cents, cuisine, updated_at)
          VALUES (${uuid()}::uuid, ${`rls-new-${TAG}`}, 'Rls new dish', 'A dish the app role may not add.', 1000,
            'THAI', now())`,
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      runAs(
        actor('admin'),
        (ctx) => db(ctx).$executeRaw`DELETE FROM menu_items WHERE id = ${onId}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
  });

  it.each(['price_cents', 'title', 'published_at', 'hidden_at', 'version', 'position'])(
    'never update %s directly',
    async (column) => {
      await expect(
        runAs(actor('admin'), (ctx) =>
          db(ctx).$executeRawUnsafe(
            `UPDATE menu_items SET ${column} = ${column} WHERE id = '${onId}'::uuid`,
          ),
        ),
      ).rejects.toThrow(DENIED);
    },
  );

  it("let the kitchen switch a dish on the menu, never a draft's", async () => {
    const switched = await runAs(actor('kitchen'), (ctx) =>
      db(ctx).menuItem.updateMany({
        where: { id: { in: [onId, draftId] } },
        data: { isAvailable: false, soldOutAt: new Date() },
      }),
    );
    expect(switched.count).toBe(1);
    await runAs(actor('kitchen'), (ctx) =>
      db(ctx).menuItem.updateMany({
        where: { id: onId },
        data: { isAvailable: true, soldOutAt: null },
      }),
    );
    const events = await migrator.menuItemEvent.findMany({
      where: { menuItemId: onId, kind: { in: ['sold-out', 'back-on'] }, actorKind: 'staff' },
      orderBy: [{ at: 'asc' }, { id: 'asc' }],
      select: { kind: true, source: true, actorRole: true, undoUntil: true },
    });
    expect(events.slice(-2)).toEqual([
      { kind: 'sold-out', source: 'board', actorRole: 'kitchen', undoUntil: null },
      { kind: 'back-on', source: 'board', actorRole: 'kitchen', undoUntil: null },
    ]);
  });

  it("refuse an admin's switch on a draft (the guard)", async () => {
    // Admins read drafts and may update the menu's free columns, so the guard alone refuses this.
    await expect(
      runAs(actor('admin'), (ctx) =>
        db(ctx).menuItem.updateMany({ where: { id: draftId }, data: { isAvailable: false } }),
      ),
    ).rejects.toThrow(DENIED);
  });

  it('refuse a content editor and the demo admin every direct update', async () => {
    const editor = await runAs(actor('content_editor'), (ctx) =>
      db(ctx).menuItem.updateMany({ where: { id: onId }, data: { isAvailable: false } }),
    );
    expect(editor.count).toBe(0);
    await expect(
      runAs(actor('demoAdmin'), (ctx) =>
        db(ctx).menuItem.updateMany({ where: { id: onId }, data: { isAvailable: false } }),
      ),
    ).rejects.toThrow(DENIED);
  });

  it('never write the new tables', async () => {
    const statements = [
      `INSERT INTO menu_item_photos (menu_item_id, position, url, made_as, added_at) VALUES ('${onId}', 2, '/Menu/x.webp', 'SEEDED', now())`,
      `UPDATE menu_item_photos SET alt = 'x' WHERE id = '${removedPhotoId}'`,
      `DELETE FROM menu_item_photos WHERE id = '${removedPhotoId}'`,
      `INSERT INTO menu_item_old_slugs (slug, menu_item_id, replaced_at) VALUES ('rls-x-${TAG}', '${onId}', now())`,
      `DELETE FROM menu_item_old_slugs WHERE slug = '${onOldSlug}'`,
      `INSERT INTO menu_item_events (menu_item_id, kind, version, actor_kind, actor_name, actor_role, at) VALUES ('${onId}', 'saved', 1, 'staff', 'x', 'admin', now())`,
      `DELETE FROM menu_item_events WHERE menu_item_id = '${onId}'`,
      `UPDATE menu_orders SET version = version + 1`,
      `INSERT INTO menu_orders (cuisine) VALUES ('KOREAN')`,
    ];
    for (const sql of statements) {
      await expect(runAs(actor('admin'), (ctx) => db(ctx).$executeRawUnsafe(sql))).rejects.toThrow(
        DENIED,
      );
    }
  });

  it('let customers lock dishes only through app_lock_dishes', async () => {
    // A row lock also needs the update policy, which customers don't have.
    const locked = await runAs(
      actor('customer'),
      (ctx) =>
        db(ctx).$queryRaw<{ id: string }[]>`
          SELECT id::text FROM menu_items WHERE id = ANY (${[onId, draftId]}::uuid[]) FOR SHARE`,
    );
    expect(locked).toEqual([]);
    const held = await runAs(actor('customer'), async (ctx) => {
      await db(ctx).$executeRaw`SELECT app_lock_dishes(${[onId, draftId]}::uuid[])`;
      return migrator.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM menu_items WHERE id = ${onId}::uuid FOR UPDATE NOWAIT`.then(
        () => 'free',
        () => 'locked',
      );
    });
    expect(held).toBe('locked');
  });
});

describe('the owner (§17.3)', () => {
  it('can never change the history', async () => {
    await expect(
      migrator.$executeRaw`UPDATE menu_item_events SET actor_name = 'x' WHERE menu_item_id = ${onId}::uuid`,
    ).rejects.toThrow(/append-only/);
  });

  it("can't give a dish another dish's old address, nor keep an address as an old one", async () => {
    await expect(
      migrator.menuItem.update({ where: { id: draftId }, data: { slug: onOldSlug } }),
    ).rejects.toThrow(UNIQUE);
    await expect(
      migrator.menuItemOldSlug.create({
        data: { slug: `rls-on-${TAG}`, menuItemId: draftId, replacedAt: new Date() },
      }),
    ).rejects.toThrow(UNIQUE);
  });

  it('lets a dish take back its own old address, which frees the old row', async () => {
    await migrator.menuItem.update({ where: { id: onId }, data: { slug: onOldSlug } });
    expect(await migrator.menuItemOldSlug.count({ where: { slug: onOldSlug } })).toBe(0);
    await migrator.menuItem.update({ where: { id: onId }, data: { slug: `rls-on-${TAG}` } });
  });

  it('keeps names unique without case or accents', async () => {
    await expect(
      migrator.menuItem.update({ where: { id: draftId }, data: { title: `RLS ÓN ${TAG}` } }),
    ).rejects.toThrow(UNIQUE);
  });

  it('keeps a draft available and the vegan tag with vegetarian', async () => {
    await expect(
      migrator.menuItem.update({ where: { id: draftId }, data: { isAvailable: false } }),
    ).rejects.toThrow(/menu_items_draft_available/);
    await expect(
      migrator.menuItem.update({ where: { id: draftId }, data: { tags: ['VEGAN'] } }),
    ).rejects.toThrow(/menu_items_vegan_vegetarian/);
  });
});
