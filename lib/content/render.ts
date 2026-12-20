import { parseContentLink } from '../site-links';

/*
 * The renderer (F13 §2.3, J3.3, J4.4): a stored document to plain data a server component draws
 * with fixed elements. The same allow-list, read leniently: a node, mark or attribute outside it
 * is dropped and reported, never drawn. No attribute comes from the document but `href`, which
 * is parsed again and rebuilt from the parse; a link that fails, or a post that isn't public,
 * becomes its words. No page ever receives an HTML string.
 */

export type ResolvedLink =
  | { kind: 'site' | 'post'; href: string }
  | { kind: 'external'; href: string; domain: string }
  | { kind: 'text'; href: null };

export interface RenderResolver {
  /** `position` counts links in document order from 1. */
  link(href: string, position: number): ResolvedLink;
}

export type RenderText = { kind: 'text'; text: string; bold?: true; italic?: true };
export type RenderInline =
  | RenderText
  | { kind: 'break' }
  | { kind: 'link'; link: ResolvedLink; content: RenderText[] };
export type RenderParagraph = { kind: 'paragraph'; content: RenderInline[] };
export type RenderList = {
  kind: 'list';
  ordered: boolean;
  items: { blocks: (RenderParagraph | RenderList)[] }[];
};
export type RenderBlock =
  | RenderParagraph
  // F15: `id` is added after rendering by `withHeadingIds` (lib/content/anchors.ts), never stored.
  | { kind: 'heading'; level: 2 | 3; content: RenderInline[]; id?: string }
  | RenderList
  | { kind: 'quote'; paragraphs: RenderParagraph[] };

export type DropReport = (part: { kind: string; position: number }) => void;

interface RawNode {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  marks?: unknown;
  content?: unknown;
}

const isRecord = (value: unknown): value is RawNode & Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nodesOf = (value: unknown): (RawNode & Record<string, unknown>)[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** The storefront's resolver: post links only to public posts, everything else as parsed. */
export function storefrontResolver(publicSlugs: ReadonlySet<string>): RenderResolver {
  return {
    link(href) {
      const parsed = parseContentLink(href);
      if (!parsed.ok) return { kind: 'text', href: null };
      const { link } = parsed;
      if (link.kind === 'external') return { kind: 'external', href: link.href, domain: link.host };
      if (link.kind === 'post') {
        return publicSlugs.has(link.slug)
          ? { kind: 'post', href: `/blog/${link.slug}` }
          : { kind: 'text', href: null };
      }
      return { kind: 'site', href: parsed.href };
    },
  };
}

/** Every post address a document links to, so a page can ask which of them are public. */
export function linkedPostSlugs(document: unknown): string[] {
  const slugs = new Set<string>();
  const walk = (node: unknown) => {
    if (!isRecord(node)) return;
    for (const mark of nodesOf(node.marks)) {
      if (mark.type === 'link' && isRecord(mark.attrs) && typeof mark.attrs.href === 'string') {
        const parsed = parseContentLink(mark.attrs.href);
        if (parsed.ok && parsed.link.kind === 'post') slugs.add(parsed.link.slug);
      }
    }
    for (const child of nodesOf(node.content)) walk(child);
  };
  walk(document);
  return [...slugs];
}

export function toRenderBlocks(
  document: unknown,
  resolve: RenderResolver,
  onDrop?: DropReport,
): RenderBlock[] {
  let linkPosition = 0;
  let position = 0;
  const drop = (kind: unknown) =>
    onDrop?.({ kind: typeof kind === 'string' ? kind : 'unknown', position });
  const keepIf = (keep: boolean, kind: unknown) => {
    if (!keep) drop(kind);
    return keep;
  };

  const inline = (content: unknown): RenderInline[] => {
    const out: RenderInline[] = [];
    for (const node of nodesOf(content)) {
      if (node.type === 'hardBreak') {
        out.push({ kind: 'break' });
        continue;
      }
      if (node.type !== 'text' || typeof node.text !== 'string') {
        drop(node.type);
        continue;
      }
      if (node.text.length === 0) continue;
      const piece: RenderText = { kind: 'text', text: node.text };
      let href: string | null = null;
      for (const mark of nodesOf(node.marks)) {
        if (mark.type === 'bold') piece.bold = true;
        else if (mark.type === 'italic') piece.italic = true;
        else if (
          mark.type === 'link' &&
          isRecord(mark.attrs) &&
          typeof mark.attrs.href === 'string'
        ) {
          href = mark.attrs.href;
        } else drop(mark.type);
      }
      if (href === null) {
        out.push(piece);
        continue;
      }
      linkPosition += 1;
      const link = resolve.link(href, linkPosition);
      if (link.kind === 'text') drop('link');
      const last = out.at(-1);
      // Neighbouring text nodes with the same link (a bold word inside it) stay one link.
      if (last?.kind === 'link' && last.link.href === link.href && link.kind !== 'text') {
        last.content.push(piece);
      } else {
        out.push({ kind: 'link', link, content: [piece] });
      }
    }
    return out;
  };

  const paragraph = (node: RawNode): RenderParagraph => ({
    kind: 'paragraph',
    content: inline(node.content),
  });

  const list = (node: RawNode, depth: number): RenderList | null => {
    if (depth > 2) {
      drop('list');
      return null;
    }
    return {
      kind: 'list',
      ordered: node.type === 'orderedList',
      items: nodesOf(node.content)
        .filter((item) => keepIf(item.type === 'listItem', item.type))
        .map((item) => ({
          blocks: nodesOf(item.content).flatMap((child): (RenderParagraph | RenderList)[] => {
            if (child.type === 'paragraph') return [paragraph(child)];
            if (child.type === 'bulletList' || child.type === 'orderedList') {
              const inner = list(child, depth + 1);
              return inner ? [inner] : [];
            }
            drop(child.type);
            return [];
          }),
        })),
    };
  };

  const root = isRecord(document) ? document : {};
  const blocks: RenderBlock[] = [];
  for (const node of nodesOf(root.content)) {
    position += 1;
    switch (node.type) {
      case 'paragraph':
        blocks.push(paragraph(node));
        break;
      case 'heading': {
        const level = isRecord(node.attrs) && node.attrs.level === 3 ? 3 : 2;
        blocks.push({ kind: 'heading', level, content: inline(node.content) });
        break;
      }
      case 'bulletList':
      case 'orderedList': {
        const drawn = list(node, 1);
        if (drawn) blocks.push(drawn);
        break;
      }
      case 'blockquote':
        blocks.push({
          kind: 'quote',
          paragraphs: nodesOf(node.content)
            .filter((child) => keepIf(child.type === 'paragraph', child.type))
            .map(paragraph),
        });
        break;
      default:
        drop(node.type);
    }
  }
  return blocks;
}
