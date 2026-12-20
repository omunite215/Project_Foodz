import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Role } from '@/server/auth/roles';
import { db } from '@/server/db/client';
import { type Actor, runAs } from '@/server/db/context';
import { PrismaClient } from '@/server/db/generated/client';
import { inTurn } from '@/server/modules/promotions/in-turn';
import { seedPhotoCredits } from '../../prisma/seeding/menu';
import { untilUndoEnds } from './support/menu-states';
import { fixtureOrderNumber } from './support/order-number';

/*
 * The menu admin's definer functions against the real database (F12.5 §4, §17.3): who may call
 * them, replays, stale answers, every rule of a save together, photos and credits, put on, hide,
 * put back, delete, the menu order, the price and each Undo step.
 */

let migrator: PrismaClient;
const TAG = uuid().slice(-6);
// This site's storage, as the database knows it (tests/integration/global-setup.ts).
const PUBLIC_URL = process.env.S3_PUBLIC_URL ?? '';

type Outcome = Record<string, unknown> & { outcome: string };
type Problem = { field: string; code: string; why?: string; holderId?: string };

const as = (userId: string, role: Role, isDemo = false): Actor => ({
  kind: 'user',
  userId,
  role,
  isDemo,
});

let daniel: Actor;
let taylor: Actor;
let mila: Actor;
let alex: Actor;
let demoAdmin: Actor;
const made: string[] = [];
const userIds: string[] = [];

async function person(role: Role, demo = false) {
  const id = uuid();
  userIds.push(id);
  await migrator.user.create({
    data: {
      id,
      name: `${role === 'admin' ? 'Daniel' : 'Taylor'} ${id.slice(-4)}`,
      email: `${role}-${id}@test.dev`,
      role,
      isDemo: demo,
      twoFactorEnabled: role !== 'customer',
      emailVerified: true,
    },
  });
  return as(id, role, demo);
}

const userOf = (actor: Actor) => (actor.kind === 'user' ? actor.userId : '');

const call = (
  who: Actor,
  run: (ctx: Parameters<Parameters<typeof runAs>[1]>[0]) => Promise<{ r: Outcome }[]>,
) => runAs(who, async (ctx) => (await run(ctx))[0]?.r as Outcome);

const save = (who: Actor, p: Record<string, unknown>) =>
  call(who, (ctx) => db(ctx).$queryRaw`SELECT app_save_dish(${JSON.stringify(p)}::jsonb) AS r`);

const state = (
  who: Actor,
  id: string,
  action: string,
  p: Record<string, unknown> = {},
  key = uuid(),
) =>
  call(
    who,
    (ctx) =>
      db(ctx)
        .$queryRaw`SELECT app_dish_state(${id}::uuid, ${action}, ${JSON.stringify(p)}::jsonb, ${key}::uuid, 10) AS r`,
  );

const price = (
  who: Actor,
  id: string,
  expected: number,
  cents: number,
  step: string | null,
  key = uuid(),
) =>
  call(
    who,
    (ctx) =>
      db(ctx)
        .$queryRaw`SELECT app_change_dish_price(${id}::uuid, ${expected}, ${cents}, ${step}, ${key}::uuid, 10) AS r`,
  );

const undo = (who: Actor, eventId: string, seconds = 10) =>
  call(who, (ctx) => db(ctx).$queryRaw`SELECT app_undo_dish(${eventId}::uuid, ${seconds}) AS r`);

const remove = (who: Actor, id: string, expected: number) =>
  call(who, (ctx) => db(ctx).$queryRaw`SELECT app_delete_dish(${id}::uuid, ${expected}) AS r`);

const order = (
  who: Actor,
  cuisine: string,
  ids: string[],
  expected: number,
  key = uuid(),
  seconds = 10,
) =>
  call(
    who,
    (ctx) =>
      db(ctx)
        .$queryRaw`SELECT app_save_menu_order(${cuisine}::"Cuisine", ${ids}::uuid[], ${expected}, ${key}::uuid, ${seconds}) AS r`,
  );

const duplicate = (who: Actor, source: string, titles: string[], slugs: string[], key = uuid()) =>
  call(
    who,
    (ctx) =>
      db(ctx)
        .$queryRaw`SELECT app_duplicate_dish(${source}::uuid, ${uuid()}::uuid, ${key}::uuid, ${titles}::text[], ${slugs}::text[]) AS r`,
  );

let n = 0;
function content(extra: Record<string, unknown> = {}) {
  n += 1;
  return {
    newId: uuid(),
    key: uuid(),
    mode: 'draft',
    title: `Test dish ${TAG} ${n}`,
    slug: `test-dish-${TAG}-${n}`,
    description: 'A dish the function suite saves and changes.',
    cuisine: 'KOREAN',
    priceCents: 1299,
    prepMinutes: 15,
    flavors: ['Sesame oil'],
    tags: [],
    isSpecial: false,
    photos: [],
    undoSeconds: 10,
    ...extra,
  };
}

async function created(who: Actor, extra: Record<string, unknown> = {}) {
  const result = await save(who, content(extra));
  if (result.outcome !== 'done') throw new Error(`save: ${JSON.stringify(result)}`);
  made.push(String(result.dishId));
  return result;
}

async function upload(owner: Actor, extra: Record<string, unknown> = {}) {
  const key = `menu-image/${uuid()}.webp`;
  const row = await migrator.upload.create({
    data: {
      key,
      bucket: 'PUBLIC',
      purpose: 'MENU_IMAGE',
      status: 'READY',
      ownerId: userOf(owner),
      contentType: 'image/webp',
      sizeBytes: 4096,
      width: 1200,
      height: 1200,
      shape: 'cutout',
      ...extra,
    },
    select: { id: true, key: true },
  });
  return { id: row.id, url: `${PUBLIC_URL}/${row.key}` };
}

const newPhoto = (photo: { id: string; url: string }) => ({
  kind: 'new',
  id: photo.id,
  url: photo.url,
  alt: null,
  decorative: true,
  credit: null,
});

const credit = {
  source: 'UNSPLASH',
  author: 'Jane Doe',
  authorUrl: 'https://unsplash.com/@jane',
  originalUrl: 'https://unsplash.com/photos/abc',
  title: null,
  license: null,
};

const dishRow = (id: string) => migrator.menuItem.findUniqueOrThrow({ where: { id } });
const tabVersion = async (cuisine: 'KOREAN' | 'THAI' | 'VIETNAMESE') =>
  (await migrator.menuOrder.findUniqueOrThrow({ where: { cuisine } })).version;
