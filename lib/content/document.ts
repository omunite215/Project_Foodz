import { z } from 'zod';
import { type ContentLinkOptions, type ContentLinkProblem, parseContentLink } from '../site-links';

/*
 * The stored document (F13 §2.1, J3): ProseMirror-shaped JSON restricted to what the editor's
 * toolbar offers: paragraphs, headings 2 and 3, bullet and numbered lists two levels deep,
 * quotes, and text that is bold, italic or a link, with line breaks. Zod is the authority on
 * write: anything else is refused (DOCUMENT_INVALID), never dropped. Pure, so the editor and the
 * server use the same rules and the same words.
 */

export const DOC_LIMITS = {
  words: 5000,
  bytes: 204_800,
  blocks: 2000,
  listItems: 200,
  quoteParagraphs: 50,
  textChars: 10_000,
  wordsToPublish: 100,
  wordsPerMinute: 225,
} as const;

// Control and invisible format characters go (the two joiners some scripts need stay); spaces
// are kept as typed (J5.2).
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/gu;
export const cleanBodyText = (raw: string) =>
  raw
    .normalize('NFC')
    .replace(CONTROL_OR_FORMAT, (char) =>
      char === '‌' || char === '‍' ? char : char === '\t' ? ' ' : '',
    );

const markSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('bold') }).strict(),
  z.object({ type: z.literal('italic') }).strict(),
  z
    .object({
      type: z.literal('link'),
      attrs: z.object({ href: z.string().min(1).max(2048) }).strict(),
    })
    .strict(),
]);

const textSchema = z
  .object({
    type: z.literal('text'),
    text: z.string().max(DOC_LIMITS.textChars).transform(cleanBodyText),
    marks: z
      .array(markSchema)
      .max(3)
      .refine((marks) => new Set(marks.map((mark) => mark.type)).size === marks.length, {
        message: 'each mark once',
      })
      .optional(),
  })
  .strict();
const hardBreakSchema = z.object({ type: z.literal('hardBreak') }).strict();
const inlineSchema = z.discriminatedUnion('type', [textSchema, hardBreakSchema]);

const paragraphSchema = z
  .object({ type: z.literal('paragraph'), content: z.array(inlineSchema).max(2000).optional() })
  .strict();
const headingSchema = z
  .object({
    type: z.literal('heading'),
    attrs: z.object({ level: z.union([z.literal(2), z.literal(3)]) }).strict(),
    content: z.array(inlineSchema).max(500).optional(),
  })
  .strict();

const innerItemSchema = z
  .object({ type: z.literal('listItem'), content: z.array(paragraphSchema).min(1).max(20) })
  .strict();
const innerListSchema = <T extends 'bulletList' | 'orderedList'>(type: T) =>
  z
    .object({
      type: z.literal(type),
      content: z.array(innerItemSchema).min(1).max(DOC_LIMITS.listItems),
    })
    .strict();
const listItemSchema = z
  .object({
    type: z.literal('listItem'),
    content: z
      .array(
        z.union([paragraphSchema, innerListSchema('bulletList'), innerListSchema('orderedList')]),
      )
      .min(1)
      .max(21)
      .refine(
        (children) =>
          children[0]?.type === 'paragraph' &&
          children.filter((child) => child.type !== 'paragraph').length <= 1,
        { message: 'a list item starts with a paragraph and holds at most one list' },
      ),
  })
  .strict();
const listSchema = <T extends 'bulletList' | 'orderedList'>(type: T) =>
  z
    .object({
      type: z.literal(type),
      content: z.array(listItemSchema).min(1).max(DOC_LIMITS.listItems),
    })
    .strict();
const blockquoteSchema = z
  .object({
    type: z.literal('blockquote'),
    content: z.array(paragraphSchema).min(1).max(DOC_LIMITS.quoteParagraphs),
  })
  .strict();

const blockSchema = z.discriminatedUnion('type', [
  paragraphSchema,
  headingSchema,
  listSchema('bulletList'),
  listSchema('orderedList'),
  blockquoteSchema,
]);

export const storedDocumentSchema = z
  .object({ type: z.literal('doc'), content: z.array(blockSchema).max(DOC_LIMITS.blocks) })
  .strict();
export type StoredDocument = z.infer<typeof storedDocumentSchema>;
export type StoredBlock = StoredDocument['content'][number];
type StoredInline = z.infer<typeof inlineSchema>;
type StoredParagraph = z.infer<typeof paragraphSchema>;

export const EMPTY_DOCUMENT: StoredDocument = { type: 'doc', content: [] };

// ------------------------------------------------------------------ profiles (F15 C §3.1)

