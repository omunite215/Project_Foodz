import { describe, expect, it } from 'vitest';
import {
  asksLicense,
  dishCountWords,
  failureWords,
  noMatchWords,
  parsePriceCents,
  photosCutWords,
  priceFieldText,
  problemParts,
  siteLicenseOf,
  soldOutAgeWords,
  tagWarning,
} from '@/lib/admin/menu-text';

describe('menu list words', () => {
  it('counts dishes', () => {
    expect(dishCountWords(0)).toBe('No dishes');
    expect(dishCountWords(1)).toBe('1 dish');
    expect(dishCountWords(1200)).toBe('1,200 dishes');
  });

  it('writes the problems line, leaving out what is fine', () => {
    expect(
      problemParts({ noPhoto: 5, noCredit: 19, oldSoldOut: 1, oldSoldOutDays: 4 }).map(
        (part) => part.words,
      ),
    ).toEqual([
      '5 dishes have no photo',
      '19 photos have no credit',
      '1 dish has been sold out for 4 days',
    ]);
    expect(
      problemParts({ noPhoto: 1, noCredit: 0, oldSoldOut: 2, oldSoldOutDays: 9 }).map((part) => [
        part.fix,
        part.words,
      ]),
    ).toEqual([
      ['no-photo', '1 dish has no photo'],
      ['old-sold-out', '2 dishes have been sold out since before today'],
    ]);
    expect(problemParts({ noPhoto: 0, noCredit: 0, oldSoldOut: 0, oldSoldOutDays: 0 })).toEqual([]);
  });

  it('says how long a dish has been sold out in days, then weeks', () => {
    expect(soldOutAgeWords(1)).toBe('1 day');
    expect(soldOutAgeWords(13)).toBe('13 days');
    expect(soldOutAgeWords(14)).toBe('2 weeks');
    expect(soldOutAgeWords(0)).toBe('1 day');
  });

  it('words an empty search', () => {
    expect(noMatchWords('pho')).toBe('No dish matches "pho".');
    expect(noMatchWords('')).toBe('No dishes match these filters.');
  });
});

describe('refusals', () => {
  it("prefers the server's own words", () => {
    expect(
      failureWords({ code: 'MENU_FULL', message: 'x', details: { words: 'The menu is full.' } }),
    ).toBe('The menu is full.');
  });

  it('gives the wait for a limit and hides internal errors', () => {
    expect(failureWords({ code: 'RATE_LIMITED', message: '', retryAfterSeconds: 30 })).toBe(
      'Too many requests. Try again in 30 seconds.',
    );
    expect(failureWords({ code: 'INTERNAL', message: 'stack trace' }, 'Try again.')).toBe(
      'Try again.',
    );
  });
});

describe('price field', () => {
  it('reads prices the way people type them', () => {
    expect(parsePriceCents('13.99')).toBe(1399);
    expect(parsePriceCents('$13.99')).toBe(1399);
    expect(parsePriceCents(' 13 ')).toBe(1300);
    expect(parsePriceCents('13.9')).toBe(1390);
    expect(parsePriceCents('13.')).toBe(1300);
  });

  it('refuses anything that is not a price', () => {
    expect(parsePriceCents('')).toBeNull();
    expect(parsePriceCents('abc')).toBeNull();
    expect(parsePriceCents('13.999')).toBeNull();
    expect(parsePriceCents('-5')).toBeNull();
    expect(parsePriceCents('1,000')).toBeNull();
  });

  it('shows cents back with two places', () => {
    expect(priceFieldText(1300)).toBe('13.00');
    expect(priceFieldText(50)).toBe('0.50');
  });
});

describe('dietary tag warning', () => {
  it('names the first word that does not fit a ticked tag', () => {
    expect(
      tagWarning('Glass noodles with beef and spinach.', { vegetarian: true, vegan: false }),
    ).toBe('The description mentions beef. Check Vegetarian is right.');
    expect(tagWarning('Rice with a fried egg.', { vegetarian: true, vegan: true })).toBe(
      'The description mentions egg. Check Vegan is right.',
    );
  });

  it('says nothing when no tag is ticked or nothing clashes', () => {
    expect(tagWarning('Pork belly.', { vegetarian: false, vegan: false })).toBeNull();
    expect(tagWarning('Tofu and greens.', { vegetarian: true, vegan: true })).toBeNull();
    expect(tagWarning('Eggplant stew.', { vegetarian: true, vegan: false })).toBeNull();
  });
});

describe('photo credits and limits', () => {
  it('asks for a license only where the site does not set one', () => {
    expect(asksLicense('FLICKR')).toBe(true);
    expect(asksLicense('UNSPLASH')).toBe(false);
    expect(asksLicense('')).toBe(false);
    expect(siteLicenseOf('PEXELS')).toBe('PEXELS');
    expect(siteLicenseOf('OWN')).toBeNull();
  });

  it('says how many photos fitted', () => {
    expect(photosCutWords(1)).toBe('You can add 1 more photo, so the first 1 was added.');
    expect(photosCutWords(2)).toBe('You can add 2 more photos, so the first 2 were added.');
  });
});