const problemsOf = (result: Outcome) =>
  (result.problems as Problem[]).map((p) => `${p.field}:${p.code}`);

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  daniel = await person('admin');
  taylor = await person('content_editor');
  mila = await person('customer');
  alex = await person('kitchen');
  demoAdmin = await person('admin', true);
});

afterAll(async () => {
  await migrator.orderItem.deleteMany({ where: { menuItemId: { in: made } } });
  await migrator.order.deleteMany({ where: { userId: { in: userIds } } });
  await migrator.favorite.deleteMany({ where: { menuItemId: { in: made } } });
  await migrator.menuItem.deleteMany({
    where: { OR: [{ id: { in: made } }, { createdById: { in: userIds } }] },
  });
  await migrator.upload.deleteMany({ where: { ownerId: { in: userIds } } });
  await migrator.$disconnect();
});

describe('who may call the functions', () => {
  it('refuses customers, the kitchen and the demo admin', async () => {
    for (const who of [mila, alex]) {
      expect((await save(who, content())).outcome).toBe('not-allowed');
    }
    expect((await save(demoAdmin, content())).outcome).toBe('demo');
    const dish = await created(taylor);
    const id = String(dish.dishId);
    expect((await state(mila, id, 'put-on')).outcome).toBe('not-allowed');
    expect((await state(demoAdmin, id, 'put-on')).outcome).toBe('demo');
    expect((await price(taylor, id, 1299, 1399, null)).outcome).toBe('price-not-allowed');
    expect((await price(alex, id, 1299, 1399, null)).outcome).toBe('not-allowed');
    expect((await remove(taylor, id, 1)).outcome).toBe('not-allowed');
    expect((await order(mila, 'KOREAN', [], 1)).outcome).toBe('not-allowed');
  });
});

