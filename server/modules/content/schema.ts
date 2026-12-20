import { z } from 'zod';
import {
  type ItemKind,
  type ItemSlug,
  type ItemState,
  itemSlug,
  LEGAL_SLUGS,
} from '@/lib/content/items';
import type { RenderBlock } from '@/lib/content/render';
import type { PageHeading } from '@/lib/content/anchors';
import type { FaqStructure } from '@/lib/content/faq';

export { LEGAL_SLUGS };
export const legalSlugSchema = z.enum(LEGAL_SLUGS);
export type LegalSlug = z.infer<typeof legalSlugSchema>;

export const contentBlockSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('heading'),
    level: z.union([z.literal(2), z.literal(3)]),
    text: z.string(),
  }),
  z.object({ type: z.literal('paragraph'), text: z.string() }),
  z.object({ type: z.literal('list'), items: z.array(z.string()) }),
]);
export type ContentBlock = z.infer<typeof contentBlockSchema>;

export const legalPageSchema = z.object({
  slug: legalSlugSchema,
  title: z.string(),
  version: z.int().positive(),
  publishedAt: z.iso.datetime(),
  blocks: z.array(contentBlockSchema),
});
export type LegalPage = z.infer<typeof legalPageSchema>;

// ------------------------------------------------------------------ stored editor document

// The subset of the editor's JSON (TipTap / ProseMirror) that the partner app's plain pages
// render. Anything else in a stored document is dropped rather than rendered.
interface EditorNode {
  type?: unknown;
  text?: unknown;
  attrs?: { level?: unknown } | null;
  content?: unknown;
}

const nodesOf = (value: unknown): EditorNode[] =>
  Array.isArray(value)
    ? value.filter((node): node is EditorNode => typeof node === 'object' && node !== null)
    : [];

/** The plain text of a node: its text children joined, marks ignored. */
function textOf(node: EditorNode): string {
  if (node.type === 'text' && typeof node.text === 'string') return node.text;
  return nodesOf(node.content).map(textOf).join('');
}

/** Turns a stored document into the blocks a page renders as plain elements. */
export function toContentBlocks(document: unknown): ContentBlock[] {
  const root = typeof document === 'object' && document !== null ? (document as EditorNode) : {};
  const blocks: ContentBlock[] = [];
  for (const node of nodesOf(root.content)) {
    if (node.type === 'heading') {
      const level = node.attrs?.level === 3 ? 3 : 2;
      const text = textOf(node).trim();
      if (text) blocks.push({ type: 'heading', level, text });
    } else if (node.type === 'paragraph') {
      const text = textOf(node).trim();
      if (text) blocks.push({ type: 'paragraph', text });
    } else if (node.type === 'bulletList' || node.type === 'orderedList') {
      const items = nodesOf(node.content)
        .map((item) => textOf(item).trim())
        .filter(Boolean);
      if (items.length) blocks.push({ type: 'list', items });
    }
  }
  return blocks;
}

// ------------------------------------------------------------------ public pages (F15 §5)

export interface PublicPage {
  slug: ItemSlug;
  title: string;
  version: number;
  publishedAt: string;
  firstPublishedAt: string;
  searchTitle: string | null;
  searchDescription: string | null;
  blocks: RenderBlock[];
  headings: PageHeading[];
  faq: FaqStructure | null;
}

export interface SiteTexts {
  homeTitle: string;
  description: string;
  picture: { url: string; alt: string; width: number; height: number } | null;
}

// ------------------------------------------------------------------ staff inputs (C §4)

const expectedVersion = z.int().min(1).max(2_000_000_000);

export const itemInput = z.object({ slug: itemSlug }).strict();
export const versionInput = z
  .object({ slug: itemSlug, version: z.int().min(1).max(100_000) })
  .strict();

/** A page sends `title`, `document` and the search fields; a site text sends `values`. */
export const autosaveInput = z
  .object({
    slug: itemSlug,
    expectedVersion,
    title: z.string().max(480).optional(),
    document: z.unknown().optional(),
    values: z.unknown().optional(),
    searchTitle: z.string().max(480).nullable().optional(),
    searchDescription: z.string().max(1280).nullable().optional(),
  })
  .strict();

export const publishInput = z
  .object({
    slug: itemSlug,
    expectedVersion,
    expectedLiveVersion: z.int().min(1).max(2_000_000_000).nullable(),
    idempotencyKey: z.uuid(),
    stepUp: z.unknown().optional(),
  })
  .strict();

export const discardInput = z.object({ slug: itemSlug, expectedVersion }).strict();
export const restoreInput = z
  .object({ slug: itemSlug, expectedVersion, version: z.int().min(1).max(100_000) })
  .strict();
export const attachPictureInput = z.object({ expectedVersion, uploadId: z.uuid() }).strict();

// ------------------------------------------------------------------ staff views

export interface ContentCheck {
  code: string;
  level: 'stop' | 'warning';
  field?: string;
  words: string;
}

export interface ContentListRow {
  slug: ItemSlug;
  kind: ItemKind;
  name: string;
  path: string;
  adminPath: string;
  legal: boolean;
  state: ItemState;
  liveVersion: number | null;
  publishedAt: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

export interface ContentList {
  rows: ContentListRow[];
  readOnly: boolean;
}

interface ItemViewBase {
  slug: ItemSlug;
  name: string;
  path: string;
  legal: boolean;
  version: number;
  hasChanges: boolean;
  restoredFrom: number | null;
  liveVersion: number | null;
  publishedAt: string | null;
  updatedAt: string;
  updatedBy: string | null;
  checks: ContentCheck[];
  readOnly: boolean;
  /** This viewer may publish this item (legal pages: ADMIN only). */
  canPublish: boolean;
  /** Publishing asks for an authenticator code first (legal pages). */
  needsCode: boolean;
  serverNow: string;
}

export interface PageItemView extends ItemViewBase {
  kind: 'PAGE';
  title: string;
  document: unknown;
  searchTitle: string | null;
  searchDescription: string | null;
  searchAllowed: boolean;
  words: number;
}

export interface SiteTextView extends ItemViewBase {
  kind: 'SITE_TEXT';
  values: Record<string, unknown>;
  picture: { url: string; width: number | null; height: number | null } | null;
}

export type ItemView = PageItemView | SiteTextView;

export interface VersionView {
  version: number;
  title: string;
  publishedAt: string;
  publishedBy: string | null;
  how: string;
  words: number | null;
  restoredFrom: number | null;
  live: boolean;
}

export interface ContentWriteResult {
  version: number;
  hasChanges: boolean;
  checks: ContentCheck[];
  published?: { version: number; how: string; path: string };
}
