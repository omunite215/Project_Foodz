import { describe, expect, it } from 'vitest';
import {
  CREDIT_LINK_MAX,
  creditLineOf,
  creditWords,
  LICENSE_LINKS,
  parseCreditLink,
  withReferral,
} from './photo-credit';

describe('credit links', () => {
  it('takes https links with a host that has a dot', () => {
    expect(parseCreditLink('https://www.flickr.com/photos/someone/123')).toBe(
      'https://www.flickr.com/photos/someone/123',
    );
    expect(parseCreditLink('  https://unsplash.com/photos/abc  ')).toBe(
      'https://unsplash.com/photos/abc',
    );
    // An "@" in the path is a profile, not user info.
    expect(parseCreditLink('https://unsplash.com/@someone')).toBe('https://unsplash.com/@someone');
  });

  it.each([
    ['javascript:alert(1)'],
    ['data:text/html,<script>alert(1)</script>'],
    ['http://www.flickr.com/photos/x'],
    ['//www.flickr.com/photos/x'],
    ['https://user@www.flickr.com/photos/x'],
    ['https://user:pass@www.flickr.com/'],
    ['https://www.flickr.com/photos/a b'],
    ['https://www.flickr.com/‮photos'],
    ['https://www.flickr.com/\u0007'],
    ['https://localhost/photo'],
    ['https://flickr./photo'],
    ['ftp://www.flickr.com/x'],
    [''],
    [`https://example.com/${'a'.repeat(CREDIT_LINK_MAX)}`],
  ])('refuses %j', (raw) => {
    expect(parseCreditLink(raw)).toBeNull();
  });

  it('keeps a link of exactly the limit', () => {
    const base = 'https://example.com/';
    const link = base + 'a'.repeat(CREDIT_LINK_MAX - base.length);
    expect(parseCreditLink(link)).toBe(link);
    expect(parseCreditLink(`${link}a`)).toBeNull();
  });
});

describe("Unsplash's referral parameters", () => {
  it('are added on unsplash.com hosts only', () => {
    expect(withReferral('https://unsplash.com/@someone')).toBe(
      'https://unsplash.com/@someone?utm_source=foodz&utm_medium=referral',
    );
    expect(withReferral('https://images.unsplash.com/photo?w=10')).toBe(
      'https://images.unsplash.com/photo?w=10&utm_source=foodz&utm_medium=referral',
    );
    expect(withReferral('https://www.pexels.com/@someone')).toBe('https://www.pexels.com/@someone');
    expect(withReferral('https://notunsplash.com/x')).toBe('https://notunsplash.com/x');
  });

  it('are not added twice', () => {
    const once = withReferral('https://unsplash.com/photos/abc');
    expect(withReferral(once)).toBe(once);
  });
});

describe('the credit line', () => {
  it('reads "Photo by … on Unsplash" with the referral on both links', () => {
    const line = creditLineOf(
      {
        source: 'UNSPLASH',
        author: 'Jane Doe',
        authorUrl: 'https://unsplash.com/@jane',
        originalUrl: 'https://unsplash.com/photos/abc',
        title: null,
        license: 'UNSPLASH',
      },
      'cutout',
    );
    expect(line).toEqual({
      form: 'site',
      author: {
        text: 'Jane Doe',
        href: 'https://unsplash.com/@jane?utm_source=foodz&utm_medium=referral',
      },
      site: {
        text: 'Unsplash',
        href: 'https://unsplash.com/?utm_source=foodz&utm_medium=referral',
      },
      title: null,
      license: null,
      made: null,
    });
    expect(line && creditWords(line)).toBe('Photo by Jane Doe on Unsplash');
  });

  it('reads "Photo by … on Pexels" with no referral', () => {
    const line = creditLineOf(
      {
        source: 'PEXELS',
        author: 'Sam',
        authorUrl: null,
        originalUrl: 'https://www.pexels.com/photo/1',
        title: null,
        license: 'PEXELS',
      },
      'circle',
    );
    expect(line?.site).toEqual({ text: 'Pexels', href: 'https://www.pexels.com/' });
    expect(line?.author).toEqual({ text: 'Sam', href: null });
    expect(line && creditWords(line)).toBe('Photo by Sam on Pexels');
  });

  it('names the title, the author, the license and the cut-out for CC BY', () => {
    const line = creditLineOf(
      {
        source: 'FLICKR',
        author: 'stu_spivack',
        authorUrl: 'https://www.flickr.com/photos/stuspivack',
        originalUrl: 'https://www.flickr.com/photos/stuspivack/123',
        title: 'Japchae',
        license: 'CC_BY_2_0',
      },
      'cutout',
    );
    expect(line).toEqual({
      form: 'cc',
      author: { text: 'stu_spivack', href: 'https://www.flickr.com/photos/stuspivack' },
      site: null,
      title: { text: 'Japchae', href: 'https://www.flickr.com/photos/stuspivack/123' },
      license: { text: 'CC BY 2.0', href: LICENSE_LINKS.CC_BY_2_0 },
      made: 'cut out from the original',
    });
    expect(line && creditWords(line)).toBe(
      '“Japchae” by stu_spivack, CC BY 2.0, cut out from the original',
    );
  });

  it('says a circle crop, and a CC0 photo without a title reads "Photo by"', () => {
    const line = creditLineOf(
      {
        source: 'WIKIMEDIA',
        author: 'Someone',
        authorUrl: null,
        originalUrl: 'https://commons.wikimedia.org/wiki/File:Pho.jpg',
        title: null,
        license: 'CC0_1_0',
      },
      'circle',
    );
    expect(line?.form).toBe('cc-untitled');
    expect(line?.title).toEqual({
      text: 'Photo',
      href: 'https://commons.wikimedia.org/wiki/File:Pho.jpg',
    });
    expect(line?.license).toEqual({ text: 'CC0 1.0', href: LICENSE_LINKS.CC0_1_0 });
    expect(line && creditWords(line)).toBe(
      'Photo by Someone, CC0 1.0, cropped to a circle from the original',
    );
  });

  it('says a blog cover was cropped from the original (F13)', () => {
    const line = creditLineOf(
      {
        source: 'FLICKR',
        author: 'Ann Lee',
        authorUrl: null,
        originalUrl: 'https://www.flickr.com/photos/ann/1',
        title: 'Kimchi jars',
        license: 'CC_BY_2_0',
      },
      'cropped',
    );
    expect(line?.made).toBe('cropped from the original');
    expect(line && creditWords(line)).toContain('cropped from the original');
  });

  it('gives no line for our own photos or photos without a credit', () => {
    expect(
      creditLineOf(
        {
          source: 'OWN',
          author: 'Foodz',
          authorUrl: null,
          originalUrl: null,
          title: null,
          license: null,
        },
        'cutout',
      ),
    ).toBeNull();
    expect(creditLineOf(null, 'seeded')).toBeNull();
  });

  it('drops a stored link that fails the check on read, and says which', () => {
    const dropped: string[] = [];
    const line = creditLineOf(
      {
        source: 'OTHER',
        author: 'A',
        authorUrl: 'javascript:alert(1)',
        originalUrl: 'http://example.com/x',
        title: 'T',
        license: 'CC_BY_4_0',
      },
      'cutout',
      (field) => dropped.push(field),
    );
    expect(line?.author.href).toBeNull();
    expect(line?.title).toEqual({ text: 'T', href: null });
    expect(dropped).toEqual(['authorUrl', 'originalUrl']);
  });
});
