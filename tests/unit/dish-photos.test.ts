import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { menuItems } from '../../prisma/seeding/menu';
import { DISH_PHOTOS, dishPhotoPath, photoCredit } from '../../lib/dish-photos';

const PUBLIC = join(process.cwd(), 'public');
const REFERRAL = 'utm_source=foodz&utm_medium=referral';

describe('dish photos and their credits', () => {
  it('lists every photo in public/dishes exactly once, and nothing that is not there', () => {
    const files = readdirSync(join(PUBLIC, 'dishes')).map((file) => `/dishes/${file}`);
    const listed = DISH_PHOTOS.map((credit) => credit.src);

    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.toSorted()).toEqual(files.toSorted());
    for (const src of listed) expect(existsSync(join(PUBLIC, src))).toBe(true);
  });

  it('gives every seeded dish a credited photo', () => {
    const uncredited = menuItems
      .filter((item) => item.images.length !== 1 || !photoCredit(item.images[0]))
      .map((item) => item.slug);
    expect(menuItems.length).toBeGreaterThan(0);
    expect(uncredited).toEqual([]);
  });

  it('serves Korean BBQ on the samgyeopsal photo and knows no photo for an unknown dish', () => {
    expect(dishPhotoPath('korean-bbq')).toBe('/dishes/samgyeopsal.webp');
    expect(dishPhotoPath('bibimbap')).toBe('/dishes/bibimbap.webp');
    expect(dishPhotoPath('not-a-dish')).toBeNull();
    expect(photoCredit('/dishes/not-a-dish.webp')).toBeUndefined();
    expect(photoCredit(null)).toBeUndefined();
  });

  it('links only to https pages', () => {
    const urls = DISH_PHOTOS.flatMap((credit) =>
      [credit.photoUrl, credit.site.url, credit.license.url, credit.authorUrl].filter(
        (url): url is string => url !== null,
      ),
    );
    expect(urls.length).toBeGreaterThan(DISH_PHOTOS.length * 3);
    expect(urls.filter((url) => new URL(url).protocol !== 'https:')).toEqual([]);
  });

  it('credits Unsplash photos the way the Unsplash API guidelines ask', () => {
    const fromUnsplash = DISH_PHOTOS.filter((credit) => credit.site.name === 'Unsplash');
    expect(fromUnsplash).toHaveLength(18);
    for (const credit of fromUnsplash) {
      expect(credit.authorUrl).toMatch(/^https:\/\/unsplash\.com\/@[\w-]+\?/);
      expect(credit.authorUrl).toContain(REFERRAL);
      expect(credit.site.url).toContain(REFERRAL);
      expect(credit.photoUrl).toContain(REFERRAL);
    }
  });

  it('gives Creative Commons photos a title, an author and their licence', () => {
    const creativeCommons = DISH_PHOTOS.filter((credit) => credit.site.name !== 'Unsplash');
    expect(creativeCommons.map((credit) => credit.license.name).toSorted()).toEqual([
      'CC BY 2.0',
      'CC BY 2.0',
      'CC BY 2.0',
      'CC0 1.0',
      'CC0 1.0',
    ]);
    expect(
      creativeCommons.filter((credit) => !credit.title || !credit.author).map((c) => c.dish),
    ).toEqual([]);
    const attributionRequired = creativeCommons.filter((c) => c.license.name === 'CC BY 2.0');
    expect(attributionRequired.filter((credit) => !credit.authorUrl)).toEqual([]);
  });
});
