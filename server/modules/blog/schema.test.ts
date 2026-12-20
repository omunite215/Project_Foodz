import { describe, expect, it } from 'vitest';
import { featurePostInput, postsQueryInput, savePostInput, saveTagInput } from './schema';

const id = '0193f0a0-0000-7000-8000-000000000001';
const save = (patch: Record<string, unknown> = {}) => ({
  newId: id,
  key: id,
  title: 'A title',
  slug: 'a-title',
  excerpt: '',
  document: { type: 'doc', content: [] },
  cover: {
    kind: 'none',
    uploadId: null,
    alt: '',
    decorative: true,
    credit: { source: null, author: '', authorUrl: '', originalUrl: '', title: '', license: null },
  },
  tagIds: [],
  searchTitle: '',
  searchDescription: '',
  ...patch,
});

describe('savePostInput', () => {
  it('takes a save', () => {
    expect(savePostInput.safeParse(save()).success).toBe(true);
  });

  it.each([
    ['featured', { featured: true }],
    ['version', { version: 9 }],
    ['firstPublishedAt', { firstPublishedAt: '2026-01-01T00:00:00Z' }],
    ['coverKey', { coverKey: '/Blog/blog1.png' }],
  ])('refuses a forged %s', (_name, extra) => {
    expect(savePostInput.safeParse(save(extra)).success).toBe(false);
  });

  it('refuses a forged cover key inside the cover', () => {
    const forged = save();
    (forged.cover as Record<string, unknown>).key = '/Blog/blog1.png';
    expect(savePostInput.safeParse(forged).success).toBe(false);
  });

  it('refuses a licence nobody offers', () => {
    const forged = save();
    (forged.cover as { credit: Record<string, unknown> }).credit.license = 'ALL_RIGHTS';
    expect(savePostInput.safeParse(forged).success).toBe(false);
  });
});

describe('the other inputs', () => {
  it('are strict', () => {
    expect(featurePostInput.safeParse({ postId: id, on: true, force: true }).success).toBe(false);
    expect(postsQueryInput.safeParse({ tab: 'secret' }).success).toBe(false);
    expect(postsQueryInput.parse({})).toEqual({ tab: 'all', q: '', tag: null, page: 1 });
  });

  it('clean a tag name and hold it to 2–24 characters', () => {
    expect(saveTagInput.parse({ name: '  Kitchen\u200B news ', color: 2 }).name).toBe(
      'Kitchen news',
    );
    expect(saveTagInput.safeParse({ name: 'x', color: 2 }).success).toBe(false);
    expect(saveTagInput.safeParse({ name: 'x'.repeat(25), color: 2 }).success).toBe(false);
    expect(saveTagInput.safeParse({ name: 'News', color: 9 }).success).toBe(false);
  });
});