describe('app_save_dish (§4.2)', () => {
  it('creates a draft once per key, with its history', async () => {
    const p = content();
    const first = await save(taylor, p);
    made.push(String(first.dishId));
    expect(first).toMatchObject({ outcome: 'done', state: 'draft', version: 1, created: true });
    const again = await save(taylor, p);
    expect(again).toMatchObject({ outcome: 'replayed', dishId: first.dishId });
    const events = await migrator.menuItemEvent.findMany({
      where: { menuItemId: String(first.dishId) },
    });
    expect(events.map((e) => [e.kind, e.actorKind, e.actorRole])).toEqual([
      ['created', 'staff', 'content_editor'],
    ]);
    const row = await dishRow(String(first.dishId));
    expect([row.onMenu, row.publishedAt, row.createdById]).toEqual([false, null, userOf(taylor)]);
  });

  it('answers every problem together and writes nothing', async () => {
    const holder = await created(taylor, { title: `Phở Bò ${TAG}` });
    const before = await migrator.menuItem.count();
    const result = await save(
      taylor,
      content({
        title: `pho bo ${TAG}`,
        slug: String(holder.slug),
        priceCents: null,
        flavors: ['Lime', 'lime', 'Mint', 'Salt', 'Dill', 'Sage', 'Basil', 'Chili', 'Garlic'],
      }),
    );
    expect(result.outcome).toBe('invalid');
    expect(problemsOf(result)).toEqual([
      'title:NAME_TAKEN',
      'slug:SLUG_TAKEN',
      'priceCents:PRICE_OUT_OF_RANGE',
      'flavors:TOO_MANY_FLAVORS',
      'flavors.1:FLAVOR_DUPLICATE',
    ]);
    expect((result.problems as Problem[])[0]?.holderId).toBe(holder.dishId);
    expect(await migrator.menuItem.count()).toBe(before);
    const bad = await save(taylor, content({ slug: 'Not An Address' }));
    expect(problemsOf(bad)).toEqual(['slug:SLUG_INVALID']);
  });

  it('adds Vegetarian to Vegan', async () => {
    const dish = await created(taylor, { tags: ['VEGAN', 'SPICY'] });
    expect((await dishRow(String(dish.dishId))).tags).toEqual(['VEGETARIAN', 'VEGAN', 'SPICY']);
  });

  it('checks photos: own, ready, fresh, described and credited', async () => {
    const mine = await upload(taylor);
    const theirs = await upload(daniel);
    const pending = await upload(taylor, { status: 'PENDING' });
    const notCut = await upload(taylor, { status: 'NOT_CUT_OUT', shape: null });
    const second = await upload(taylor);
    const result = await save(
      taylor,
      content({
        photos: [
          { kind: 'new', id: mine.id, url: mine.url, alt: null, decorative: false, credit: null },
          {
            kind: 'new',
            id: theirs.id,
            url: theirs.url,
            alt: 'x',
            decorative: false,
            credit: null,
          },
          {
            kind: 'new',
            id: pending.id,
            url: pending.url,
            alt: 'x',
            decorative: false,
            credit: null,
          },
          {
            kind: 'new',
            id: notCut.id,
            url: notCut.url,
            alt: 'x',
            decorative: false,
            credit: null,
          },
          {
            kind: 'new',
            id: second.id,
            url: `${PUBLIC_URL}/elsewhere.webp`,
            alt: 'x',
            decorative: false,
            credit: null,
          },
          { kind: 'new', id: mine.id, url: mine.url, alt: 'x', decorative: false, credit: null },
        ],
      }),
    );
    expect(problemsOf(result)).toEqual([
      'photos.0.alt:PHOTO_DESCRIPTION_REQUIRED',
      'photos.1:PHOTO_NOT_USABLE',
      'photos.2:PHOTO_NOT_READY',
      'photos.3:PHOTO_NOT_USABLE',
      'photos.4:PHOTO_NOT_USABLE',
      'photos.5:PHOTO_NOT_USABLE',
    ]);
  });

  it('refuses unusable licenses and bad links, and asks for a CC BY title', async () => {
    const a = await upload(taylor);
    const b = await upload(taylor);
    const c = await upload(taylor);
    const result = await save(
      taylor,
      content({
        photos: [
          {
            kind: 'new',
            id: a.id,
            url: a.url,
            alt: null,
            decorative: true,
            credit: { ...credit, source: 'FLICKR', license: 'CC_BY_NC_2_0' },
          },
          {
            kind: 'new',
            id: b.id,
            url: b.url,
            alt: 'Japchae from above',
            decorative: false,
            credit: { ...credit, source: 'WIKIMEDIA', license: 'CC_BY_4_0' },
          },
          {
            kind: 'new',
            id: c.id,
            url: c.url,
            alt: 'Japchae close',
            decorative: false,
            credit: { ...credit, authorUrl: 'http://unsplash.com/@jane' },
          },
        ],
      }),
    );
    expect(result.problems).toEqual([
      { field: 'photos.0.credit.license', code: 'LICENSE_NOT_ALLOWED', why: 'CC_BY_NC_2_0' },
      { field: 'photos.1.credit.title', code: 'PHOTO_CREDIT_REQUIRED', why: 'title' },
      { field: 'photos.2.credit.authorUrl', code: 'CREDIT_LINK_INVALID' },
    ]);
  });

  it('saves and puts on in one step, credited, at the end of the tab', async () => {
    const photo = await upload(taylor);
    const photos = [
      { kind: 'new', id: photo.id, url: photo.url, alt: null, decorative: true, credit: null },
    ];
    const missing = await save(taylor, content({ mode: 'put-on', photos }));
    expect(problemsOf(missing)).toEqual(['photos.0.credit:PHOTO_CREDIT_REQUIRED']);
    const version = await tabVersion('THAI');
    const result = await save(
      taylor,
      content({
        mode: 'put-on',
        cuisine: 'THAI',
        photos: [
          {
            ...photos[0],
            credit: {
              ...credit,
              source: 'OWN',
              author: 'anyone',
              authorUrl: null,
              originalUrl: null,
            },
          },
        ],
      }),
    );
    made.push(String(result.dishId));
    expect(result).toMatchObject({ outcome: 'done', state: 'on', onMenu: true });
    expect((result.events as { kind: string }[]).map((e) => e.kind)).toEqual([
      'created',
      'photo-added',
      'put-on',
    ]);
    expect(result.undoEventId).toBeTruthy();
    expect(await tabVersion('THAI')).toBe(version + 1);
    const row = await dishRow(String(result.dishId));
    const last = await migrator.menuItem.aggregate({
      where: { cuisine: 'THAI', onMenu: true, id: { not: row.id } },
      _max: { position: true },
    });
    expect(row.position).toBe((last._max.position ?? 0) + 1024);
    expect(row.images).toEqual([photo.url]);
    const stored = await migrator.menuItemPhoto.findFirstOrThrow({ where: { menuItemId: row.id } });
    expect([stored.creditSource, stored.creditAuthor, stored.madeAs]).toEqual([
      'OWN',
      'Foodz',
      'CUTOUT',
    ]);
  });

  it('refuses a price on a dish that has been on the menu, and a stale version', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    const body = {
      ...content(),
      dishId: id,
      newId: undefined,
      mode: 'save',
      expectedVersion: 1,
      title: dish.title,
      slug: dish.slug,
    };
    expect((await save(taylor, body)).outcome).toBe('price-not-allowed');
    expect((await save(daniel, body)).outcome).toBe('field-not-allowed');
    const noPrice = { ...body, priceCents: null };
    expect((await save(taylor, { ...noPrice, expectedVersion: 7 })).outcome).toBe('stale');
    expect((await save(taylor, { ...noPrice, mode: 'draft' })).outcome).toBe('state');
    const saved = await save(taylor, {
      ...noPrice,
      description: 'A new description for the dish on the menu.',
    });
    expect(saved).toMatchObject({ outcome: 'done', version: 2, state: 'on' });
    const event = await migrator.menuItemEvent.findFirstOrThrow({
      where: { menuItemId: id, kind: 'saved' },
    });
    expect(Object.keys(event.changes as object)).toEqual(['description']);
    expect((await dishRow(id)).priceCents).toBe(1299);
  });

  it('keeps an old address of a dish on the menu, and lets it take that address back', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    const base = {
      ...content(),
      dishId: id,
      newId: undefined,
      mode: 'save',
      priceCents: null,
      title: dish.title,
    };
    const moved = await save(taylor, {
      ...base,
      key: uuid(),
      expectedVersion: 1,
      slug: `${String(dish.slug)}-new`,
    });
    expect((moved.events as { kind: string }[]).map((e) => e.kind)).toEqual([
      'saved',
      'address-changed',
    ]);
    expect(
      await migrator.menuItemOldSlug.findMany({
        where: { menuItemId: id },
        select: { slug: true },
      }),
    ).toEqual([{ slug: dish.slug }]);
    const other = await save(taylor, content({ slug: dish.slug }));
    expect(problemsOf(other)).toEqual(['slug:SLUG_WAS_USED']);
    expect(
      await save(taylor, { ...base, key: uuid(), expectedVersion: 2, slug: dish.slug }),
    ).toMatchObject({ outcome: 'done' });
    expect(
      (
        await migrator.menuItemOldSlug.findMany({
          where: { menuItemId: id },
          select: { slug: true },
        })
      ).map((r) => r.slug),
    ).toEqual([`${String(dish.slug)}-new`]);
  });

  it('moves a dish on the menu that changes category to the end of its new tab', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const [korean, vietnamese] = [await tabVersion('KOREAN'), await tabVersion('VIETNAMESE')];
    const result = await save(taylor, {
      ...content(),
      dishId: dish.dishId,
      newId: undefined,
      mode: 'save',
      expectedVersion: 1,
      priceCents: null,
      title: dish.title,
      slug: dish.slug,
      cuisine: 'VIETNAMESE',
    });
    expect(result.outcome).toBe('done');
    expect([await tabVersion('KOREAN'), await tabVersion('VIETNAMESE')]).toEqual([
      korean + 1,
      vietnamese + 1,
    ]);
  });

  it('removes a photo left out of the list, and Undo puts it back in its place', async () => {
    const [a, b] = [await upload(taylor), await upload(taylor)];
    const dish = await created(taylor, {
      photos: [
        { kind: 'new', id: a.id, url: a.url, alt: null, decorative: true, credit: null },
        { kind: 'new', id: b.id, url: b.url, alt: 'Second photo', decorative: false, credit: null },
      ],
    });
    const id = String(dish.dishId);
    const photos = await migrator.menuItemPhoto.findMany({
      where: { menuItemId: id },
      orderBy: { position: 'asc' },
    });
    const result = await save(taylor, {
      ...content(),
      dishId: id,
      newId: undefined,
      expectedVersion: 1,
      title: dish.title,
      slug: dish.slug,
      photos: [{ kind: 'keep', id: photos[1]!.id, alt: null, decorative: true, credit: null }],
    });
    expect(result).toMatchObject({ outcome: 'done', version: 2 });
    expect((result.events as { kind: string }[]).map((e) => e.kind)).toEqual([
      'saved',
      'photo-removed',
      'photo-cover',
    ]);
    expect((await dishRow(id)).images).toEqual([b.url]);
    expect((await undo(daniel, String(result.undoEventId))).outcome).toBe('not-yours');
    const undone = await undo(taylor, String(result.undoEventId));
    expect(undone).toMatchObject({ outcome: 'done', step: 'photo-removed', version: 3 });
    expect((await dishRow(id)).images).toEqual([a.url, b.url]);
    expect((await undo(taylor, String(result.undoEventId))).outcome).toBe('replayed');
  });
});

