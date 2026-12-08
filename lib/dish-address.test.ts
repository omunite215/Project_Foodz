import { describe, expect, it } from 'vitest';
import {
  addressFromName,
  addressProblem,
  DISH_ADDRESS_MAX,
  freeAddressSuggestion,
  isDishAddress,
  slugify,
} from './dish-address';

describe('slugify', () => {
  it.each([
    ['Bánh Khọt', 'banh-khot'],
    ['Phở Bò', 'pho-bo'],
    ['đ', 'd'],
    ['Nước chấm', 'nuoc-cham'],
    ['  Pad Kra Pao (Basil Pork) & Fried Eggs!  ', 'pad-kra-pao-basil-pork-fried-eggs'],
    ['Korean BBQ', 'korean-bbq'],
    ['', ''],
  ])('%j → %j', (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});

describe('addressFromName', () => {
  it('keeps short names whole', () => {
    expect(addressFromName('Copy of Kimchi')).toBe('copy-of-kimchi');
  });

  it('cuts a long name to 60 at a hyphen', () => {
    const name = 'Grilled Pork Belly with Spicy Gochujang Glaze and Pickled Radish on Rice';
    const address = addressFromName(name);
    expect(address).toBe('grilled-pork-belly-with-spicy-gochujang-glaze-and-pickled');
    expect(address.length).toBeLessThanOrEqual(DISH_ADDRESS_MAX);
    expect(address.endsWith('-')).toBe(false);
    expect(slugify(name).startsWith(`${address}-`)).toBe(true);
  });

  it('keeps exactly 60 characters when the cut falls between words', () => {
    const sixty = `${'a'.repeat(29)}-${'b'.repeat(30)}`;
    expect(sixty).toHaveLength(60);
    expect(addressFromName(`${sixty} more`)).toBe(sixty);
  });

  it('cuts a single word longer than 60 hard', () => {
    expect(addressFromName('x'.repeat(80))).toBe('x'.repeat(60));
  });
});

describe('addressProblem', () => {
  it.each([
    ['', 'missing'],
    ['a', 'length'],
    ['a'.repeat(61), 'length'],
    ['pad thai', 'pattern'],
    ['-x', 'pattern'],
    ['x-', 'pattern'],
    ['a--b', 'pattern'],
    ['../admin', 'pattern'],
    ['%2f', 'pattern'],
    ['pаd-thai', 'pattern'], // a Cyrillic "а"
    ['Pad-Thai', 'pattern'],
  ])('%j is %s', (slug, problem) => {
    expect(addressProblem(slug)).toBe(problem);
    expect(isDishAddress(slug)).toBe(false);
  });

  it.each([['pad-thai'], ['pho-bo'], ['kimchi-2'], ['ab'], ['a'.repeat(60)]])(
    '%j is an address',
    (slug) => {
      expect(addressProblem(slug)).toBeNull();
      expect(isDishAddress(slug)).toBe(true);
    },
  );
});

describe('freeAddressSuggestion', () => {
  it('offers -2 first, then the next free number', () => {
    expect(freeAddressSuggestion('kimchi', () => false)).toBe('kimchi-2');
    const taken = new Set(['kimchi-2', 'kimchi-3']);
    expect(freeAddressSuggestion('kimchi', (c) => taken.has(c))).toBe('kimchi-4');
  });

  it('tries up to -99, then gives up', () => {
    expect(freeAddressSuggestion('kimchi', (c) => c !== 'kimchi-99')).toBe('kimchi-99');
    expect(freeAddressSuggestion('kimchi', () => true)).toBeNull();
  });

  it('cuts a long base at a hyphen so the number fits', () => {
    const base = `${'a'.repeat(28)}-${'b'.repeat(28)}-cc`;
    expect(base).toHaveLength(60);
    const suggestion = freeAddressSuggestion(base, (c) => !c.endsWith('-12'));
    expect(suggestion).toBe(`${'a'.repeat(28)}-${'b'.repeat(28)}-12`);
    expect(suggestion?.length).toBeLessThanOrEqual(DISH_ADDRESS_MAX);
  });

  it('keeps the base whole when the number fits', () => {
    expect(freeAddressSuggestion('a'.repeat(56), () => false)).toBe(`${'a'.repeat(56)}-2`);
  });
});