/**
 * The limits a document is checked against. Posts keep F13's; site pages (F15) hold more words,
 * no picture (the allow-list never had one) and take the two partner pages and strict section
 * anchors as links.
 */
export interface DocumentProfile {
  name: 'post' | 'page';
  words: number;
  bytes: number;
  wordsToPublish: number;
  blocks: number;
  links: ContentLinkOptions;
}

export const POST_PROFILE: DocumentProfile = {
  name: 'post',
  words: DOC_LIMITS.words,
  bytes: DOC_LIMITS.bytes,
  wordsToPublish: DOC_LIMITS.wordsToPublish,
  blocks: DOC_LIMITS.blocks,
  links: {},
};

export const PAGE_PROFILE: DocumentProfile = {
  name: 'page',
  words: 15_000,
  bytes: 409_600,
  wordsToPublish: 30,
  blocks: 4000,
  links: { partnerPages: true, anchors: 'strict' },
};

const pageDocumentSchema = z
  .object({ type: z.literal('doc'), content: z.array(blockSchema).max(PAGE_PROFILE.blocks) })
  .strict();

const schemaFor = (profile: DocumentProfile) =>
  profile.name === 'page' ? pageDocumentSchema : storedDocumentSchema;

// ------------------------------------------------------------------ friendly refusals

interface RawNode {
  type?: unknown;
  attrs?: unknown;
  marks?: unknown;
  content?: unknown;
  [key: string]: unknown;
}

const isRecord = (value: unknown): value is RawNode =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const NODE_NAMES: Record<string, string> = {
  table: 'a table',
  tableRow: 'a table',
  tableCell: 'a table',
  tableHeader: 'a table',
  codeBlock: 'code',
  code: 'code',
  image: 'a picture from another site',
  underline: 'underlined text',
  textStyle: 'coloured or styled text',
  highlight: 'coloured or styled text',
  strike: 'crossed-out text',
  horizontalRule: 'a dividing line',
};
const ATTRIBUTE_PART = "a style or setting the blog doesn't use";
const UNKNOWN_PART = "something the blog doesn't use";
const BLOCKS = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'blockquote']);
const NODE_KEYS = new Set(['type', 'attrs', 'content', 'marks', 'text']);

/** The first part a save can't keep, in words ("a heading level 1"), or null. */
export function unsupportedPart(document: unknown): string | null {
  if (!isRecord(document) || document.type !== 'doc') return UNKNOWN_PART;
  const visit = (node: unknown, listDepth: number): string | null => {
    if (!isRecord(node) || typeof node.type !== 'string') return UNKNOWN_PART;
    const named = NODE_NAMES[node.type];
    if (named) return named;
    if (Object.keys(node).some((key) => !NODE_KEYS.has(key))) return ATTRIBUTE_PART;
    if (node.type === 'heading') {
      const level = isRecord(node.attrs) ? node.attrs.level : undefined;
      if (level !== 2 && level !== 3) {
        return typeof level === 'number' ? `a heading level ${level}` : ATTRIBUTE_PART;
      }
      if (isRecord(node.attrs) && Object.keys(node.attrs).length > 1) return ATTRIBUTE_PART;
    } else if (node.attrs !== undefined) {
      if (node.type !== 'link') return ATTRIBUTE_PART;
    }
    let depth = listDepth;
    if (node.type === 'bulletList' || node.type === 'orderedList') {
      depth += 1;
      if (depth > 2) return 'a list inside a list inside a list';
    }
    if (Array.isArray(node.marks)) {
      for (const mark of node.marks) {
        if (!isRecord(mark) || typeof mark.type !== 'string') return UNKNOWN_PART;
        if (NODE_NAMES[mark.type]) return NODE_NAMES[mark.type] ?? UNKNOWN_PART;
        if (mark.type === 'link') {
          const attrs = isRecord(mark.attrs) ? mark.attrs : {};
          if (Object.keys(attrs).some((key) => key !== 'href')) return ATTRIBUTE_PART;
        } else if (mark.type !== 'bold' && mark.type !== 'italic') {
          return UNKNOWN_PART;
        } else if (mark.attrs !== undefined) {
          return ATTRIBUTE_PART;
        }
      }
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        const found = visit(child, depth);
        if (found) return found;
      }
    }
    return null;
  };
  if (!Array.isArray(document.content)) return UNKNOWN_PART;
  for (const block of document.content) {
    if (isRecord(block) && typeof block.type === 'string' && !BLOCKS.has(block.type)) {
      return NODE_NAMES[block.type] ?? UNKNOWN_PART;
    }
    const found = visit(block, 0);
    if (found) return found;
  }
  return null;
}

