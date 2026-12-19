import { describe, expect, it } from 'vitest';
import {
  buildSave,
  type DishValues,
  EMPTY_DISH,
  newPhotoItem,
  photosInput,
  sameValues,
  withTitle,
} from '@/lib/admin/menu-form';

const REQUEST_ID = '0b7f3a4e-9a61-4c1e-8d3b-2f6a5c9e1d20';
const UPLOAD = '5c2d9e10-3b4a-4f6e-9c8d-7a1b2c3d4e5f';

const filled: DishValues = {
  ...EMPTY_DISH,
  title: 'Japchae',
  slug: 'japchae',
  description: 'Glass noodles with spinach, carrot, mushrooms and sesame.',
  cuisine: 'KOREAN',
  price: '13.99',
};

const options = {
  dishId: null,
  version: null,
  idempotencyKey: REQUEST_ID,
  mode: 'draft' as const,
  priceInForm: true,
};

describe('the dish form', () => {
  it('fills the address from the name until it is edited', () => {
    const named = withTitle(EMPTY_DISH, 'Mango Sticky Rice', true);
    expect(named.slug).toBe('mango-sticky-rice');
    const edited = withTitle({ ...named, slug: 'mango', slugEdited: true }, 'Mango rice', true);
    expect(edited.slug).toBe('mango');
    expect(withTitle({ ...filled, slugEdited: false }, 'Japchae deluxe', false).slug).toBe(
      'japchae',
    );
  });

  it('treats 13.9 and 13.90 as the same price', () => {
    expect(sameValues({ ...filled, price: '13.9' }, { ...filled, price: '13.90' })).toBe(true);
    expect(sameValues(filled, { ...filled, title: 'Bibimbap' })).toBe(false);
  });

  it('builds a new dish save with the price in cents', () => {
    const built = buildSave(filled, options);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.input).toMatchObject({
      idempotencyKey: REQUEST_ID,
      mode: 'draft',
      content: { title: 'Japchae', cuisine: 'KOREAN', priceCents: 1399, prepMinutes: 20 },
    });
    expect('dishId' in built.input).toBe(false);
  });

  it('sends the version with a saved dish and leaves out a locked price', () => {
    const built = buildSave(filled, {
      ...options,
      dishId: REQUEST_ID,
      version: 4,
      mode: 'save',
      priceInForm: false,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.input).toMatchObject({ dishId: REQUEST_ID, expectedVersion: 4 });
    expect('priceCents' in built.input.content).toBe(false);
  });

  it('names every problem in the form order', () => {
    const built = buildSave({ ...EMPTY_DISH, price: 'abc' }, options);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    const fields = built.problems.map((problem) => problem.field);
    expect(fields[0]).toBe('title');
    expect(fields).toContain('description');
    expect(fields).toContain('cuisine');
    expect(fields).toContain('price');
    expect(fields.indexOf('cuisine')).toBeLessThan(fields.indexOf('price'));
  });

  it('asks for a description on every photo but a decorative cover', () => {
    const cover = newPhotoItem({ key: 'a', uploadId: UPLOAD, url: null });
    const second = newPhotoItem({ key: 'b', uploadId: UPLOAD, url: null });
    const built = buildSave({ ...filled, photos: [cover, second] }, options);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.problems.map((problem) => problem.field)).toEqual(['photos.1.alt']);
  });

  it('sends no credit for a seeded photo and none for a blank one', () => {
    const seeded = {
      ...newPhotoItem({ key: 'a', uploadId: UPLOAD, url: null }),
      kind: 'keep' as const,
      photoId: REQUEST_ID,
      seeded: true,
      credit: null,
    };
    const blank = { ...newPhotoItem({ key: 'b', uploadId: UPLOAD, url: null }), alt: 'Close up' };
    const [first, next] = photosInput([seeded, blank]);
    expect(first).toMatchObject({
      kind: 'keep',
      photoId: REQUEST_ID,
      credit: null,
      decorative: true,
    });
    expect(next).toMatchObject({ kind: 'new', uploadId: UPLOAD, credit: null, decorative: false });
  });

  it('leaves out photos marked for removal', () => {
    const kept = newPhotoItem({ key: 'a', uploadId: UPLOAD, url: null });
    const removed = { ...newPhotoItem({ key: 'b', uploadId: UPLOAD, url: null }), removed: true };
    expect(photosInput([kept, removed])).toHaveLength(1);
  });
});
