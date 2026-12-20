import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PrismaClient } from '@/server/db/generated/client';
import { readCatalogSnapshot } from '@/server/modules/menu/catalog';
import {
  countDishesByCuisine,
  getDishBySlug,
  hiddenDishByAddress,
  listDishesByIds,
  listMenu,
  listPhotoCredits,
  listSpecials,
  resolveDishAddress,
  searchMenu,
} from '@/server/modules/menu/service';
import { seedCatalog } from '../../prisma/seeding';

/*
 * The one rule (F12.5 §3) in every storefront reader: a dish put on the menu and not hidden is
 * shown; a hidden dish keeps only its name and addresses (§8.3); a draft is never seen.
 */

let migrator: PrismaClient;
const at = new Date();
const minute = 60_000;

const ids = { on: '', hidden: '', draft: '' };
const added = { campaignIds: [] as string[], uploadIds: [] as string[], userId: uuid() };

const DESCRIPTION = 'Slow-cooked and served with rice, pickles and a soft egg.';

async function dish(
  slug: string,
  title: string,
  state: 'on' | 'hidden' | 'draft',
  extra: { soldCount?: number; isSpecial?: boolean; tags?: ('SPICY' | 'VEGETARIAN')[] } = {},
) {
  const published = state === 'draft' ? null : new Date(at.getTime() - 60 * minute);
  const { id } = await migrator.menuItem.create({
    data: {
      slug,
      title,
      description: DESCRIPTION,
      priceCents: 1450,
      cuisine: 'KOREAN',
      images: [`/images/menu/${slug}.webp`],
      flavors: ['savory'],
      publishedAt: published,
      onMenuSince: state === 'on' ? published : null,
      hiddenAt: state === 'hidden' ? new Date(at.getTime() - 30 * minute) : null,
      hiddenReason: state === 'hidden' ? 'Out of season' : null,
      position: 900_000,
      soldCount: extra.soldCount ?? 0,
      isSpecial: extra.isSpecial ?? false,
      tags: extra.tags ?? [],
    },
    select: { id: true },
  });
  const upload = await migrator.upload.create({
    data: {
      key: `menu/${uuid()}.webp`,
      bucket: 'PUBLIC',
      purpose: 'MENU_IMAGE',
      status: 'READY',
      ownerId: added.userId,
      contentType: 'image/webp',
      sizeBytes: 1000,
      width: 1200,
      height: 1200,
      shape: 'cutout',
    },
    select: { id: true },
  });
  added.uploadIds.push(upload.id);
  await migrator.menuItemPhoto.create({
    data: {
      menuItemId: id,
      position: 1,
      url: `/images/menu/${slug}.webp`,
      uploadId: upload.id,
      madeAs: 'CUTOUT',
      alt: `${title} in a bowl`,
      creditSource: 'UNSPLASH',
      creditAuthor: 'Mina Park',
      creditAuthorUrl: 'https://unsplash.com/@minapark',
      creditOriginalUrl: 'https://unsplash.com/photos/abc123',
      creditLicense: 'UNSPLASH',
      addedAt: at,
    },
  });
  return id;
}

async function oldSlug(slug: string, menuItemId: string) {
  await migrator.menuItemOldSlug.create({
    data: { slug, menuItemId, replacedAt: new Date(at.getTime() - 90 * minute) },
  });
}

async function campaign(title: string, ctaHref: string) {
  const startsAt = new Date(at.getTime() - 60 * minute);
  const { id } = await migrator.campaign.create({
    data: {
      title,
      placement: 'MENU_TOP',
      startsAt,
      endsAt: new Date(at.getTime() + 7 * 24 * 60 * minute),
      publishedAt: startsAt,
      firstLiveAt: startsAt,
      ctaLabel: 'Order now',
      ctaHref,
      menuItems: { connect: [{ id: ids.on }, { id: ids.hidden }, { id: ids.draft }] },
    },
    select: { id: true },
  });
  added.campaignIds.push(id);
  return id;
}

