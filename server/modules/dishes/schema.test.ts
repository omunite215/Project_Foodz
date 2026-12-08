import { describe, expect, it } from 'vitest';
import {
  changeDishPriceInput,
  DISH_FIELD_ERRORS,
  dishContentInput,
  hideDishInput,
  photoCreditInput,
  saveDishInput,
  saveMenuOrderInput,
} from './schema';

const content = (over: Record<string, unknown> = {}) => ({
  title: 'Japchae',
  slug: 'japchae',
  description: 'Glass noodles stir-fried with vegetables and sesame.',
  cuisine: 'KOREAN',
  priceCents: 1299,
  prepMinutes: 15,
  flavors: [],
  tags: [],
  isSpecial: false,
  photos: [],
  ...over,
});

const newPhoto = (index: number) => ({
  kind: 'new',
  uploadId: `00000000-0000-4000-8000-00000000000${index}`,
  alt: '',
  decorative: true,
  credit: null,
});

const messages = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.success ? [] : (result.error?.issues.map((issue) => issue.message) ?? []);

describe('dishContentInput', () => {
  it('accepts a full dish', () => {
    expect(dishContentInput.safeParse(content()).success).toBe(true);
  });

  it.each([
    ['', DISH_FIELD_ERRORS.titleMissing],
    ['   ', DISH_FIELD_ERRORS.titleMissing],
    ['J', DISH_FIELD_ERRORS.titleShort],
    ['J'.repeat(51), DISH_FIELD_ERRORS.titleLong],
  ])('refuses the name %j', (title, word) => {
    expect(messages(dishContentInput.safeParse(content({ title })))).toEqual([word]);
  });

  it('accepts names of 2 and 50 characters, counted as characters', () => {
    expect(dishContentInput.safeParse(content({ title: 'Jo' })).success).toBe(true);
    expect(dishContentInput.safeParse(content({ title: 'ở'.repeat(50) })).success).toBe(true);
  });

  it('lowercases and trims the address', () => {
    const parsed = dishContentInput.parse(content({ slug: '  Pad-Thai ' }));
    expect(parsed.slug).toBe('pad-thai');
  });

  it('counts the description from 20 to 500 characters', () => {
    expect(dishContentInput.safeParse(content({ description: 'd'.repeat(20) })).success).toBe(true);
    expect(dishContentInput.safeParse(content({ description: 'd'.repeat(500) })).success).toBe(
      true,
    );
    expect(messages(dishContentInput.safeParse(content({ description: 'd'.repeat(19) })))).toEqual([
      DISH_FIELD_ERRORS.description,
    ]);
    expect(messages(dishContentInput.safeParse(content({ description: 'd'.repeat(501) })))).toEqual(
      [DISH_FIELD_ERRORS.descriptionLong],
    );
  });

  it.each([
    [49, false],
    [50, true],
    [20_000, true],
    [20_001, false],
    [12.5, false],
  ])('takes a price of %d cents: %s', (priceCents, ok) => {
    expect(dishContentInput.safeParse(content({ priceCents })).success).toBe(ok);
  });

  it.each([
    [4, false],
    [5, true],
    [90, true],
    [91, false],
  ])('takes a prep time of %d minutes: %s', (prepMinutes, ok) => {
    expect(dishContentInput.safeParse(content({ prepMinutes })).success).toBe(ok);
  });

  it('takes up to 8 flavors of 2 to 40 characters', () => {
    const eight = Array.from({ length: 8 }, (_, index) => `Flavor ${index}`);
    expect(dishContentInput.safeParse(content({ flavors: eight })).success).toBe(true);
    expect(
      messages(dishContentInput.safeParse(content({ flavors: [...eight, 'One more'] }))),
    ).toEqual([DISH_FIELD_ERRORS.flavorsMax]);
    expect(messages(dishContentInput.safeParse(content({ flavors: ['L'] })))).toEqual([
      DISH_FIELD_ERRORS.flavor,
    ]);
    expect(messages(dishContentInput.safeParse(content({ flavors: ['L'.repeat(41)] })))).toEqual([
      DISH_FIELD_ERRORS.flavor,
    ]);
  });

  it('takes up to 6 photos', () => {
    const six = Array.from({ length: 6 }, (_, index) => newPhoto(index));
    expect(dishContentInput.safeParse(content({ photos: six })).success).toBe(true);
    expect(
      messages(dishContentInput.safeParse(content({ photos: [...six, newPhoto(7)] }))),
    ).toEqual([DISH_FIELD_ERRORS.photosMax]);
  });

  it('refuses the kitchen switch with words instead of dropping it', () => {
    const result = dishContentInput.safeParse(content({ isAvailable: false }));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      path: ['isAvailable'],
      message: DISH_FIELD_ERRORS.notHere,
    });
  });

  it('refuses unknown fields', () => {
    expect(dishContentInput.safeParse(content({ version: 9 })).success).toBe(false);
    expect(dishContentInput.safeParse(content({ position: 1 })).success).toBe(false);
  });

  it('removes control and format characters from the name', () => {
    const rtl = String.fromCodePoint(0x20_2e);
    const bell = String.fromCodePoint(7);
    expect(dishContentInput.parse(content({ title: `Jap${rtl}chae${bell}` })).title).toBe(
      'Japchae',
    );
  });
});

const credit = (over: Record<string, unknown> = {}) => ({
  source: 'FLICKR',
  author: 'Ana Ruiz',
  authorUrl: '',
  originalUrl: 'https://www.flickr.com/photos/ana/1',
  title: 'Japchae',
  license: 'CC_BY_2_0',
  ...over,
});