describe('app_duplicate_dish (§4.3)', () => {
  it('copies a dish as a draft with its photos, taking the first free name', async () => {
    const a = await upload(taylor);
    const source = await created(taylor, {
      photos: [
        { kind: 'new', id: a.id, url: a.url, alt: null, decorative: true, credit: { ...credit } },
      ],
    });
    const titles = [`Copy of ${String(source.title)}`, `Copy of ${String(source.title)} 2`];
    const slugs = [`copy-of-${String(source.slug)}`, `copy-of-${String(source.slug)}-2`];
    const key = uuid();
    const first = await duplicate(taylor, String(source.dishId), titles, slugs, key);
    made.push(String(first.dishId));
    expect(first).toMatchObject({
      outcome: 'done',
      state: 'draft',
      title: titles[0],
      slug: slugs[0],
    });
    expect((await duplicate(taylor, String(source.dishId), titles, slugs, key)).outcome).toBe(
      'replayed',
    );
    const second = await duplicate(taylor, String(source.dishId), titles, slugs);
    made.push(String(second.dishId));
    expect(second).toMatchObject({ title: titles[1], slug: slugs[1] });
    const copy = await migrator.menuItemPhoto.findFirstOrThrow({
      where: { menuItemId: String(first.dishId) },
    });
    expect([copy.uploadId, copy.creditAuthor]).toEqual([a.id, 'Jane Doe']);
    expect(
      (await duplicate(taylor, String(source.dishId), [titles[0]!], [slugs[0]!])).outcome,
    ).toBe('invalid');
  });
});

describe('app_change_dish_price (§4.4)', () => {
  it('changes the price of a dish on the menu, asking a code for a cut', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    const draft = await created(taylor);
    expect((await price(daniel, String(draft.dishId), 1299, 1399, null)).outcome).toBe('state');
    expect((await price(daniel, id, 1199, 1399, null)).outcome).toBe('changed');
    expect((await price(daniel, id, 1299, 1299, null)).problems).toEqual([
      { field: 'priceCents', code: 'PRICE_OUT_OF_RANGE', why: 'same' },
    ]);
    expect((await price(daniel, id, 1299, 1099, null)).outcome).toBe('step-up');
    const key = uuid();
    const cut = await price(daniel, id, 1299, 1099, 'entered', key);
    expect(cut).toMatchObject({
      outcome: 'done',
      priceCents: 1099,
      fromPriceCents: 1299,
      version: 1,
    });
    expect((await price(daniel, id, 1299, 1099, 'entered', key)).outcome).toBe('replayed');
    const event = await migrator.menuItemEvent.findFirstOrThrow({
      where: { menuItemId: id, kind: 'price-changed' },
    });
    expect([event.stepUp, event.changes]).toEqual(['entered', { from: 1299, to: 1099 }]);
    const rise = await price(daniel, id, 1099, 1199, 'entered');
    expect(rise.outcome).toBe('done');
    expect((await undo(daniel, String(cut.eventId))).outcome).toBe('changed');
    expect((await undo(daniel, String(rise.eventId))).outcome).toBe('done');
    expect((await dishRow(id)).priceCents).toBe(1099);
  });

  it('ends the Undo window on time', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const result = await call(
      daniel,
      (ctx) =>
        db(ctx)
          .$queryRaw`SELECT app_change_dish_price(${String(dish.dishId)}::uuid, 1299, 1399, NULL, ${uuid()}::uuid, 1) AS r`,
    );
    await untilUndoEnds(migrator, String(result.eventId));
    expect((await undo(daniel, String(result.eventId))).outcome).toBe('window-over');
  });
});

describe('app_dish_state (§4.5)', () => {
  it('puts a draft on only when it is ready', async () => {
    const a = await upload(taylor);
    const dish = await created(taylor, {
      photos: [{ kind: 'new', id: a.id, url: a.url, alt: null, decorative: true, credit: null }],
    });
    const id = String(dish.dishId);
    expect(await state(taylor, id, 'put-on')).toEqual({
      outcome: 'not-ready',
      missing: [{ field: 'photos.0.credit', why: 'credit', position: 1 }],
    });
    expect((await state(taylor, id, 'hide')).outcome).toBe('state');
    expect((await state(taylor, id, 'put-back')).outcome).toBe('state');
  });

  it('puts on, and Undo returns a draft unless something came to depend on it', async () => {
    const dish = await created(taylor);
    const id = String(dish.dishId);
    const on = await state(taylor, id, 'put-on');
    expect(on).toMatchObject({ outcome: 'done', state: 'on', was: 'draft' });
    expect((await undo(taylor, String(on.eventId))).result).toBe('draft');
    const again = await state(taylor, id, 'put-on');
    await migrator.favorite.create({ data: { userId: userOf(mila), menuItemId: id } });
    expect((await undo(taylor, String(again.eventId))).result).toBe('hidden');
  });

  it('hides, asking about card orders waiting for payment', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    const number = await fixtureOrderNumber(migrator, 10_000_000);
    const unpaid = await migrator.order.create({
      data: {
        number,
        userId: userOf(mila),
        status: 'PENDING_PAYMENT',
        paymentMethod: 'CARD',
        contactName: 'Maya Lopez',
        contactPhone: '+16175550142',
        addressText: '12 Peterborough Street, Boston, MA 02215',
        addressLine1: '12 Peterborough Street',
        addressCity: 'Boston, MA 02215',
        addressLat: 42.346712,
        addressLng: -71.097234,
        distanceKm: 4.3,
        subtotalCents: 1299,
        deliveryFeeCents: 414,
        taxCents: 91,
        totalCents: 1804,
        items: {
          create: [
            {
              menuItemId: id,
              title: String(dish.title),
              unitPriceCents: 1299,
              quantity: 1,
              flavors: [],
            },
          ],
        },
      },
      select: { id: true },
    });
    expect(await state(taylor, id, 'hide')).toEqual({
      outcome: 'impact-changed',
      unpaidOrders: [{ id: unpaid.id, number }],
      leftOrders: [],
    });
    expect((await state(taylor, id, 'hide', { expectedUnpaidOrderIds: [unpaid.id] })).outcome).toBe(
      'answer-needed',
    );
    const hidden = await state(taylor, id, 'hide', {
      expectedUnpaidOrderIds: [unpaid.id],
      kitchenCanMake: false,
      reason: 'Out of short rib',
    });
    expect(hidden).toMatchObject({ outcome: 'done', state: 'hidden', kitchenCanMake: false });
    const event = await migrator.menuItemEvent.findUniqueOrThrow({
      where: { id: String(hidden.eventId) },
    });
    expect(event.changes).toMatchObject({
      reason: 'Out of short rib',
      cancelledOrders: [{ id: unpaid.id, number }],
    });
    const row = await dishRow(id);
    expect([row.onMenu, row.hiddenReason, row.onMenuSince]).toEqual([
      false,
      'Out of short rib',
      null,
    ]);
    const customer = await runAs(mila, (ctx) =>
      db(ctx).menuItem.count({ where: { id, onMenu: true } }),
    );
    expect(customer).toBe(0);
    const back = await undo(taylor, String(hidden.eventId));
    expect(back).toMatchObject({ outcome: 'done', result: 'on' });
  });

  it('asks before putting back a dish sold out since before today', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    const hidden = await state(taylor, id, 'hide');
    expect(hidden.outcome).toBe('done');
    const yesterday = new Date(Date.now() - 86_400_000);
    await migrator.menuItem.update({
      where: { id },
      data: { isAvailable: false, soldOutAt: yesterday, soldOutById: userOf(alex) },
    });
    const today = new Date(Date.now() - 3_600_000).toISOString();
    const asked = await state(taylor, id, 'put-back', { todayOpensAt: today });
    expect(asked).toMatchObject({
      outcome: 'sold-out-confirm',
      soldOutAt: yesterday.toISOString(),
      byId: userOf(alex),
    });
    const back = await state(taylor, id, 'put-back', { todayOpensAt: today, keepSoldOut: true });
    expect(back).toMatchObject({ outcome: 'done', state: 'on' });
    expect((await dishRow(id)).isAvailable).toBe(false);
    const event = await migrator.menuItemEvent.findUniqueOrThrow({
      where: { id: String(back.eventId) },
    });
    expect(event.changes).toEqual({ keptSoldOut: true });
    expect((await undo(taylor, String(back.eventId))).result).toBe('hidden');
  });

  it('keeps at most 6 specials on the menu', async () => {
    const specials = await migrator.menuItem.count({ where: { onMenu: true, isSpecial: true } });
    for (let i = specials; i < 6; i += 1)
      await created(taylor, { mode: 'put-on', isSpecial: true });
    const one = await created(taylor, { isSpecial: true });
    expect(await state(taylor, String(one.dishId), 'put-on')).toMatchObject({
      outcome: 'not-ready',
      missing: [{ field: 'isSpecial', why: 'specials' }],
    });
    expect(problemsOf(await save(taylor, content({ mode: 'put-on', isSpecial: true })))).toEqual([
      'isSpecial:TOO_MANY_SPECIALS',
    ]);
    await migrator.menuItem.updateMany({ where: { id: { in: made } }, data: { isSpecial: false } });
  });
});

