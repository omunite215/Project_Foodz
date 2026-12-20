/* oxlint-disable react/no-array-index-key -- a published document is built once on the server and never reorders, so a block's place is its identity */
import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import type { RenderBlock, RenderInline, RenderList, RenderText } from '@/lib/content/render';
import { isSitePath } from '@/lib/navigation';
import { cn } from '@/lib/utils';

/*
 * A post's body (F13 §2.3, design 8.7): each kind of block maps to a fixed element with fixed
 * classes. Text is React text, which React escapes; no prop is spread from data and nothing is
 * set as HTML. External links get `rel="noopener noreferrer"` and no new tab; the staff
 * preview alone opens them in a new tab.
 */

const LINK =
  'font-medium text-brand-strong underline underline-offset-4 hover:text-neutral-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid';

function Text({ piece }: { piece: RenderText }) {
  let node: ReactNode = piece.text;
  if (piece.italic) node = <em>{node}</em>;
  if (piece.bold) node = <strong className="font-semibold text-neutral-1">{node}</strong>;
  return node;
}

function Inline({ content, preview }: { content: RenderInline[]; preview: boolean }) {
  return content.map((piece, index) => {
    const key = `${piece.kind}-${index}`;
    if (piece.kind === 'break') return <br key={key} />;
    if (piece.kind === 'text') return <Text key={key} piece={piece} />;
    const words = piece.content.map((text, at) => <Text key={at} piece={text} />);
    const { link } = piece;
    if (link.kind === 'text') return <Fragment key={key}>{words}</Fragment>;
    if (link.kind === 'external') {
      return (
        <a
          key={key}
          href={link.href}
          rel="noopener noreferrer"
          {...(preview ? { target: '_blank' } : {})}
          className={LINK}
        >
          {words}
          <span className="sr-only"> ({link.domain})</span>
        </a>
      );
    }
    if (preview) {
      return (
        <a key={key} href={link.href} target="_blank" rel="noopener" className={LINK}>
          {words}
        </a>
      );
    }
    return (
      <Link key={key} href={isSitePath(link.href) ? link.href : '/blog'} className={LINK}>
        {words}
      </Link>
    );
  });
}

function List({ list, preview }: { list: RenderList; preview: boolean }) {
  const Tag = list.ordered ? 'ol' : 'ul';
  return (
    <Tag className={cn('space-y-2 pl-6', list.ordered ? 'list-decimal' : 'list-disc')}>
      {list.items.map((item, index) => (
        <li key={index} className="pl-1 marker:text-neutral-4">
          {item.blocks.map((block, at) =>
            block.kind === 'paragraph' ? (
              <p key={at}>
                <Inline content={block.content} preview={preview} />
              </p>
            ) : (
              <div key={at} className="mt-2">
                <List list={block} preview={preview} />
              </div>
            ),
          )}
        </li>
      ))}
    </Tag>
  );
}

export function RichText({
  blocks,
  preview = false,
  className,
}: {
  blocks: RenderBlock[];
  /** The staff preview: links open in a new tab. */
  preview?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'space-y-5 text-body-4 leading-relaxed text-neutral-3 md:text-body-3',
        className,
      )}
    >
      {blocks.map((block, index) => {
        switch (block.kind) {
          case 'paragraph':
            return (
              <p key={index}>
                <Inline content={block.content} preview={preview} />
              </p>
            );
          case 'heading': {
            // Site pages (F15 design 8.3) give headings an id: a fragment link lands below the
            // header and moves focus there.
            const target = block.id ? { id: block.id, tabIndex: -1 } : {};
            return block.level === 2 ? (
              <h2
                key={index}
                {...target}
                className="scroll-mt-24 pt-4 font-heading text-title-2 leading-snug text-neutral-2 md:text-title-1"
              >
                <Inline content={block.content} preview={preview} />
              </h2>
            ) : (
              <h3
                key={index}
                {...target}
                className="scroll-mt-24 pt-2 text-body-2 font-semibold text-neutral-2"
              >
                <Inline content={block.content} preview={preview} />
              </h3>
            );
          }
          case 'list':
            return <List key={index} list={block} preview={preview} />;
          case 'quote':
            return (
              <blockquote
                key={index}
                className="space-y-3 border-l-4 border-brand-strong pl-5 text-neutral-2 italic"
              >
                {block.paragraphs.map((paragraph, at) => (
                  <p key={at}>
                    <Inline content={paragraph.content} preview={preview} />
                  </p>
                ))}
              </blockquote>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}
