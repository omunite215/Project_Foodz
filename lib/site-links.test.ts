import { describe, expect, it } from 'vitest';
import { parsePictureLink, parseSiteLink, PICTURE_LINK_WORDS, SITE_LINK_WORDS } from './site-links';

describe('parseSiteLink', () => {
  it('reads the menu, a menu tab, a dish and any other page', () => {
    expect(parseSiteLink('/menu')).toEqual({ ok: true, href: '/menu', link: { kind: 'menu' } });
    expect(parseSiteLink(' /menu?cuisine=thai ')).toEqual({
      ok: true,
      href: '/menu?cuisine=thai',
      link: { kind: 'menuTab', cuisine: 'THAI' },
    });
    expect(parseSiteLink('/menu/pad-thai')).toEqual({
      ok: true,
      href: '/menu/pad-thai',
      link: { kind: 'dish', slug: 'pad-thai' },
    });
    expect(parseSiteLink('/blog/how-we-make-kimchi?x=1#top')).toEqual({
      ok: true,
      href: '/blog/how-we-make-kimchi?x=1#top',
      link: { kind: 'page', path: '/blog/how-we-make-kimchi' },
    });
    expect(parseSiteLink('/')).toMatchObject({ ok: true, link: { kind: 'page', path: '/' } });
  });

  it.each([
    'https://evil.example/',
    'http://evil.example/',
    '//evil.example',
    '/\\evil.example',
    'javascript:alert(1)',
    'mailto:a@b.c',
    'menu',
    '',
    '/menu with space',
    '/menu\tx',
    '/menu\u0007',
    '/menu‮',
    '/menu x',
    '/menu x',
    '/menu/a/b',
  ])('refuses %j as not a path on this site', (raw) => {
    expect(parseSiteLink(raw)).toEqual({ ok: false, problem: 'not-site-path' });
  });

  it.each([
    '/api',
    '/api/health',
    '/api/auth/sign-out',
    '/api?x=1',
    '/API/health',
    '/admin',
    '/admin/',
    '/admin/campaigns',
    '/Admin/users?tab=staff',
    '/admin#top',
    '/partner',
    '/partner/earnings',
    '/_next/static/chunks/main.js',
    '/__nextjs_original-stack-frame',
    '/.well-known/security.txt',
  ])('refuses %j as a button: it is not a storefront page', (raw) => {
    expect(parseSiteLink(raw)).toEqual({ ok: false, problem: 'not-storefront' });
  });

  it.each([
    '/blog/../api/health',
    '/blog/../admin',
    '/blog/./x',
    '/..',
    '/menu/..',
    '/blog\\..\\api\\health',
    '/blog\\x',
    '/%61pi/health',
    '/blog/%2e%2e/admin',
    '/blog%2F..%2Fapi',
  ])('refuses %j, a path a browser would read as another one', (raw) => {
    expect(parseSiteLink(raw)).toEqual({ ok: false, problem: 'not-site-path' });
  });

  it.each([
    '/',
    '/apis',
    '/admin-tips',
    '/partners',
    '/blog/api',
    '/blog/admin-day',
    '/blog/how-we-make-kimchi?ref=/api/admin#/admin',
    '/deliver',
    '/sign-up',
    '/account/orders',
    '/menu?cuisine=korean',
    '/abuot',
  ])('keeps %j, a path on the storefront', (raw) => {
    expect(parseSiteLink(raw).ok).toBe(true);
  });

  it('refuses a dish address that is not a canonical slug, never lowercasing it', () => {
    expect(parseSiteLink('/menu/Pad-Thai')).toEqual({ ok: false, problem: 'dish-slug-invalid' });
    expect(parseSiteLink('/menu/pad--thai')).toEqual({ ok: false, problem: 'dish-slug-invalid' });
    expect(parseSiteLink(`/menu/${'a'.repeat(101)}`)).toEqual({
      ok: false,
      problem: 'dish-slug-invalid',
    });
  });

  it('accepts only the three cuisines on the menu, with nothing else in the query', () => {
    expect(parseSiteLink('/menu?cuisine=italian')).toEqual({
      ok: false,
      problem: 'unknown-cuisine',
    });
    expect(parseSiteLink('/menu?cuisine=thai&x=1')).toEqual({
      ok: false,
      problem: 'unknown-cuisine',
    });
    expect(parseSiteLink('/menu?q=noodles')).toEqual({ ok: false, problem: 'unknown-cuisine' });
  });

  it('refuses a link past 200 characters', () => {
    expect(parseSiteLink(`/${'a'.repeat(200)}`)).toEqual({ ok: false, problem: 'too-long' });
    expect(parseSiteLink(`/${'a'.repeat(199)}`).ok).toBe(true);
  });

  it('says what is wrong in the builder’s words', () => {
    expect(SITE_LINK_WORDS['not-site-path']('https://x')).toBe(
      'Links must be a page on this site, starting with /. For example /menu?cuisine=thai.',
    );
    expect(SITE_LINK_WORDS['dish-slug-invalid']('/menu/Pad-Thai')).toBe(
      'Dish addresses use lowercase letters, numbers and hyphens, like /menu/pad-thai.',
    );
    expect(SITE_LINK_WORDS['unknown-cuisine']('/menu?cuisine=italian')).toBe(
      "/menu?cuisine=italian isn't a tab on the menu. Choose Korean, Thai or Vietnamese.",
    );
    expect(SITE_LINK_WORDS['too-long']('x')).toBe('Keep the link to 200 characters.');
    expect(SITE_LINK_WORDS['not-storefront']('/admin/users')).toBe(
      "/admin/users isn't a page customers can open. Link to a page on the site, like /menu or /blog.",
    );
  });
});

describe('parsePictureLink', () => {
  it("refuses in design 3.6's words (staff acceptance N7)", () => {
    expect(PICTURE_LINK_WORDS).toBe(
      'Pictures must be uploaded here or come from an https address.',
    );
  });

  const hosts = ['images.unsplash.com', 'cdn.example.org'];

  it('accepts a site path and an https address on an allowed host', () => {
    expect(parsePictureLink('/Blog/blog1.png', hosts)).toEqual({
      ok: true,
      link: { kind: 'site-path', href: '/Blog/blog1.png' },
    });
    expect(parsePictureLink('/images/x.webp', hosts)).toEqual({
      ok: true,
      link: { kind: 'site-path', href: '/images/x.webp' },
    });
    expect(parsePictureLink('/Menu/Korean/gimbap.svg', hosts)).toMatchObject({ ok: true });
    expect(parsePictureLink('https://images.unsplash.com/photo-1.jpg', hosts)).toEqual({
      ok: true,
      link: { kind: 'https', href: 'https://images.unsplash.com/photo-1.jpg' },
    });
  });

  it.each([
    // A site path only under the image folders, to an image file (S6).
    '/api/auth/get-session',
    '/api/health',
    '/menu?cuisine=thai',
    '/account',
    '/images/x.webp?v=1',
    '/images/../api/x.png',
    '/images/',
    '/images/x.html',
    'http://images.unsplash.com/a.jpg',
    'data:image/png;base64,AAAA',
    '//images.unsplash.com/a.jpg',
    'https://user:pass@images.unsplash.com/a.jpg',
    'https://evil.example/a.jpg',
    'https://images.unsplash.com/a b.jpg',
    'javascript:alert(1)',
    `https://images.unsplash.com/${'a'.repeat(2048)}`,
  ])('refuses %j', (raw) => {
    expect(parsePictureLink(raw, hosts)).toEqual({ ok: false });
  });
});