describe('app_delete_dish (§4.6)', () => {
  it('keeps a dish that was ordered or that a live campaign features', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    expect((await remove(daniel, id, 9)).outcome).toBe('stale');
    const campaign = await migrator.campaign.create({
      data: {
        placement: 'HOME_CAROUSEL',
        title: `Korean BBQ weekend ${TAG}`,
        startsAt: new Date(Date.now() - 3_600_000),
        endsAt: new Date(Date.now() + 3_600_000),
        publishedAt: new Date(),
        menuItems: { connect: [{ id }] },
      },
      select: { id: true },
    });
    const refused = await remove(daniel, id, 1);
    expect(refused).toMatchObject({
      outcome: 'in-campaign',
      campaigns: [{ id: campaign.id, status: 'live' }],
    });
    await migrator.campaign.update({
      where: { id: campaign.id },
      data: { endedEarlyAt: new Date() },
    });
    const version = await tabVersion('KOREAN');
    const done = await remove(daniel, id, 1);
    expect(done).toMatchObject({
      outcome: 'done',
      wasOnMenu: true,
      campaignsTouched: [{ id: campaign.id, status: 'ended' }],
    });
    expect(await tabVersion('KOREAN')).toBe(version + 1);
    expect(await migrator.menuItem.count({ where: { id } })).toBe(0);
    await migrator.campaign.delete({ where: { id: campaign.id } }).catch(() => undefined);
  });

  it('answers how often an ordered dish was ordered', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    await migrator.order.create({
      data: {
        number: await fixtureOrderNumber(migrator, 10_000_000),
        userId: userOf(mila),
        status: 'DELIVERED',
        paymentMethod: 'CASH',
        contactName: 'Maya Lopez',
        contactPhone: '+16175550142',
        addressText: '12 Peterborough Street, Boston, MA 02215',
        addressLine1: '12 Peterborough Street',
        addressCity: 'Boston, MA 02215',
        addressLat: 42.346712,
        addressLng: -71.097234,
        distanceKm: 4.3,
        subtotalCents: 1299,
        deliveryFeeCents: 414,
        taxCents: 91,
        totalCents: 1804,
        items: {
          create: [{ menuItemId: id, title: 'x', unitPriceCents: 1299, quantity: 1, flavors: [] }],
        },
      },
    });
    expect(await remove(daniel, id, 1)).toEqual({ outcome: 'was-ordered', count: 1 });
  });
});

describe('app_save_menu_order (§4.7)', () => {
  it('saves a tab order once, refuses a stale one, and Undo restores it', async () => {
    await created(taylor, { mode: 'put-on', cuisine: 'THAI' });
    const ids = (
      await migrator.menuItem.findMany({
        where: { cuisine: 'THAI', onMenu: true },
        orderBy: [{ position: 'asc' }, { title: 'asc' }],
        select: { id: true, position: true },
      })
    ).map((row) => row.id);
    const before = await migrator.menuItem.findMany({
      where: { id: { in: ids } },
      select: { id: true, position: true },
    });
    const version = await tabVersion('THAI');
    expect((await order(taylor, 'THAI', ids.slice(1), version)).outcome).toBe('invalid');
    expect((await order(taylor, 'THAI', ids, version - 1)).outcome).toBe('stale-order');
    const reversed = ids.toReversed();
    const key = uuid();
    const saved = await order(taylor, 'THAI', reversed, version, key);
    expect(saved).toMatchObject({ outcome: 'done', orderVersion: version + 1 });
    expect((await order(taylor, 'THAI', reversed, version, key)).outcome).toBe('replayed');
    const now = await migrator.menuItem.findMany({
      where: { id: { in: ids } },
      orderBy: { position: 'asc' },
      select: { id: true },
    });
    expect(now.map((row) => row.id)).toEqual(reversed);
    const undone = await undo(taylor, String(saved.eventId));
    expect(undone).toMatchObject({ outcome: 'done', step: 'moved', orderVersion: version + 2 });
    const after = await migrator.menuItem.findMany({
      where: { id: { in: ids } },
      select: { id: true, position: true },
    });
    expect(after.toSorted((x, y) => x.id.localeCompare(y.id))).toEqual(
      before.toSorted((x, y) => x.id.localeCompare(y.id)),
    );
  });
});

