import { describe, expect, it } from 'vitest';
import { pageChecks, siteTextChecks, stopsOf } from './checks';

/* F15 C §3: what publishing a page or a site text still needs, stops before warnings. */

const words = (count: number, word = 'broth') =>
  Array.from({ length: count }, (_, index) => `${word}${index}`).join(' ');
const doc = (...content: unknown[]) => ({ type: 'doc', content });
const paragraph = (text: string, href?: string) => ({
  type: 'paragraph',
  content: [
    { type: 'text', text, ...(href ? { marks: [{ type: 'link', attrs: { href } }] } : {}) },
  ],
});
const heading = (text: string, level: 2 | 3 = 2) => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
});

const facts = (extra: Partial<Parameters<typeof pageChecks>[0]> = {}) => ({
  slug: 'about' as const,
  title: 'About Foodz',
  document: doc(heading('Our kitchen'), paragraph(words(40))),
  searchTitle: null,
  searchDescription: 'Korean, Thai and Vietnamese food cooked to order in our Boston kitchen.',
  liveAnchors: {},
  ...extra,
});

const codes = (checks: { code: string }[]) => checks.map((check) => check.code);

describe('a page', () => {
  it('passes with a title, 30 words and a search description', () => {
    expect(pageChecks(facts())).toEqual([]);
  });

  it('stops a short title, a long one and too few words, naming the field', () => {
    expect(codes(stopsOf(pageChecks(facts({ title: 'Ab' }))))).toEqual(['FIELD_REQUIRED']);
    expect(stopsOf(pageChecks(facts({ title: 'x'.repeat(61) })))[0]).toMatchObject({
      code: 'FIELD_TOO_LONG',
      field: 'title',
    });
    expect(stopsOf(pageChecks(facts({ document: doc(paragraph(words(29))) })))[0]).toMatchObject({
      field: 'body',
    });
  });

  it('warns about a missing search description and stops a short or long one', () => {
    expect(pageChecks(facts({ searchDescription: null }))).toEqual([
      expect.objectContaining({ code: 'NO_SEARCH_DESCRIPTION', level: 'warning' }),
    ]);
    expect(codes(pageChecks(facts({ searchDescription: 'Too short.' })))).toEqual([
      'FIELD_TOO_SHORT',
    ]);
    expect(codes(pageChecks(facts({ searchDescription: 'x'.repeat(161) })))).toEqual([
      'FIELD_TOO_LONG',
    ]);
  });

  it('never asks the Partner Terms for search words', () => {
    expect(pageChecks(facts({ slug: 'partner-terms', searchDescription: null }))).toEqual([]);
  });

  it('stops the FAQ on an unanswered or repeated question, and warns on a statement', () => {
    const faq = doc(
      heading('Can I pay with cash?', 3),
      paragraph(words(40)),
      heading('can I pay with CASH?', 3),
      paragraph('Yes.'),
      heading('Delivery hours', 3),
      paragraph('Until 10 pm.'),
      heading('Do you cater?', 3),
    );
    const checks = pageChecks(facts({ slug: 'faq', document: faq }));
    expect(codes(stopsOf(checks)).toSorted()).toEqual([
      'FAQ_QUESTION_REPEATED',
      'FAQ_QUESTION_UNANSWERED',
    ]);
    expect(codes(checks)).toContain('FAQ_NOT_A_QUESTION');
    // Stops come first.
    expect(checks.findIndex((check) => check.level === 'warning')).toBeGreaterThan(1);
  });

  it("warns when a link names a section the page doesn't have, never stops", () => {
    const linked = doc(
      heading('Our kitchen'),
      paragraph(words(40)),
      paragraph('See the FAQ', '/faq#can-i-pay-with-cash'),
      paragraph('See below', '/about#our-kitchen'),
    );
    expect(pageChecks(facts({ document: linked }))).toEqual([
      expect.objectContaining({ code: 'LINK_ANCHOR_MISSING', level: 'warning' }),
    ]);
    expect(
      pageChecks(facts({ document: linked, liveAnchors: { faq: ['can-i-pay-with-cash'] } })),
    ).toEqual([]);
  });
});

describe('a site text', () => {
  const contact = {
    phone: '(617) 555-0142',
    email: 'hello@foodz.example',
    contactLine: 'Questions about an order or catering? Write to us and we reply the same day.',
    hoursNote: null,
    footerLine: 'Korean, Thai and Vietnamese food, cooked to order in Boston.',
  };

  it('passes Contact and footer with a US phone and an email', () => {
    expect(siteTextChecks('contact-and-footer', contact)).toEqual([]);
  });

  it('stops a phone outside the US and an email without a domain', () => {
    expect(
      codes(siteTextChecks('contact-and-footer', { ...contact, phone: '+44 20 7946 0000' })),
    ).toEqual(['PHONE_INVALID']);
    expect(
      codes(siteTextChecks('contact-and-footer', { ...contact, email: 'hello@foodz' })),
    ).toEqual(['EMAIL_INVALID']);
  });

  it('reads a stored copy it cannot parse as one stop', () => {
    expect(stopsOf(siteTextChecks('search-and-sharing', { homeTitle: 1 }))).toHaveLength(1);
  });

  it('warns when Search and sharing has no picture, and asks a picture for its words', () => {
    const sharing = {
      homeTitle: 'Foodz: Korean, Thai and Vietnamese delivery',
      description:
        'Order Korean, Thai and Vietnamese dishes cooked to order and delivered hot across Boston.',
      picture: null,
    };
    expect(codes(siteTextChecks('search-and-sharing', sharing))).toEqual(['NO_SHARING_PICTURE']);
    const picture = {
      ...sharing,
      picture: { uploadId: '0193f1a2-0000-7000-8000-000000000001', alt: '', credit: null },
    };
    expect(codes(stopsOf(siteTextChecks('search-and-sharing', picture))).toSorted()).toEqual([
      'PICTURE_CREDIT_REQUIRED',
      'PICTURE_DESCRIPTION_REQUIRED',
    ]);
  });
});