describe('photoCreditInput', () => {
  it('reads a blank link as none', () => {
    expect(photoCreditInput.parse(credit()).authorUrl).toBeNull();
  });

  it.each([
    'http://flickr.com/a',
    'javascript:alert(1)',
    'https://user@flickr.com/a',
    '//flickr.com',
  ])('refuses the link %s', (originalUrl) => {
    expect(messages(photoCreditInput.safeParse(credit({ originalUrl })))).toEqual([
      DISH_FIELD_ERRORS.link,
    ]);
  });

  it('needs an author unless the photo is ours', () => {
    expect(messages(photoCreditInput.safeParse(credit({ author: '' })))).toEqual([
      DISH_FIELD_ERRORS.authorMissing,
    ]);
    expect(photoCreditInput.safeParse(credit({ source: 'OWN', author: '' })).success).toBe(true);
  });

  it('takes the refused licenses so the server can word the refusal', () => {
    expect(photoCreditInput.safeParse(credit({ license: 'CC_BY_NC' })).success).toBe(true);
    expect(photoCreditInput.safeParse(credit({ license: 'GPL' })).success).toBe(false);
  });
});

describe('saveDishInput', () => {
  const key = '00000000-0000-4000-8000-0000000000aa';
  const dishId = '00000000-0000-4000-8000-0000000000bb';

  it('saves a new dish as a draft or puts it on, never as a plain save', () => {
    expect(
      saveDishInput.safeParse({ idempotencyKey: key, mode: 'draft', content: content() }).success,
    ).toBe(true);
    expect(
      saveDishInput.safeParse({ idempotencyKey: key, mode: 'save', content: content() }).success,
    ).toBe(false);
  });

  it('needs a price for a new dish', () => {
    const result = saveDishInput.safeParse({
      idempotencyKey: key,
      mode: 'draft',
      content: content({ priceCents: undefined }),
    });
    expect(messages(result)).toEqual([DISH_FIELD_ERRORS.price]);
  });

  it('needs the version it read when editing', () => {
    expect(
      saveDishInput.safeParse({ dishId, idempotencyKey: key, mode: 'save', content: content() })
        .success,
    ).toBe(false);
    expect(
      saveDishInput.safeParse({
        dishId,
        expectedVersion: 3,
        idempotencyKey: key,
        mode: 'save',
        content: content({ priceCents: undefined }),
      }).success,
    ).toBe(true);
  });

  it('refuses the kitchen switch beside the content', () => {
    expect(
      saveDishInput.safeParse({
        idempotencyKey: key,
        mode: 'draft',
        content: content(),
        soldOutAt: '2026-12-08T12:00:00Z',
      }).success,
    ).toBe(false);
  });
});

describe('the quick actions', () => {
  const dishId = '00000000-0000-4000-8000-0000000000bb';
  const key = '00000000-0000-4000-8000-0000000000aa';

  it('takes a price inside the range only', () => {
    const base = { dishId, fromPriceCents: 1299, idempotencyKey: key };
    expect(changeDishPriceInput.safeParse({ ...base, priceCents: 1199 }).success).toBe(true);
    expect(changeDishPriceInput.safeParse({ ...base, priceCents: 49 }).success).toBe(false);
    expect(changeDishPriceInput.safeParse({ ...base, priceCents: 1199, extra: 1 }).success).toBe(
      false,
    );
  });

  it('keeps a hide reason to 200 characters', () => {
    const base = { dishId, kitchenCanMake: null, expectedUnpaidOrderIds: [], idempotencyKey: key };
    expect(hideDishInput.safeParse({ ...base, reason: 'r'.repeat(200) }).success).toBe(true);
    expect(messages(hideDishInput.safeParse({ ...base, reason: 'r'.repeat(201) }))).toEqual([
      DISH_FIELD_ERRORS.hideReasonLong,
    ]);
    expect(hideDishInput.parse(base).reason).toBeNull();
  });

  it('needs at least one dish in a tab order, and no more than the menu holds', () => {
    const base = { cuisine: 'THAI', expectedOrderVersion: 1, idempotencyKey: key };
    expect(saveMenuOrderInput.safeParse({ ...base, orderedIds: [] }).success).toBe(false);
    expect(saveMenuOrderInput.safeParse({ ...base, orderedIds: [dishId] }).success).toBe(true);
    expect(
      saveMenuOrderInput.safeParse({
        ...base,
        orderedIds: Array.from({ length: 101 }, () => dishId),
      }).success,
    ).toBe(false);
  });
});

// The action parses its input, then the service parses what the action hands it again (services
// are called directly too), so every input must accept its own parsed output.
describe('parsing twice', () => {
  const key = '00000000-0000-4000-8000-0000000000cc';

  it('reads blank photo lines as null, and takes those nulls again', () => {
    const once = saveDishInput.parse({
      idempotencyKey: key,
      mode: 'draft',
      content: content({
        title: '  Japchae  ',
        photos: [
          {
            ...newPhoto(1),
            alt: '   ',
            credit: credit({ source: 'OWN', author: '', originalUrl: '', title: ' ' }),
          },
        ],
      }),
    });
    expect(once.content.photos[0]).toMatchObject({
      alt: null,
      credit: { author: null, authorUrl: null, originalUrl: null, title: null },
    });
    expect(saveDishInput.parse(once)).toEqual(once);
  });

  it('keeps a hide without a reason the same', () => {
    const once = hideDishInput.parse({
      dishId: '00000000-0000-4000-8000-0000000000dd',
      reason: '  ',
      kitchenCanMake: null,
      expectedUnpaidOrderIds: [],
      idempotencyKey: key,
    });
    expect(once.reason).toBeNull();
    expect(hideDishInput.parse(once)).toEqual(once);
  });
});
