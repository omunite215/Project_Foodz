import { describe, expect, it } from 'vitest';
import { anchorFor, headingsOf, withHeadingIds } from './anchors';
import type { RenderBlock } from './render';

const heading = (text: string, level = 2) => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
});

describe('anchorFor', () => {
  it('folds accents and Vietnamese letters to plain ones', () => {
    expect(anchorFor('Phở 101', new Set())).toBe('pho-101');
    expect(anchorFor('Đặt món', new Set())).toBe('dat-mon');
  });

  it('gives "section" to a heading in a script with no Latin letters', () => {
    expect(anchorFor('배달', new Set())).toBe('section');
    expect(anchorFor('   ', new Set())).toBe('section');
  });

  it('cuts at 60 characters without a trailing hyphen', () => {
    const id = anchorFor(`${'a'.repeat(59)} bcd`, new Set());
    expect(id).toBe('a'.repeat(59));
    expect(anchorFor('x'.repeat(80), new Set())).toHaveLength(60);
  });

  it('numbers repeats from -2, never past 64', () => {
    const used = new Set<string>();
    expect(anchorFor('Allergies', used)).toBe('allergies');
    expect(anchorFor('Allergies!', used)).toBe('allergies-2');
    expect(anchorFor('allergies', used)).toBe('allergies-3');
    const long = new Set<string>();
    anchorFor('y'.repeat(70), long);
    expect(anchorFor('y'.repeat(70), long).length).toBeLessThanOrEqual(64);
  });

  it('keeps no markup or symbol', () => {
    expect(anchorFor('<script>alert(1)</script>', new Set())).toBe('script-alert-1-script');
  });
});

describe('headingsOf and withHeadingIds', () => {
  const doc = {
    type: 'doc',
    content: [
      heading('Ordering'),
      { type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] },
      heading('Can I pay with cash?', 3),
      heading('Ordering'),
    ],
  };

  it('numbers headings in document order', () => {
    expect(headingsOf(doc)).toEqual([
      { id: 'ordering', text: 'Ordering', level: 2 },
      { id: 'can-i-pay-with-cash', text: 'Can I pay with cash?', level: 3 },
      { id: 'ordering-2', text: 'Ordering', level: 2 },
    ]);
  });

  it('gives rendered headings the same ids', () => {
    const blocks: RenderBlock[] = [
      { kind: 'heading', level: 2, content: [{ kind: 'text', text: 'Ordering' }] },
      { kind: 'paragraph', content: [{ kind: 'text', text: 'Hi' }] },
      { kind: 'heading', level: 3, content: [{ kind: 'text', text: 'Can I pay with cash?' }] },
      { kind: 'heading', level: 2, content: [{ kind: 'text', text: 'Ordering' }] },
    ];
    const ids = withHeadingIds(blocks).flatMap((block) =>
      block.kind === 'heading' ? [block.id] : [],
    );
    expect(ids).toEqual(headingsOf(doc).map((h) => h.id));
  });
});
