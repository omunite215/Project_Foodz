import { describe, expect, it } from 'vitest';
import { type CheckFacts, creditGap, isDue, publishChecks, stateOf } from './rules';
import type { CreditView } from './schema';

const now = new Date('2026-12-19T12:00:00.000Z');
const hour = 60 * 60_000;
const at = (ms: number) => new Date(now.getTime() + ms);
const row = (patch: Partial<Parameters<typeof stateOf>[0]> = {}) => ({
  firstPublishedAt: null,
  scheduledFor: null,
  unpublishedAt: null,
  deletedAt: null,
  ...patch,
});

describe('stateOf', () => {
  it('works the state out from the columns', () => {
    expect(stateOf(row(), now)).toBe('draft');
    expect(stateOf(row({ scheduledFor: at(hour) }), now)).toBe('scheduled');
    expect(stateOf(row({ scheduledFor: at(-1) }), now)).toBe('published');
    expect(isDue(row({ scheduledFor: at(-1) }), now)).toBe(true);
    expect(stateOf(row({ firstPublishedAt: at(-hour) }), now)).toBe('published');
    expect(stateOf(row({ firstPublishedAt: at(-hour), unpublishedAt: at(-1) }), now)).toBe(
      'unpublished',
    );
    expect(stateOf(row({ deletedAt: at(-1) }), now)).toBe('deleted');
  });
});

const ownCredit: CreditView = {
  source: 'OWN',
  author: 'Foodz',
  authorUrl: '',
  originalUrl: '',
  title: '',
  license: null,
};

const ready = (patch: Partial<CheckFacts> = {}): CheckFacts => ({
  title: 'How we make our kimchi',
  slug: 'how-we-make-kimchi',
  excerpt: 'Two days, forty heads of cabbage and a lot of gochugaru, every week.',
  words: 120,
  headings: [2, 3],
  tagCount: 1,
  cover: { kind: 'upload', status: 'READY' },
  coverAlt: 'Jars of kimchi on a shelf',
  coverDecorative: false,
  credit: ownCredit,
  searchTitle: null,
  searchDescription: 'Inside the Foodz kitchen: how forty heads of cabbage become kimchi.',
  titleTaken: null,
  ...patch,
});
const codes = (facts: CheckFacts) => publishChecks(facts).stops.map((check) => check.code);

describe('publishChecks', () => {
  it('is ready with everything in place', () => {
    expect(publishChecks(ready())).toMatchObject({ stops: [], ready: 'Ready to publish.' });
  });

  it.each([
    [4, ['TITLE_LENGTH']],
    [5, []],
    [80, []],
    [81, ['TITLE_LENGTH']],
  ])('a title of %i characters', (length, expected) => {
    expect(codes(ready({ title: 'x'.repeat(length) }))).toEqual(expected);
  });

  it.each([
    [49, ['EXCERPT_LENGTH']],
    [50, []],
    [200, []],
    [201, ['EXCERPT_LENGTH']],
  ])('an excerpt of %i characters', (length, expected) => {
    expect(codes(ready({ excerpt: 'x'.repeat(length) }))).toEqual(expected);
  });

  it.each([
    [99, ['TOO_FEW_WORDS']],
    [100, []],
  ])('%i words', (words, expected) => {
    expect(codes(ready({ words }))).toEqual(expected);
  });

  it('stops on each missing part and sums them up', () => {
    const checks = publishChecks(
      ready({
        title: null,
        slug: null,
        tagCount: 0,
        cover: { kind: 'none' },
        searchTitle: 'x'.repeat(61),
        searchDescription: 'too short',
      }),
    );
    expect(checks.stops.map((check) => check.code)).toEqual([
      'TITLE_REQUIRED',
      'ADDRESS_REQUIRED',
      'TAG_REQUIRED',
      'COVER_REQUIRED',
      'FIELD_TOO_LONG',
      'SEARCH_DESCRIPTION_LENGTH',
    ]);
    expect(checks.summary).toBe(
      'Not ready to publish: add a title · add an address · add a tag · add a cover · shorten the search title · fix the search description.',
    );
    expect(checks.ready).toBeNull();
  });

  it('stops on a taken title, an undescribed cover and a cover still being checked', () => {
    expect(
      codes(
        ready({
          titleTaken: { postId: 'x', title: 'How we make our kimchi', state: 'published' },
          coverAlt: null,
          cover: { kind: 'upload', status: 'PENDING' },
        }),
      ),
    ).toEqual(['TITLE_TAKEN', 'COVER_DESCRIPTION_REQUIRED', 'PICTURE_NOT_READY']);
    expect(codes(ready({ coverAlt: null, coverDecorative: true }))).toEqual([]);
  });

  it('warns about the design-file cover, a missing search description and a skipped heading', () => {
    const checks = publishChecks(
      ready({ cover: { kind: 'design-file' }, searchDescription: null, headings: [3, 2] }),
    );
    expect(checks.stops).toEqual([]);
    expect(checks.warnings.map((check) => check.code)).toEqual([
      'DESIGN_FILE_COVER',
      'NO_SEARCH_DESCRIPTION',
      'HEADING_SKIPPED',
    ]);
    expect(checks.ready).toBe('Ready to publish. 3 things are worth a look.');
  });
});

const credit = (patch: Partial<CreditView>): CreditView => ({ ...ownCredit, ...patch });

describe('creditGap', () => {
  it('asks for what each source needs', () => {
    expect(creditGap(credit({ source: null }))).toBe('Add a credit for the cover.');
    expect(creditGap(credit({}))).toBeNull();
    expect(creditGap(credit({ source: 'UNSPLASH', author: 'Ann' }))).toBe(
      "The cover's credit needs a link to the original.",
    );
    expect(
      creditGap(
        credit({ source: 'UNSPLASH', author: 'Ann', originalUrl: 'https://unsplash.com/p/1' }),
      ),
    ).toBeNull();
    const flickr = credit({
      source: 'FLICKR',
      author: 'Bo',
      originalUrl: 'https://flickr.com/p/1',
    });
    expect(creditGap(flickr)).toBe("Choose the cover's license.");
    expect(creditGap({ ...flickr, license: 'CC_BY_4_0' })).toMatch(/title/);
    expect(creditGap({ ...flickr, license: 'CC_BY_4_0', title: 'Kimchi' })).toBeNull();
    expect(creditGap({ ...flickr, license: 'CC0_1_0' })).toBeNull();
    expect(creditGap({ ...flickr, originalUrl: 'http://flickr.com/p/1', license: 'CC0_1_0' })).toBe(
      "The cover's credit needs a link to the original.",
    );
  });
});
