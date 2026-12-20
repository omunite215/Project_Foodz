import type { RenderBlock, RenderInline } from './render';

/*
 * Heading ids (F15 C §3.3): worked out from the heading's text in document order, so the same
 * document always gives the same ids on the server and in the editor. Ids never come from a
 * stored attribute or from the browser.
 */

const ANCHOR_MAX = 60;

/** "Phở 101" → "pho-101"; Korean or Thai only → "section"; a repeat gets "-2", "-3", … */
export function anchorFor(text: string, used: Set<string>): string {
  let base = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, ANCHOR_MAX)
    .replace(/-+$/g, '');
  if (!base) base = 'section';
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
  used.add(id);
  return id;
}

export interface PageHeading {
  id: string;
  text: string;
  level: 2 | 3;
}

interface RawNode {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

const nodesOf = (value: unknown): RawNode[] =>
  Array.isArray(value)
    ? value.filter((node): node is RawNode => typeof node === 'object' && node !== null)
    : [];

function rawText(node: RawNode): string {
  if (node.type === 'text' && typeof node.text === 'string') return node.text;
  if (node.type === 'hardBreak') return ' ';
  return nodesOf(node.content).map(rawText).join('');
}

const levelOf = (node: RawNode): 2 | 3 =>
  typeof node.attrs === 'object' &&
  node.attrs !== null &&
  (node.attrs as { level?: unknown }).level === 3
    ? 3
    : 2;

/** Every heading of a stored document with its id, in order. */
export function headingsOf(document: unknown): PageHeading[] {
  const root = typeof document === 'object' && document !== null ? (document as RawNode) : {};
  const used = new Set<string>();
  return nodesOf(root.content)
    .filter((node) => node.type === 'heading')
    .map((node) => {
      const text = rawText(node).replace(/\s+/g, ' ').trim();
      return { id: anchorFor(text, used), text, level: levelOf(node) };
    });
}

const inlineText = (content: RenderInline[]): string =>
  content
    .map((piece) =>
      piece.kind === 'text'
        ? piece.text
        : piece.kind === 'break'
          ? ' '
          : piece.content.map((part) => part.text).join(''),
    )
    .join('');

/** Adds each heading's id after rendering; the renderer itself is F13's, unchanged. */
export function withHeadingIds(blocks: RenderBlock[]): RenderBlock[] {
  const used = new Set<string>();
  return blocks.map((block) =>
    block.kind === 'heading'
      ? {
          ...block,
          id: anchorFor(inlineText(block.content).replace(/\s+/g, ' ').trim(), used),
        }
      : block,
  );
}