/** Marks the dish the way the menu admin's path does: the app role, its source and window. */
const switchTo = (who: Actor, id: string, available: boolean) =>
  runAs(who, async (ctx) => {
    await db(ctx).$queryRaw`SELECT set_config('foodz.availability_from', 'menu-admin', true),
      set_config('foodz.undo_seconds', '10', true)`;
    await db(ctx).menuItem.updateMany({
      where: { id },
      data: available
        ? { isAvailable: true, soldOutAt: null, soldOutById: null }
        : { isAvailable: false, soldOutAt: new Date(), soldOutById: userOf(who) },
    });
  });
const lastEvent = (id: string, kind: string) =>
  migrator.menuItemEvent.findFirstOrThrow({
    where: { menuItemId: id, kind },
    orderBy: [{ at: 'desc' }, { seq: 'desc' }],
  });

describe('the switch from the menu admin (§4.8)', () => {
  it('records who marked it, and Undo flips it back with an undone row only', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    await switchTo(daniel, id, false);
    const soldOut = await lastEvent(id, 'sold-out');
    expect(soldOut).toMatchObject({ source: 'menu-admin', actorId: userOf(daniel) });
    expect(soldOut.undoUntil).not.toBeNull();
    expect(soldOut.changes).toMatchObject({ soldOutBy: userOf(daniel) });

    expect((await undo(taylor, soldOut.id)).outcome).toBe('not-yours');
    const undone = await undo(daniel, soldOut.id);
    expect(undone).toMatchObject({ outcome: 'done', step: 'sold-out' });
    const row = await dishRow(id);
    expect([row.isAvailable, row.soldOutAt, row.soldOutById]).toEqual([true, null, null]);
    expect(await migrator.menuItemEvent.count({ where: { menuItemId: id, kind: 'back-on' } })).toBe(
      0,
    );
    expect(await migrator.menuItemEvent.count({ where: { undoOf: soldOut.id } })).toBe(1);
    expect((await undo(daniel, soldOut.id)).outcome).toBe('replayed');
  });

  it('puts back the first mark when back on is undone, and refuses after the kitchen moved', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    const markedAt = new Date(Date.now() - 3_600_000);
    await migrator.menuItem.update({
      where: { id },
      data: { isAvailable: false, soldOutAt: markedAt, soldOutById: userOf(alex) },
    });
    await switchTo(daniel, id, true);
    const backOn = await lastEvent(id, 'back-on');
    expect(backOn.changes).toMatchObject({
      soldOutAt: markedAt.toISOString(),
      soldOutBy: userOf(alex),
    });
    expect((await undo(daniel, backOn.id)).outcome).toBe('done');
    const row = await dishRow(id);
    expect([row.isAvailable, row.soldOutAt?.toISOString(), row.soldOutById]).toEqual([
      false,
      markedAt.toISOString(),
      userOf(alex),
    ]);

    await switchTo(daniel, id, true);
    const again = await lastEvent(id, 'back-on');
    // The kitchen marks it sold out again from the board before the Undo.
    await runAs(alex, (ctx) =>
      db(ctx).menuItem.updateMany({
        where: { id },
        data: { isAvailable: false, soldOutAt: new Date(), soldOutById: userOf(alex) },
      }),
    );
    const board = await lastEvent(id, 'sold-out');
    expect([board.source, board.undoUntil]).toEqual(['board', null]);
    expect((await undo(daniel, again.id)).outcome).toBe('changed');
    expect((await undo(alex, board.id)).outcome).toBe('not-allowed');
  });
});

describe('Undo of a hide and a first put on (§4.9)', () => {
  it('puts a hidden dish back only when it is ready, as put back does', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    const hidden = await state(taylor, id, 'hide');
    expect(hidden.outcome).toBe('done');
    // A photo without a credit can be saved on a hidden dish; it can't go on the menu so.
    const a = await upload(taylor);
    const saved = await save(taylor, {
      ...content(),
      dishId: id,
      newId: undefined,
      mode: 'save',
      expectedVersion: 1,
      title: dish.title,
      slug: dish.slug,
      priceCents: null,
      photos: [{ kind: 'new', id: a.id, url: a.url, alt: null, decorative: true, credit: null }],
    });
    expect(saved.outcome).toBe('done');
    expect(await undo(taylor, String(hidden.eventId))).toEqual({
      outcome: 'not-ready',
      step: 'hidden',
      missing: [{ field: 'photos.0.credit', why: 'credit', position: 1 }],
    });
    expect((await dishRow(id)).onMenu).toBe(false);
  });

  it('keeps at most 6 specials when a hide is undone', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    await migrator.menuItem.update({ where: { id }, data: { isSpecial: true } });
    const hidden = await state(taylor, id, 'hide');
    expect(hidden.outcome).toBe('done');
    // Another special takes the place the hide freed.
    const specials = await migrator.menuItem.count({ where: { onMenu: true, isSpecial: true } });
    for (let i = specials; i < 6; i += 1)
      await created(taylor, { mode: 'put-on', isSpecial: true });
    expect(await undo(taylor, String(hidden.eventId))).toEqual({
      outcome: 'not-ready',
      step: 'hidden',
      missing: [{ field: 'isSpecial', why: 'specials' }],
    });
    expect((await dishRow(id)).onMenu).toBe(false);
    await migrator.menuItem.updateMany({ where: { id: { in: made } }, data: { isSpecial: false } });
  });

  it('hides a first put on instead of making it a draft once a campaign features it', async () => {
    const dish = await created(taylor);
    const id = String(dish.dishId);
    const on = await state(taylor, id, 'put-on');
    const campaign = await migrator.campaign.create({
      data: {
        placement: 'HOME_CAROUSEL',
        title: `Featured meanwhile ${TAG}`,
        menuItems: { connect: [{ id }] },
      },
      select: { id: true },
    });
    try {
      expect((await undo(taylor, String(on.eventId))).result).toBe('hidden');
      const row = await dishRow(id);
      expect([row.onMenu, row.publishedAt === null]).toEqual([false, false]);
    } finally {
      await migrator.campaign.delete({ where: { id: campaign.id } });
    }
  });

  it("checks each step's own permission: the price and the kitchen's switch are the admin's", async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    const raised = await price(daniel, id, 1299, 1399, null);
    expect(raised.outcome).toBe('done');
    // The same person, a content editor by the time they press Undo.
    const demoted = as(userOf(daniel), 'content_editor');
    expect((await undo(demoted, String(raised.eventId))).outcome).toBe('price-not-allowed');
    expect((await dishRow(id)).priceCents).toBe(1399);
    await switchTo(daniel, id, false);
    const soldOut = await lastEvent(id, 'sold-out');
    expect((await undo(demoted, soldOut.id)).outcome).toBe('not-allowed');
    expect((await dishRow(id)).isAvailable).toBe(false);
    expect((await undo(daniel, soldOut.id)).outcome).toBe('done');
  });
});

