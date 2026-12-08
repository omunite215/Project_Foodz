import { describe, expect, it } from 'vitest';
import { DISH_PHOTOS } from '@/lib/dish-photos';
import {
  CREDIT_SOURCES,
  creditLineOf,
  creditWords,
  parseCreditLink,
  USABLE_LICENSES,
} from '@/lib/photo-credit';
import { menuItems, seedPhotoCredits } from '../../prisma/seeding/menu';

/*
 * The seed's photo credits (F12.5 §1.8, Lead 1): each photo in the credit list is stored with the
 * credit it carries on the dish page, in the shape the database accepts.
 */

const credits = seedPhotoCredits();
const byUrl = new Map(credits.map((credit) => [credit.url, credit]));

/** The credit line's words for a seeded photo, as the dish page reads them. */
function words(url: string) {
  const credit = byUrl.get(url);
  const line = credit ? creditLineOf(credit, 'seeded') : null;
  return line ? creditWords(line) : null;
}

describe('the seed photo credits', () => {
  it('stores one credit per listed photo, in a shape the database takes', () => {
    expect(credits.map((credit) => credit.url)).toEqual(DISH_PHOTOS.map((photo) => photo.src));
    for (const credit of credits) {
      expect(CREDIT_SOURCES).toContain(credit.source);
      expect(credit.source).not.toBe('OWN');
      expect(USABLE_LICENSES).toContain(credit.license);
      expect(credit.author.length).toBeGreaterThan(0);
      expect(credit.author.length).toBeLessThanOrEqual(60);
      expect((credit.title ?? '').length).toBeLessThanOrEqual(100);
      expect(parseCreditLink(credit.originalUrl)).not.toBeNull();
      expect(credit.authorUrl === null || parseCreditLink(credit.authorUrl) !== null).toBe(true);
      // CC BY needs the original's title; the sites' own licenses go with their source.
      expect(credit.license !== 'CC_BY_2_0' || credit.title !== null).toBe(true);
      expect(credit.source !== 'UNSPLASH' || credit.license === 'UNSPLASH').toBe(true);
    }
  });

  it('reads back as the line the dish page shows', () => {
    expect(words('/dishes/bulgogi.webp')).toBe('Photo by Zhuojun Yu on Unsplash');
    expect(words('/dishes/jajangmyeon.webp')).toBe(
      '“Jajangmyeon @ Songsan @ Paris” by Guilhem Vellut, CC BY 2.0, cut out from the original',
    );
    expect(words('/dishes/gimbap.webp')).toBe(
      '“Gimbap (pixabay)” by changupn, CC0 1.0, cut out from the original',
    );
  });

  it('covers every photo the seed gives a dish', () => {
    for (const item of menuItems) {
      for (const url of item.images) expect(byUrl.has(url)).toBe(true);
    }
  });
});