let before: Awaited<ReturnType<typeof countDishesByCuisine>>;

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  before = await countDishesByCuisine();
  await migrator.user.create({
    data: {
      id: added.userId,
      name: 'Daniel Admin',
      email: `admin-${added.userId}@test.dev`,
      role: 'admin',
      twoFactorEnabled: true,
      emailVerified: true,
    },
  });
  // The hidden dish and the draft outsell everything and are specials: if any reader forgot the
  // rule, they would come first.
  ids.on = await dish('wombat-rice', 'Wombat Rice', 'on', { soldCount: 900_000, tags: ['SPICY'] });
  ids.hidden = await dish('quokka-stew', 'Quokka Stew', 'hidden', {
    soldCount: 999_999,
    isSpecial: true,
  });
  ids.draft = await dish('narwhal-wrap', 'Narwhal Wrap', 'draft', {
    soldCount: 999_998,
    isSpecial: true,
  });
  await oldSlug('wombat-rice-bowl', ids.on);
  await oldSlug('quokka-stew-pot', ids.hidden);
  await oldSlug('narwhal-wrap-roll', ids.draft);
}, 120_000);

afterAll(async () => {
  await migrator.$transaction([
    migrator.$executeRaw`SELECT set_config('foodz.seed_clear', 'on', true)`,
    migrator.campaign.deleteMany({ where: { id: { in: added.campaignIds } } }),
  ]);
  await migrator.menuItem.deleteMany({ where: { id: { in: Object.values(ids) } } });
  await migrator.upload.deleteMany({ where: { id: { in: added.uploadIds } } });
  await migrator.user.deleteMany({ where: { id: added.userId } });
  await migrator.$disconnect();
});

describe('the catalog snapshot (§8.1)', () => {
  it('holds only dishes on the menu', async () => {
    const snapshot = await readCatalogSnapshot(at);
    const shown = snapshot.dishes.map((row) => row.id);
    expect(shown).toContain(ids.on);
    expect(shown).not.toContain(ids.hidden);
    expect(shown).not.toContain(ids.draft);
    expect(snapshot.dishes.find((row) => row.id === ids.on)).toMatchObject({
      tags: ['SPICY'],
      position: 900_000,
      soldOutAt: null,
      photos: [
        {
          url: '/images/menu/wombat-rice.webp',
          alt: 'Wombat Rice in a bowl',
          credit: { form: 'site', author: { text: 'Mina Park' } },
        },
      ],
    });
  });

  it('counts best sellers among dishes on the menu only', async () => {
    const { bestSellerIds } = await readCatalogSnapshot(at);
    expect(bestSellerIds).toContain(ids.on);
    expect(bestSellerIds).not.toContain(ids.hidden);
    expect(bestSellerIds).not.toContain(ids.draft);
  });

  it('keeps old addresses of dishes on the menu and hidden ones, never of a draft', async () => {
    const snapshot = await readCatalogSnapshot(at);
    expect(snapshot.addresses['wombat-rice-bowl']).toEqual({ to: 'wombat-rice', state: 'on' });
    expect(snapshot.addresses['quokka-stew-pot']).toEqual({ to: 'quokka-stew', state: 'hidden' });
    expect(snapshot.addresses['narwhal-wrap-roll']).toBeUndefined();
    expect(snapshot.hiddenDishes).toContainEqual({
      slug: 'quokka-stew',
      title: 'Quokka Stew',
      cuisine: 'KOREAN',
    });
    expect(snapshot.hiddenDishes.map((row) => row.slug)).not.toContain('narwhal-wrap');
    expect(snapshot.hiddenDishes.map((row) => row.slug)).not.toContain('wombat-rice');
  });

  it('drops a campaign button that leads to a dish off the menu, and its featured dishes', async () => {
    const toHidden = await campaign('To the stew', '/menu/quokka-stew');
    const toHiddenOld = await campaign('To the old stew', '/menu/quokka-stew-pot?from=home');
    const toDraft = await campaign('To the wrap', '/menu/narwhal-wrap');
    const toOn = await campaign('To the rice', '/menu/wombat-rice');
    const toOnOld = await campaign('To the old rice', '/menu/wombat-rice-bowl');
    const { campaigns } = await readCatalogSnapshot(at);
    const ctaOf = (id: string) => campaigns.find((row) => row.id === id)?.cta;
    expect(ctaOf(toHidden)).toBeNull();
    expect(ctaOf(toHiddenOld)).toBeNull();
    expect(ctaOf(toDraft)).toBeNull();
    expect(ctaOf(toOn)).toEqual({ label: 'Order now', href: '/menu/wombat-rice' });
    expect(ctaOf(toOnOld)).toEqual({ label: 'Order now', href: '/menu/wombat-rice-bowl' });
    expect(campaigns.find((row) => row.id === toOn)?.dishIds).toEqual([ids.on]);
  });
});

