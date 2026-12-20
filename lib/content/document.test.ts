// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import { describe, expect, it } from 'vitest';
import {
  checkDocument,
  countWords,
  DOC_LIMITS,
  editorToStored,
  plainText,
  readingMinutes,
  storedBytes,
  unsupportedPart,
} from './document';

const text = (value: string, marks?: unknown[]) => ({
  type: 'text',
  text: value,
  ...(marks ? { marks } : {}),
});
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const doc = (...content: unknown[]) => ({ type: 'doc', content });
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

function refused(document: unknown) {
  const result = checkDocument(document);
  if (result.ok) throw new Error('expected a refusal');
  return result.problem;
}

describe('the stored document', () => {
  it('keeps what the toolbar offers', () => {
    const result = checkDocument(
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [text('Salt first')] },
        p(text('Bold', [{ type: 'bold' }]), text(' and '), text('italic', [{ type: 'italic' }])),
        p(text('A link', [{ type: 'link', attrs: { href: '/menu/kimchi' } }]), {
          type: 'hardBreak',
        }),
        {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [
                p(text('one')),
                {
                  type: 'bulletList',
                  content: [{ type: 'listItem', content: [p(text('inner'))] }],
                },
              ],
            },
          ],
        },
        { type: 'blockquote', content: [p(text('Quoted'))] },
        { type: 'heading', attrs: { level: 3 }, content: [text('Small')] },
      ),
    );
    expect(result.ok).toBe(true);
  });

  it.each([
    ['a heading level 1', doc({ type: 'heading', attrs: { level: 1 }, content: [text('Big')] })],
    ['underlined text', doc(p(text('u', [{ type: 'underline' }])))],
    ['a table', doc({ type: 'table', content: [] })],
    ['code', doc({ type: 'codeBlock', content: [text('x')] })],
    ['code', doc(p(text('x', [{ type: 'code' }])))],
    ['a picture from another site', doc({ type: 'image', attrs: { src: 'https://x.y/z.png' } })],
    [
      "a style or setting the blog doesn't use",
      doc({ type: 'paragraph', attrs: { style: 'color:red' } }),
    ],
    ["a style or setting the blog doesn't use", doc({ type: 'paragraph', onclick: 'alert(1)' })],
    [
      "a style or setting the blog doesn't use",
      doc(p(text('l', [{ type: 'link', attrs: { href: '/menu', target: '_top' } }]))),
    ],
    [
      'a list inside a list inside a list',
      doc({
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              p(text('1')),
              {
                type: 'bulletList',
                content: [
                  {
                    type: 'listItem',
                    content: [
                      p(text('2')),
                      {
                        type: 'bulletList',
                        content: [{ type: 'listItem', content: [p(text('3'))] }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    ],
  ])('refuses %s, never drops it', (part, document) => {
    const problem = refused(document);
    expect(problem.code).toBe('DOCUMENT_INVALID');
    expect(problem).toMatchObject({
      part,
      words: `Part of the post couldn't be saved (${part}). We kept your text; try the last change again.`,
    });
  });

  it('refuses a document that is not a doc', () => {
    expect(refused({ type: 'paragraph' }).code).toBe('DOCUMENT_INVALID');
    expect(refused('<p>hi</p>').code).toBe('DOCUMENT_INVALID');
    expect(unsupportedPart(null)).not.toBeNull();
  });

  it('takes 5,000 words and refuses 5,001', () => {
    const hundred = () => p(text(words(100)));
    const full = Array.from({ length: 50 }, hundred);
    expect(checkDocument(doc(...full)).ok).toBe(true);
    const problem = refused(doc(...full, p(text('one more'))));
    expect(problem).toMatchObject({ code: 'DOCUMENT_TOO_LONG', reason: 'words', count: 5002 });
  });

  it('refuses more than 200 KB as stored', () => {
    const big = doc(...Array.from({ length: 30 }, () => p(text('x'.repeat(7000)))));
    expect(storedBytes(big)).toBeGreaterThan(DOC_LIMITS.bytes);
    expect(refused(big)).toMatchObject({ code: 'DOCUMENT_TOO_LONG', reason: 'bytes' });
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'http://example.com',
    '//evil.com',
    '/\\evil.com',
  ])('refuses the link %s with its place', (href) => {
    const problem = refused(
      doc(
        p(text('ok', [{ type: 'link', attrs: { href: '/menu' } }])),
        p(text('bad', [{ type: 'link', attrs: { href } }])),
      ),
    );
    expect(problem).toMatchObject({ code: 'LINK_NOT_ALLOWED', href, position: 2 });
  });

  it('removes invisible characters and says so', () => {
    const result = checkDocument(doc(p(text('a\u202Eb'), text('\u200B'))));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cleaned).toBe(true);
    expect(plainText(result.document)).toBe('ab');
  });
});

describe('words', () => {
  it('counts tokens holding a letter or digit, a newline between blocks', () => {
    const document = doc(
      p(text('Hello, '), text('wor', [{ type: 'bold' }]), text('ld')),
      p(text('— 42 —')),
    );
    expect(plainText(document)).toBe('Hello, world\n— 42 —');
    expect(countWords(plainText(document))).toBe(3);
    expect(readingMinutes(640)).toBe(3);
    expect(readingMinutes(10)).toBe(1);
  });
});

describe('editorToStored on the pinned editor', () => {
  it('turns the editor output into a document the server keeps', () => {
    const editor = new Editor({
      extensions: [
        StarterKit.configure({
          code: false,
          codeBlock: false,
          strike: false,
          underline: false,
          horizontalRule: false,
          heading: { levels: [2, 3] },
          link: { openOnClick: false, autolink: false },
        }),
      ],
      content:
        '<h2>Hi</h2><p>a <strong>b</strong> <em>c</em> <a href="https://example.com/y">l</a><br>z</p><ol><li><p>o</p><ul><li><p>n</p></li></ul></li></ol><blockquote><p>q</p></blockquote>',
    });
    const json = editor.getJSON();
    editor.destroy();
    // The library's defaults are in its output…
    expect(JSON.stringify(json)).toContain('"target":"_blank"');
    expect(JSON.stringify(json)).toContain('"start":1');
    // …and the stored form drops them, so the check passes.
    const stored = editorToStored(json);
    const result = checkDocument(stored);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(stored)).not.toContain('target');
  });

  it('leaves any other attribute in, so the server still refuses it', () => {
    const stored = editorToStored(
      doc(p(text('l', [{ type: 'link', attrs: { href: '/menu', target: '_top', rel: null } }]))),
    );
    expect(refused(stored).code).toBe('DOCUMENT_INVALID');
  });
});
