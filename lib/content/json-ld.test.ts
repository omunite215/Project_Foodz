import { describe, expect, it } from 'vitest';
import { blogPostingJsonLd, serializeJsonLd } from './json-ld';

describe('serializeJsonLd', () => {
  it('never lets a value close its script element', () => {
    const out = serializeJsonLd({ headline: '</script><script>alert(1)</script> & more' });
    expect(out).not.toContain('<');
    expect(out).not.toContain('>');
    expect(out).not.toContain('&');
    expect(JSON.parse(out)).toEqual({ headline: '</script><script>alert(1)</script> & more' });
  });

  it('escapes the two line separators JavaScript reads as line ends', () => {
    const out = serializeJsonLd({ a: 'x\u2028y\u2029z' });
    expect(out).toBe('{"a":"x\\u2028y\\u2029z"}');
    expect(JSON.parse(out)).toEqual({ a: 'x\u2028y\u2029z' });
  });
});

describe('blogPostingJsonLd', () => {
  it('names Foodz as author and publisher, never a person', () => {
    const data = blogPostingJsonLd({
      url: 'https://foodz.example/blog/kimchi',
      headline: 'How we make our kimchi',
      description: 'Inside our weekly kimchi batch.',
      image: null,
      datePublished: '2026-12-01T10:00:00.000Z',
      dateModified: '2026-12-02T10:00:00.000Z',
    });
    expect(data).toMatchObject({
      '@type': 'BlogPosting',
      author: { '@type': 'Organization', name: 'Foodz' },
      publisher: { '@type': 'Organization', name: 'Foodz' },
      mainEntityOfPage: { '@id': 'https://foodz.example/blog/kimchi' },
    });
    expect(data).not.toHaveProperty('image');
  });
});