/** "Part of the post couldn't be saved (a heading level 1). We kept your text; …" */
export const documentInvalidWords = (part: string) =>
  `Part of the post couldn't be saved (${part}). We kept your text; try the last change again.`;
export const TOO_MANY_WORDS = 'Posts can be up to 5,000 words. Split it into two.';
export const TOO_MANY_BYTES = 'This post is too long to save. Split it into two.';
export const pageInvalidWords = (part: string) =>
  `Part of the page couldn't be saved (${part}). Pages hold text and links only. We kept your text; try the last change again.`;
export const PAGE_TOO_MANY_WORDS = 'Pages can be up to 15,000 words.';
export const PAGE_TOO_MANY_BYTES =
  'This page is too long to save. Shorten it, or move part of it to another page.';

const wordsFor = (profile: DocumentProfile) =>
  profile.name === 'page'
    ? { invalid: pageInvalidWords, words: PAGE_TOO_MANY_WORDS, bytes: PAGE_TOO_MANY_BYTES }
    : { invalid: documentInvalidWords, words: TOO_MANY_WORDS, bytes: TOO_MANY_BYTES };

// ------------------------------------------------------------------ text and words

function inlineText(content: readonly StoredInline[] | undefined): string {
  return (content ?? []).map((node) => (node.type === 'text' ? node.text : '\n')).join('');
}

function blockTexts(block: StoredBlock): string[] {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return [inlineText(block.content)];
    case 'blockquote':
      return block.content.map((paragraph) => inlineText(paragraph.content));
    case 'bulletList':
    case 'orderedList':
      return block.content.flatMap((item) =>
        item.content.flatMap((child) =>
          child.type === 'paragraph'
            ? [inlineText(child.content)]
            : child.content.flatMap((inner) =>
                inner.content.map((paragraph) => inlineText(paragraph.content)),
              ),
        ),
      );
    default:
      return [];
  }
}

/** The document's words: a newline between blocks and for each line break. */
export function plainText(document: unknown): string {
  const parsed = storedDocumentSchema.safeParse(document);
  if (!parsed.success) return '';
  return parsed.data.content.flatMap(blockTexts).join('\n');
}

const WORD = /[\p{L}\p{N}]/u;
/** Tokens split on whitespace that hold a letter or a digit. */
export function countWords(text: string): number {
  let count = 0;
  for (const token of text.split(/\s+/)) if (WORD.test(token)) count += 1;
  return count;
}

/** "3 min read" for 640 words. */
export const readingMinutes = (words: number) =>
  Math.max(1, Math.round(words / DOC_LIMITS.wordsPerMinute));

/** The size Postgres stores for this JSON as text (`jsonb::text` adds a space after `:` and `,`). */
export function storedBytes(value: unknown): number {
  const json = JSON.stringify(value) ?? '';
  let extra = 0;
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      extra += Math.max(0, node.length - 1);
      for (const item of node) walk(item);
    } else if (isRecord(node)) {
      const keys = Object.keys(node).filter((key) => node[key] !== undefined);
      extra += keys.length + Math.max(0, keys.length - 1);
      for (const key of keys) walk(node[key]);
    }
  };
  walk(value);
  return new TextEncoder().encode(json).length + extra;
}

/** Every link's href in document order. */
export function linksOf(document: StoredDocument): string[] {
  const hrefs: string[] = [];
  const inline = (content: readonly StoredInline[] | undefined) => {
    for (const node of content ?? []) {
      if (node.type !== 'text') continue;
      for (const mark of node.marks ?? []) if (mark.type === 'link') hrefs.push(mark.attrs.href);
    }
  };
  const paragraphs = (list: readonly StoredParagraph[]) => {
    for (const paragraph of list) inline(paragraph.content);
  };
  for (const block of document.content) {
    if (block.type === 'paragraph' || block.type === 'heading') inline(block.content);
    else if (block.type === 'blockquote') paragraphs(block.content);
    else {
      for (const item of block.content) {
        for (const child of item.content) {
          if (child.type === 'paragraph') inline(child.content);
          else for (const inner of child.content) paragraphs(inner.content);
        }
      }
    }
  }
  return hrefs;
}

// ------------------------------------------------------------------ the write check

export type DocumentProblem =
  | { code: 'DOCUMENT_INVALID'; part: string; words: string }
  | { code: 'DOCUMENT_TOO_LONG'; reason: 'words' | 'bytes'; words: string; count?: number }
  | {
      code: 'LINK_NOT_ALLOWED';
      href: string;
      position: number;
      problem: ContentLinkProblem;
    };

export type DocumentCheck =
  | { ok: true; document: StoredDocument; words: number; cleaned: boolean }
  | { ok: false; problem: DocumentProblem };

