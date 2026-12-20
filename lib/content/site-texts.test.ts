import { describe, expect, it } from 'vitest';
import { checkDocument, PAGE_PROFILE } from './document';
import { itemState, ITEM_SLUGS, itemSlug } from './items';
import {
  contactChecks,
  contactSettings,
  contactValues,
  searchChecks,
  searchValues,
  SETTINGS_COLUMNS,
  usPhone,
} from './site-texts';

const contact = {
  phone: '(617) 555-0142',
  email: 'Hello@Foodz.Example',
  contactLine: 'Questions about an order? Write to us and we answer within a day.',
  hoursNote: null,
  footerLine: 'Korean, Thai and Vietnamese food, delivered hot in Boston.',
};

describe('contact values', () => {
  it('accepts US formats and stores E.164', () => {
    for (const raw of ['(617) 555-0142', '617-555-0142', '+1 617 555 0142', '6175550142']) {
      expect(usPhone(raw)).toBe('+16175550142');
    }
  });

  it('refuses non-US numbers and stops publish on them', () => {
    expect(usPhone('+44 20 7946 0958')).toBeNull();
    const values = contactValues.parse({ ...contact, phone: '+44 20 7946 0958' });
    expect(contactChecks(values).map((c) => c.code)).toEqual(['PHONE_INVALID']);
  });

  it('lowercases the email and refuses a bad one at publish', () => {
    const values = contactValues.parse(contact);
    expect(values.email).toBe('hello@foodz.example');
    expect(contactChecks(values)).toEqual([]);
    expect(contactSettings(values).contactPhone).toBe('+16175550142');
    const bad = contactValues.parse({ ...contact, email: 'not an email' });
    expect(contactChecks(bad).map((c) => c.code)).toEqual(['EMAIL_INVALID']);
  });

  it('is strict: an unknown key such as the store address is refused', () => {
    expect(contactValues.safeParse({ ...contact, addressText: 'x' }).success).toBe(false);
  });

  it('keeps markup as plain text and line breaks as spaces', () => {
    const values = contactValues.parse({
      ...contact,
      contactLine: '<img src=x onerror=alert(1)>\nwrite to us any time, we answer within a day',
    });
    expect(values.contactLine).toBe(
      '<img src=x onerror=alert(1)> write to us any time, we answer within a day',
    );
  });

  it('flags short lines at publish, never at save', () => {
    const values = contactValues.parse({ ...contact, contactLine: 'Too short', footerLine: '' });
    expect(contactChecks(values).map((c) => [c.code, c.field])).toEqual([
      ['FIELD_TOO_SHORT', 'contactLine'],
      ['FIELD_REQUIRED', 'footerLine'],
    ]);
  });
});

describe('search values', () => {
  const search = {
    homeTitle: 'Foodz: Korean, Thai and Vietnamese food',
    description: 'Order Korean, Thai and Vietnamese dishes cooked to order and delivered hot.',
    picture: null,
  };

  it('warns without a picture and stops on missing alt or credit', () => {
    expect(searchChecks(searchValues.parse(search)).map((c) => c.code)).toEqual([
      'NO_SHARING_PICTURE',
    ]);
    const picture = { uploadId: '0193f1a0-0000-7000-8000-000000000001', alt: '', credit: null };
    expect(searchChecks(searchValues.parse({ ...search, picture })).map((c) => c.code)).toEqual([
      'PICTURE_DESCRIPTION_REQUIRED',
      'PICTURE_CREDIT_REQUIRED',
    ]);
  });

  it('stops on a short title and a long description', () => {
    const values = searchValues.parse({
      ...search,
      homeTitle: 'Foodz',
      description: 'x'.repeat(161),
    });
    expect(searchChecks(values).map((c) => c.code)).toEqual([
      'FIELD_TOO_SHORT',
      'FIELD_TOO_LONG',
      'NO_SHARING_PICTURE',
    ]);
  });
});

describe('the settings column map', () => {
  it('maps every field of both schemas to exactly one column', () => {
    expect(Object.keys(SETTINGS_COLUMNS['contact-and-footer']).toSorted()).toEqual(
      Object.keys(contactValues.shape).toSorted(),
    );
    expect(Object.keys(SETTINGS_COLUMNS['search-and-sharing']).toSorted()).toEqual(
      Object.keys(searchValues.shape).toSorted(),
    );
  });
});

describe('items', () => {
  it('has eight slugs and refuses any other', () => {
    expect(ITEM_SLUGS).toHaveLength(8);
    expect(itemSlug.safeParse('home').success).toBe(false);
    expect(itemSlug.safeParse('TERMS').success).toBe(false);
  });

  it('works out the chip, hiding changes from the demo admin', () => {
    expect(itemState({ hasLive: false, hasChanges: false }, { isDemo: false })).toBe('missing');
    expect(itemState({ hasLive: true, hasChanges: false }, { isDemo: false })).toBe('same');
    expect(itemState({ hasLive: true, hasChanges: true }, { isDemo: false })).toBe('changes');
    expect(itemState({ hasLive: true, hasChanges: true }, { isDemo: true })).toBe('hidden-demo');
  });
});

const words = (n: number) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'word '.repeat(n).trim() }] }],
});
const linked = (href: string) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'here', marks: [{ type: 'link', attrs: { href } }] }],
    },
  ],
});

describe('the page profile', () => {
  it('allows 15,000 words and refuses 15,001', () => {
    const many = {
      type: 'doc',
      content: Array.from({ length: 15 }, () => words(1000).content[0]),
    };
    expect(checkDocument(many, PAGE_PROFILE).ok).toBe(true);
    const over = { ...many, content: [...many.content, words(1).content[0]] };
    const result = checkDocument(over, PAGE_PROFILE);
    expect(result.ok || result.problem).toMatchObject({
      code: 'DOCUMENT_TOO_LONG',
      words: 'Pages can be up to 15,000 words.',
    });
  });

  it('refuses a picture node and an id attribute', () => {
    const picture = { type: 'doc', content: [{ type: 'image', attrs: { src: '/x.png' } }] };
    const refused = checkDocument(picture, PAGE_PROFILE);
    expect(refused.ok || refused.problem.code).toBe('DOCUMENT_INVALID');
    const withId = {
      type: 'doc',
      content: [{ type: 'heading', attrs: { level: 2, id: 'x' }, content: [] }],
    };
    const result = checkDocument(withId, PAGE_PROFILE);
    expect(result.ok || result.problem.code).toBe('DOCUMENT_INVALID');
  });

  it('takes the partner pages and strict anchors, and refuses mailto and javascript', () => {
    expect(checkDocument(linked('/partner/terms'), PAGE_PROFILE).ok).toBe(true);
    expect(checkDocument(linked('/faq#can-i-pay-with-cash'), PAGE_PROFILE).ok).toBe(true);
    expect(checkDocument(linked('/partner/terms')).ok).toBe(false);
    for (const href of [
      'mailto:a@b.co',
      'tel:+16175550142',
      'javascript:alert(1)',
      '/faq#Bad_Id',
      '/faq#',
      '/partner/apply',
    ]) {
      const result = checkDocument(linked(href), PAGE_PROFILE);
      expect(result.ok || result.problem.code).toBe('LINK_NOT_ALLOWED');
    }
  });
});