describe('staff reads', () => {
  it('counts orders and favorites for staff only', async () => {
    const dish = await created(taylor, { mode: 'put-on' });
    const id = String(dish.dishId);
    await migrator.favorite.create({ data: { userId: userOf(mila), menuItemId: id } });
    const staff = await runAs(
      taylor,
      (ctx) =>
        db(ctx).$queryRaw<
          { ordered: number; favorites: number }[]
        >`SELECT ordered, favorites FROM app_dish_counts(${[id]}::uuid[])`,
    );
    expect(staff).toEqual([{ ordered: 0, favorites: 1 }]);
    const customer = await runAs(
      mila,
      (ctx) => db(ctx).$queryRaw<{ id: string }[]>`SELECT id FROM app_dish_counts(${[id]}::uuid[])`,
    );
    expect(customer).toEqual([]);
    const facts = await call(
      taylor,
      (ctx) => db(ctx).$queryRaw`SELECT app_dish_facts(${id}::uuid) AS r`,
    );
    expect(facts).toMatchObject({
      ordered: 0,
      favorites: 1,
      priceWords: '$12.99',
      unpaidOrders: [],
    });
    expect(
      await call(mila, (ctx) => db(ctx).$queryRaw`SELECT app_dish_facts(${id}::uuid) AS r`),
    ).toBeNull();
  });
});

describe('a key belongs to one person and one dish (§4)', () => {
  it("answers someone else's key, or a key sent again for another dish, as used", async () => {
    const other = await person('admin');
    const p = content();
    const first = await save(taylor, p);
    made.push(String(first.dishId));
    expect((await save(daniel, { ...p, newId: uuid() })).outcome).toBe('key-used');
    expect((await save(taylor, { ...p, newId: uuid() })).outcome).toBe('replayed');

    const [a, b] = [await created(taylor), await created(taylor)];
    const [aId, bId] = [String(a.dishId), String(b.dishId)];
    const onKey = uuid();
    expect((await state(taylor, aId, 'put-on', {}, onKey)).outcome).toBe('done');
    expect((await state(daniel, aId, 'put-on', {}, onKey)).outcome).toBe('key-used');
    expect((await state(taylor, bId, 'put-on', {}, onKey)).outcome).toBe('key-used');
    expect((await state(taylor, aId, 'put-on', {}, onKey)).outcome).toBe('replayed');

    const priceKey = uuid();
    expect((await price(daniel, aId, 1299, 1399, null, priceKey)).outcome).toBe('done');
    expect((await price(other, aId, 1399, 1499, null, priceKey)).outcome).toBe('key-used');
    expect((await price(daniel, bId, 1299, 1399, null, priceKey)).outcome).toBe('key-used');
    expect((await price(daniel, aId, 1299, 1399, null, priceKey)).outcome).toBe('replayed');

    const copyKey = uuid();
    const copy = await duplicate(taylor, aId, [`Copy ${TAG} key`], [`copy-${TAG}-key`], copyKey);
    expect(copy.outcome).toBe('done');
    made.push(String(copy.dishId));
    const again = [`Copy ${TAG} key 2`];
    const againSlugs = [`copy-${TAG}-key-2`];
    expect((await duplicate(daniel, aId, again, againSlugs, copyKey)).outcome).toBe('key-used');
    expect((await duplicate(taylor, bId, again, againSlugs, copyKey)).outcome).toBe('key-used');
    expect((await duplicate(taylor, aId, again, againSlugs, copyKey)).outcome).toBe('replayed');

    await created(taylor, { mode: 'put-on', cuisine: 'THAI' });
    const ids = (
      await migrator.menuItem.findMany({
        where: { cuisine: 'THAI', onMenu: true },
        orderBy: [{ position: 'asc' }, { title: 'asc' }],
        select: { id: true },
      })
    ).map((row) => row.id);
    const version = await tabVersion('THAI');
    const orderKey = uuid();
    const moved = await order(taylor, 'THAI', ids.toReversed(), version, orderKey);
    expect(moved.outcome).toBe('done');
    try {
      expect((await order(daniel, 'THAI', ids, version + 1, orderKey)).outcome).toBe('key-used');
      expect((await order(taylor, 'KOREAN', [], 1, orderKey)).outcome).toBe('key-used');
      expect((await order(taylor, 'THAI', ids.toReversed(), version, orderKey)).outcome).toBe(
        'replayed',
      );
    } finally {
      expect((await undo(taylor, String(moved.eventId))).outcome).toBe('done');
    }
  });
});

describe('app_photo_url_ok (§1.3)', () => {
  it('takes a site path, https, or plain http on a loopback address only', async () => {
    const urls = [
      '/images/menu/kimchi.webp',
      'https://files.test/foodz-public/menu-image/a.webp',
      'http://127.0.0.2:9000/foodz-public/menu-image/a.webp',
      'http://localhost:9000/foodz-public/menu-image/a.webp',
      'http://files.test/foodz-public/menu-image/a.webp',
      'http://127.0.0.1.files.test/a.webp',
      '//files.test/a.webp',
      'javascript:alert(1)',
    ];
    const rows = await migrator.$queryRaw<{ url: string; ok: boolean }[]>`
      SELECT u AS url, app_photo_url_ok(u) AS ok FROM unnest(${urls}::text[]) AS u`;
    expect(rows.map((row) => row.ok)).toEqual([true, true, true, true, false, false, false, false]);
  });
});

const resave = (
  dish: { id: string; title: unknown; slug: unknown; photoId: string },
  photoCredit: unknown,
  extra: Record<string, unknown> = {},
) =>
  save(taylor, {
    ...content(extra),
    dishId: dish.id,
    newId: undefined,
    expectedVersion: 1,
    title: dish.title,
    slug: dish.slug,
    photos: [{ kind: 'keep', id: dish.photoId, alt: null, decorative: true, credit: photoCredit }],
  });

