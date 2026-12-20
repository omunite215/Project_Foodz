import { describe, expect, it } from 'vitest';
import { forwardedSearch, isOrderPage, requestedDishSlug } from './request-path';

describe('isOrderPage (F8 lead decision 1)', () => {
  it("matches an order's own page only", () => {
    expect(isOrderPage('/orders/0b6c3b5e-1111-4a5b-9c9d-123456789abc')).toBe(true);
    expect(isOrderPage('/orders/abc?from=checkout')).toBe(true);
    expect(isOrderPage('/orders/abc/')).toBe(true);
    expect(isOrderPage('/account/orders')).toBe(false);
    expect(isOrderPage('/orders')).toBe(false);
    expect(isOrderPage('/menu')).toBe(false);
    expect(isOrderPage(null)).toBe(false);
  });
});

describe('requestedDishSlug (F12.5 §8.3, §18.2)', () => {
  it('reads a dish address from the forwarded path, without the query', () => {
    expect(requestedDishSlug('/menu/bulgogi')).toBe('bulgogi');
    expect(requestedDishSlug('/menu/bulgogi?from=home')).toBe('bulgogi');
    expect(requestedDishSlug('/menu/Bulgogi')).toBe('Bulgogi');
    expect(requestedDishSlug('/menu/ph%E1%BB%9F')).toBe('phở');
  });

  it('answers null for any other path or a malformed one', () => {
    expect(requestedDishSlug(null)).toBeNull();
    expect(requestedDishSlug('')).toBeNull();
    expect(requestedDishSlug('/menu')).toBeNull();
    expect(requestedDishSlug('/menu/')).toBeNull();
    expect(requestedDishSlug('/menu/bulgogi/')).toBeNull();
    expect(requestedDishSlug('/menu/korean/bulgogi')).toBeNull();
    expect(requestedDishSlug('/menus/bulgogi')).toBeNull();
    expect(requestedDishSlug('//menu/bulgogi')).toBeNull();
    expect(requestedDishSlug('https://evil.example/menu/bulgogi')).toBeNull();
    expect(requestedDishSlug(`/menu/${'a'.repeat(201)}`)).toBeNull();
    expect(requestedDishSlug(`/menu/${'a'.repeat(200)}`)).toBe('a'.repeat(200));
    expect(requestedDishSlug('/menu/%ff')).toBeNull();
    expect(requestedDishSlug('/menu/a%0Ab')).toBeNull();
  });
});

describe('forwardedSearch (F12.5 §8.3, T16)', () => {
  it('keeps a query that starts with ? and holds no control character', () => {
    expect(forwardedSearch('?from=home')).toBe('?from=home');
    expect(forwardedSearch('?q=pho%20bo&utm_source=mail')).toBe('?q=pho%20bo&utm_source=mail');
    expect(forwardedSearch('?//evil.example')).toBe('?//evil.example');
    expect(forwardedSearch(`?${'a'.repeat(999)}`)).toHaveLength(1000);
  });

  it('drops anything else', () => {
    expect(forwardedSearch(null)).toBe('');
    expect(forwardedSearch('')).toBe('');
    expect(forwardedSearch('?')).toBe('');
    expect(forwardedSearch('from=home')).toBe('');
    expect(forwardedSearch('//evil.example')).toBe('');
    expect(forwardedSearch(String.raw`/\evil.example`)).toBe('');
    expect(forwardedSearch('?a\nb')).toBe('');
    expect(forwardedSearch('?a\rLocation: x')).toBe('');
    expect(forwardedSearch('?a\u0000b')).toBe('');
    expect(forwardedSearch('?a\u007fb')).toBe('');
    expect(forwardedSearch('?a\u0085b')).toBe('');
    expect(forwardedSearch(`?${'a'.repeat(1000)}`)).toBe('');
  });
});