describe('the menu pages', () => {
  it('lists, counts and shows only dishes on the menu', async () => {
    const menu = (await listMenu(at)).map((card) => card.id);
    expect(menu).toContain(ids.on);
    expect(menu).not.toContain(ids.hidden);
    expect(menu).not.toContain(ids.draft);
    expect(await countDishesByCuisine()).toEqual({ ...before, KOREAN: before.KOREAN + 1 });
    const specials = (await listSpecials(at)).map((card) => card.id);
    expect(specials).not.toContain(ids.hidden);
    expect(specials).not.toContain(ids.draft);
    expect((await listDishesByIds({ ids: Object.values(ids) }, at)).map((card) => card.id)).toEqual(
      [ids.on],
    );
  });

  it('opens the page of a dish on the menu only', async () => {
    expect(await getDishBySlug('wombat-rice', at)).toMatchObject({
      id: ids.on,
      tags: ['SPICY'],
      soldOutWhen: null,
      photos: [{ url: '/images/menu/wombat-rice.webp', credit: { form: 'site' } }],
    });
    expect(await getDishBySlug('quokka-stew', at)).toBeNull();
    expect(await getDishBySlug('narwhal-wrap', at)).toBeNull();
  });

  it('tells a hidden dish address from a moved one and from one never shown (§8.3)', async () => {
    const snapshot = await readCatalogSnapshot(at);
    expect(resolveDishAddress(snapshot, 'wombat-rice')).toEqual({ kind: 'dish' });
    expect(resolveDishAddress(snapshot, 'wombat-rice-bowl')).toEqual({
      kind: 'redirect',
      to: '/menu/wombat-rice',
    });
    const hidden = { kind: 'hidden', title: 'Quokka Stew', cuisine: 'KOREAN' };
    expect(resolveDishAddress(snapshot, 'quokka-stew')).toEqual(hidden);
    expect(resolveDishAddress(snapshot, 'quokka-stew-pot')).toEqual(hidden);
    expect(resolveDishAddress(snapshot, 'narwhal-wrap')).toEqual({ kind: 'none' });
    expect(resolveDishAddress(snapshot, 'narwhal-wrap-roll')).toEqual({ kind: 'none' });
    expect(await hiddenDishByAddress('quokka-stew-pot', at)).toEqual({
      title: 'Quokka Stew',
      cuisine: 'KOREAN',
    });
    expect(await hiddenDishByAddress('narwhal-wrap', at)).toBeNull();
    expect(await hiddenDishByAddress('wombat-rice', at)).toBeNull();
  });

  it('credits photos of dishes on the menu only (§8.6)', async () => {
    const credits = await listPhotoCredits(at);
    const entry = credits.find((row) => row.dishId === ids.on);
    expect(entry).toMatchObject({
      slug: 'wombat-rice',
      title: 'Wombat Rice',
      cuisine: 'KOREAN',
      coverUrl: '/images/menu/wombat-rice.webp',
      photos: [{ url: '/images/menu/wombat-rice.webp', credit: { form: 'site' } }],
    });
    const dishIds = credits.map((row) => row.dishId);
    expect(dishIds).not.toContain(ids.hidden);
    expect(dishIds).not.toContain(ids.draft);
  });
});

describe('menu search (§8.1)', () => {
  it('finds a dish on the menu', async () => {
    expect(await searchMenu({ q: 'wombat' })).toMatchObject({ kind: 'matches', ids: [ids.on] });
  });

  it('never finds or suggests a hidden dish or a draft', async () => {
    for (const q of ['quokka', 'quokka stew', 'narwhal', 'narwhal wrap', 'quokkaa', 'narwhall']) {
      const { ids: found, didYouMean } = await searchMenu({ q });
      expect(found).not.toContain(ids.hidden);
      expect(found).not.toContain(ids.draft);
      expect(['Quokka Stew', 'Narwhal Wrap']).not.toContain(didYouMean);
    }
  });

  it('suggests a close name on the menu', async () => {
    expect(await searchMenu({ q: 'wombatt' })).toMatchObject({ didYouMean: 'Wombat Rice' });
  });
});
