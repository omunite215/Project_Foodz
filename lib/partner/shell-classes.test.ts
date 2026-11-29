import { describe, expect, it } from 'vitest';
import { coverClass, plainHeaderClass, statusHeaderClass } from './shell-classes';

const POSITIONS = new Set(['static', 'relative', 'absolute', 'fixed', 'sticky']);
const positionsOf = (className: string) =>
  className.split(/\s+/).filter((name) => POSITIONS.has(name));

describe('partner headers (review S1)', () => {
  it('keep the status header stuck to the top, online and offline', () => {
    expect(positionsOf(statusHeaderClass(true))).toEqual(['sticky']);
    expect(positionsOf(statusHeaderClass(false))).toEqual(['sticky']);
    expect(statusHeaderClass(true)).toContain('top-0');
  });

  it('keep the plain header stuck to the top', () => {
    expect(positionsOf(plainHeaderClass)).toEqual(['sticky']);
  });
});

describe('the signed-out covers (F11 N1)', () => {
  it('sit on whole pixels at any width: centred by margins, never a half-width translate', () => {
    expect(positionsOf(coverClass)).toEqual(['fixed']);
    expect(coverClass).toContain('inset-x-0');
    expect(coverClass).toContain('mx-auto');
    expect(coverClass).not.toMatch(/translate-x|left-1\/2/);
  });
});