/** Removes text nodes that cleaning left empty; true when any went. */
function dropEmptyText(document: StoredDocument): boolean {
  let cleaned = false;
  const keep = (content: StoredInline[] | undefined) => {
    if (!content) return content;
    const next = content.filter((node) => node.type !== 'text' || node.text.length > 0);
    if (next.length !== content.length) cleaned = true;
    return next;
  };
  const fix = (paragraph: { content?: StoredInline[] }) => {
    if (paragraph.content) paragraph.content = keep(paragraph.content);
  };
  for (const block of document.content) {
    if (block.type === 'paragraph' || block.type === 'heading') fix(block);
    else if (block.type === 'blockquote') block.content.forEach(fix);
    else {
      for (const item of block.content) {
        for (const child of item.content) {
          if (child.type === 'paragraph') fix(child);
          else for (const inner of child.content) inner.content.forEach(fix);
        }
      }
    }
  }
  return cleaned;
}

/**
 * The save's check (§2.1): the size first, then the allow-list (refused with the part's name),
 * then every link, then the word count. Returns the cleaned document and its words.
 */
export function checkDocument(
  raw: unknown,
  profile: DocumentProfile = POST_PROFILE,
): DocumentCheck {
  const words$ = wordsFor(profile);
  if (storedBytes(raw) > profile.bytes) {
    return {
      ok: false,
      problem: { code: 'DOCUMENT_TOO_LONG', reason: 'bytes', words: words$.bytes },
    };
  }
  const part = unsupportedPart(raw);
  const parsed = schemaFor(profile).safeParse(raw);
  if (part || !parsed.success) {
    const name = part ?? UNKNOWN_PART;
    return {
      ok: false,
      problem: { code: 'DOCUMENT_INVALID', part: name, words: words$.invalid(name) },
    };
  }
  const document = parsed.data;
  const cleaned = dropEmptyText(document);
  const hrefs = linksOf(document);
  for (const [index, href] of hrefs.entries()) {
    const link = parseContentLink(href, profile.links);
    if (!link.ok) {
      return {
        ok: false,
        problem: { code: 'LINK_NOT_ALLOWED', href, position: index + 1, problem: link.problem },
      };
    }
  }
  const words = countWords(plainText(document));
  if (words > profile.words) {
    return {
      ok: false,
      problem: { code: 'DOCUMENT_TOO_LONG', reason: 'words', words: words$.words, count: words },
    };
  }
  if (storedBytes(document) > profile.bytes) {
    return {
      ok: false,
      problem: { code: 'DOCUMENT_TOO_LONG', reason: 'bytes', words: words$.bytes },
    };
  }
  return { ok: true, document, words, cleaned };
}

// ------------------------------------------------------------------ the editor's JSON

// The editor library's default attributes that carry nothing (design B8).
const LINK_DEFAULTS: Record<string, readonly (string | null)[]> = {
  target: [null, '_blank'],
  rel: [null, 'noopener noreferrer nofollow', 'noopener noreferrer'],
  class: [null],
  title: [null],
};

/**
 * The editor's JSON to the stored form: drops only the library's empty defaults (a link's
 * `target`, `rel`, `class` and `title`, a numbered list's `start: 1` and `type: null`) and leaves
 * anything else in, so the server still refuses it.
 */
export function editorToStored(json: unknown): unknown {
  if (Array.isArray(json)) return json.map(editorToStored);
  if (!isRecord(json)) return json;
  const out: RawNode = {};
  for (const [key, value] of Object.entries(json)) {
    if (value === undefined) continue;
    out[key] = key === 'attrs' || key === 'marks' ? value : editorToStored(value);
  }
  if (Array.isArray(out.marks)) {
    out.marks = out.marks.map((mark: unknown) => {
      if (!isRecord(mark) || mark.type !== 'link' || !isRecord(mark.attrs)) return mark;
      const attrs: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(mark.attrs)) {
        const defaults = LINK_DEFAULTS[key];
        if (
          defaults &&
          (value === undefined ||
            ((typeof value === 'string' || value === null) && defaults.includes(value)))
        )
          continue;
        attrs[key] = value;
      }
      return { ...mark, attrs };
    });
  }
  if (isRecord(out.attrs)) {
    const attrs: Record<string, unknown> = { ...out.attrs };
    if (out.type === 'orderedList') {
      if (attrs.start === 1) delete attrs.start;
      if (attrs.type === null) delete attrs.type;
    }
    if (out.type === 'paragraph' || out.type === 'heading') {
      if (attrs.textAlign === null) delete attrs.textAlign;
    }
    if (Object.keys(attrs).length === 0) delete out.attrs;
    else out.attrs = attrs;
  }
  return out;
}
