import { describe, expect, it, vi } from 'vitest';
import { linkedPostSlugs, storefrontResolver, toRenderBlocks } from './render';

const link = (href: string, words = 'words') => ({
  type: 'paragraph',
  content: [{ type: 'text', text: words, marks: [{ type: 'link', attrs: { href } }] }],
});
const doc = (...content: unknown[]) => ({ type: 'doc', content });
const resolver = storefrontResolver(new Set(['how-we-make-kimchi']));

function firstLink(document: unknown) {
  const [block] = toRenderBlocks(document, resolver);
  if (block?.kind !== 'paragraph') throw new Error('expected a paragraph');
  const [inline] = block.content;
  if (inline?.kind !== 'link') throw new Error('expected a link');
  return inline;
}

describe('links on read', () => {
  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'http://example.com',
    '//evil.com',
    'JAVASCRIPT:x',
  ])('draws %s as its words', (href) => {
    const drop = vi.fn<(part: { kind: string; position: number }) => void>();
    const [block] = toRenderBlocks(doc(link(href)), resolver, drop);
    expect(block).toMatchObject({ kind: 'paragraph' });
    const inline = block?.kind === 'paragraph' ? block.content[0] : null;
    expect(inline).toMatchObject({ kind: 'link', link: { kind: 'text', href: null } });
    expect(drop).toHaveBeenCalledWith({ kind: 'link', position: 1 });
  });

  it('links a public post and draws any other post as text', () => {
    expect(firstLink(doc(link('/blog/how-we-make-kimchi'))).link).toEqual({
      kind: 'post',
      href: '/blog/how-we-make-kimchi',
    });
    expect(firstLink(doc(link('/blog/a-secret-draft'))).link).toEqual({ kind: 'text', href: null });
  });

  it('keeps site paths and marks external links with their domain', () => {
    expect(firstLink(doc(link('/menu?cuisine=thai'))).link).toEqual({
      kind: 'site',
      href: '/menu?cuisine=thai',
    });
    expect(firstLink(doc(link('https://www.example.com/a'))).link).toEqual({
      kind: 'external',
      href: 'https://www.example.com/a',
      domain: 'www.example.com',
    });
  });

  it('lists the posts a document links to', () => {
    expect(
      linkedPostSlugs(doc(link('/blog/one-post'), link('/menu'), link('/blog/two-post'))),
    ).toEqual(['one-post', 'two-post']);
  });
});

describe('lenient reading', () => {
  it('drops and reports what the allow-list lacks, and never carries attributes', () => {
    const drop = vi.fn<(part: { kind: string; position: number }) => void>();
    const blocks = toRenderBlocks(
      doc(
        { type: 'image', attrs: { src: 'https://x.y/z.png' } },
        {
          type: 'heading',
          attrs: { level: 1, class: 'x' },
          content: [{ type: 'text', text: 'Big' }],
        },
        {
          type: 'paragraph',
          attrs: { style: 'color:red' },
          content: [
            { type: 'text', text: '<script>alert(1)</script>', marks: [{ type: 'underline' }] },
          ],
        },
      ),
      resolver,
      drop,
    );
    expect(blocks).toEqual([
      { kind: 'heading', level: 2, content: [{ kind: 'text', text: 'Big' }] },
      { kind: 'paragraph', content: [{ kind: 'text', text: '<script>alert(1)</script>' }] },
    ]);
    expect(drop).toHaveBeenCalledWith({ kind: 'image', position: 1 });
    expect(drop).toHaveBeenCalledWith({ kind: 'underline', position: 3 });
  });

  it('reads garbage as nothing', () => {
    expect(toRenderBlocks(null, resolver)).toEqual([]);
    expect(toRenderBlocks('<p>x</p>', resolver)).toEqual([]);
  });
});
