import { describe, expect, it } from 'vitest';
import { freePostAddress, postAddressFromTitle, postAddressProblem } from './blog-address';
import { parseContentLink } from './site-links';

describe('post addresses', () => {
  it('come from the title, accents dropped, cut between words at 80', () => {
    expect(postAddressFromTitle('Bánh khọt at home')).toBe('banh-khot-at-home');
    const long = postAddressFromTitle(`${'word '.repeat(30)}end`);
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith('-')).toBe(false);
  });

  it.each([
    ['ab', 'SLUG_LENGTH'],
    ['abc', null],
    ['x'.repeat(80), null],
    ['x'.repeat(81), 'SLUG_LENGTH'],
    ['Has-Caps', 'SLUG_INVALID'],
    ['double--hyphen', 'SLUG_INVALID'],
    ['tag', 'SLUG_RESERVED'],
    ['preview', 'SLUG_RESERVED'],
  ])('%s → %s', (slug, problem) => {
    expect(postAddressProblem(slug)).toBe(problem);
  });

  it('suggests the next free address', () => {
    const taken = new Set(['kimchi-2']);
    expect(freePostAddress('kimchi', (slug) => taken.has(slug))).toBe('kimchi-3');
  });
});

describe('parseContentLink', () => {
  it.each([
    ['/menu', 'menu'],
    ['/menu/kimchi-jjigae', 'dish'],
    ['/blog/how-we-make-kimchi', 'post'],
    ['/blog', 'page'],
    ['/blog/tag/thai', 'page'],
    ['https://www.example.com/a?b=c', 'external'],
  ])('reads %s as %s', (href, kind) => {
    const parsed = parseContentLink(href);
    expect(parsed.ok && parsed.link.kind).toBe(kind);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'http://example.com',
    'mailto:a@b.c',
    '//evil.com',
    '/\\evil.com',
    'https://user:pw@example.com',
    'https://localhost/x',
    'https://exa mple.com',
    `https://example.com/${'x'.repeat(2048)}`,
    '/admin/blog',
  ])('refuses %s', (href) => {
    expect(parseContentLink(href).ok).toBe(false);
  });

  it('names a post address that breaks the rule', () => {
    expect(parseContentLink('/blog/Not_A_Slug')).toEqual({
      ok: false,
      problem: 'post-slug-invalid',
    });
  });
});