const creditOf = (photoId: string) =>
  migrator.menuItemPhoto.findUniqueOrThrow({
    where: { id: photoId },
    select: { creditSource: true, creditAuthor: true, creditOriginalUrl: true },
  });

describe('seeded photos and their credits (§1.3, §1.8)', () => {
  const bulgogi = seedPhotoCredits().find((entry) => entry.url === '/dishes/bulgogi.webp')!;

  /** A seeded photo on a new draft, as the seed writes one, with or without its credit. */
  async function seededDish(withCredit: boolean) {
    const dish = await created(taylor);
    const id = String(dish.dishId);
    const photo = await migrator.menuItemPhoto.create({
      data: {
        menuItemId: id,
        position: 1,
        url: bulgogi.url,
        madeAs: 'SEEDED',
        decorative: true,
        addedAt: new Date(),
        ...(withCredit && {
          creditSource: bulgogi.source,
          creditAuthor: bulgogi.author,
          creditAuthorUrl: bulgogi.authorUrl,
          creditOriginalUrl: bulgogi.originalUrl,
          creditTitle: bulgogi.title,
          creditLicense: bulgogi.license,
        }),
      },
      select: { id: true },
    });
    return { id, title: dish.title, slug: dish.slug, photoId: photo.id };
  }

  it("keeps a seeded photo's credit through a save, and refuses a new one with its own words", async () => {
    const dish = await seededDish(true);
    const kept = await resave(dish, null, {
      description: 'A dish whose seeded photo keeps its credit.',
    });
    expect(kept).toMatchObject({ outcome: 'done', version: 2 });
    expect(await creditOf(dish.photoId)).toEqual({
      creditSource: 'UNSPLASH',
      creditAuthor: 'Zhuojun Yu',
      creditOriginalUrl: bulgogi.originalUrl,
    });

    const refused = await save(taylor, {
      ...content(),
      dishId: dish.id,
      newId: undefined,
      expectedVersion: 2,
      title: dish.title,
      slug: dish.slug,
      photos: [{ kind: 'keep', id: dish.photoId, alt: null, decorative: true, credit }],
    });
    expect(refused.outcome).toBe('invalid');
    expect(refused.problems).toEqual([
      { field: 'photos.0.credit', code: 'FIELD_NOT_ALLOWED', why: 'seeded-credited' },
    ]);
  });

  it('refuses a credit on a seeded photo of unknown source, and never stores one as our own', async () => {
    const dish = await seededDish(false);
    const refused = await resave(dish, credit);
    expect(refused.problems).toEqual([
      { field: 'photos.0.credit', code: 'FIELD_NOT_ALLOWED', why: 'seeded' },
    ]);
    expect((await creditOf(dish.photoId)).creditSource).toBeNull();
    await expect(
      migrator.menuItemPhoto.update({
        where: { id: dish.photoId },
        data: { creditSource: 'OWN', creditAuthor: 'Foodz' },
      }),
    ).rejects.toThrow(/menu_item_photos_seeded_credit/);
  });
});

describe("a new photo comes from this site's storage (§1.3)", () => {
  it('refuses another host, or the right key at another address', async () => {
    const a = await upload(taylor);
    const key = a.url.slice(PUBLIC_URL.length + 1);
    const elsewhere = [
      `https://evil.example/anything/${key}`,
      `http://127.0.0.1:9/${key}`,
      `${PUBLIC_URL}/other/${key}`,
    ];
    const answers = await inTurn(elsewhere, (url) =>
      save(
        taylor,
        content({
          photos: [{ kind: 'new', id: a.id, url, alt: null, decorative: true, credit: null }],
        }),
      ),
    );
    expect(answers.map(problemsOf)).toEqual(elsewhere.map(() => ['photos.0:PHOTO_NOT_USABLE']));
    expect((await created(taylor, { photos: [newPhoto(a)] })).outcome).toBe('done');
  });

  it('takes plain http on this machine only outside production', async () => {
    const a = await upload(taylor);
    await migrator.$executeRaw`UPDATE app_settings SET value = 'production' WHERE name = 'deployment'`;
    try {
      expect(problemsOf(await save(taylor, content({ photos: [newPhoto(a)] })))).toEqual([
        'photos.0:PHOTO_NOT_USABLE',
      ]);
    } finally {
      await migrator.$executeRaw`UPDATE app_settings SET value = 'local' WHERE name = 'deployment'`;
    }
    expect((await created(taylor, { photos: [newPhoto(a)] })).outcome).toBe('done');
  });
});

describe('text the functions refuse (§2)', () => {
  it('refuses a name over 50 characters and a flavor outside 2 to 40', async () => {
    const result = await save(
      taylor,
      content({ title: `${'x'.repeat(45)} ${TAG}`, flavors: ['f'.repeat(41), 'a', 'Garlic'] }),
    );
    expect(result.outcome).toBe('invalid');
    expect(result.problems).toEqual([
      { field: 'title', code: 'FIELD_NOT_ALLOWED', why: 'length' },
      { field: 'flavors.0', code: 'FIELD_NOT_ALLOWED', why: 'length' },
      { field: 'flavors.1', code: 'FIELD_NOT_ALLOWED', why: 'length' },
    ]);
  });

  it('refuses control and direction characters in every text a person types', async () => {
    const a = await upload(taylor);
    const result = await save(
      taylor,
      content({
        title: `Kimchi \u202E ${TAG}`,
        description: 'A dish with a bell \u0007 in its description.',
        flavors: ['Garlic \u2066'],
        photos: [
          {
            kind: 'new',
            id: a.id,
            url: a.url,
            alt: 'A bowl \u202D of kimchi',
            decorative: false,
            credit: { ...credit, author: 'Jane \u0007 Doe', title: 'Kimchi \u2069' },
          },
        ],
      }),
    );
    expect(problemsOf(result)).toEqual([
      'title:FIELD_NOT_ALLOWED',
      'description:FIELD_NOT_ALLOWED',
      'flavors.0:FIELD_NOT_ALLOWED',
      'photos.0.alt:FIELD_NOT_ALLOWED',
      'photos.0.credit.author:FIELD_NOT_ALLOWED',
      'photos.0.credit.title:FIELD_NOT_ALLOWED',
    ]);
    expect((result.problems as Problem[]).every((problem) => problem.why === 'characters')).toBe(
      true,
    );
    const dish = await created(taylor, { mode: 'put-on' });
    expect(
      await state(taylor, String(dish.dishId), 'hide', { reason: 'Out \u202E today' }),
    ).toEqual({
      outcome: 'invalid',
      problems: [{ field: 'reason', code: 'FIELD_NOT_ALLOWED', why: 'characters' }],
    });
  });
});
