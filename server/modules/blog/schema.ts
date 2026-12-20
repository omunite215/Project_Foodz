import { z } from 'zod';
import type { RenderBlock } from '@/lib/content/render';
import { CREDIT_SOURCES, type CreditLine, USABLE_LICENSES } from '@/lib/photo-credit';
import { cleanLine, requiredLine } from '@/server/modules/promotions/text-input';

/*
 * The blog's inputs and answers (F13 brief §5). Every input is strict: a field the browser
 * shouldn't send (`featured`, `version`, `first_published_at`, a cover key) is refused, never
 * ignored. The document is checked by `lib/content/document.ts` in the service.
 */

export const POST_STATES = ['draft', 'scheduled', 'published', 'unpublished', 'deleted'] as const;
export type PostState = (typeof POST_STATES)[number];

export const POST_TABS = [
  'all',
  'draft',
  'scheduled',
  'published',
  'unpublished',
  'deleted',
] as const;
export type PostTab = (typeof POST_TABS)[number];

export const POSTS_PAGE_SIZE = 20;
export const PUBLIC_PAGE_SIZE = 6;
export const TAGS_MAX = 30;
export const POST_TAGS_MAX = 5;

export const BLOG_LIMITS = {
  title: 120,
  titlePublishMin: 5,
  titlePublishMax: 80,
  excerpt: 240,
  excerptPublishMin: 50,
  excerptPublishMax: 200,
  coverAlt: 190,
  creditAuthor: 100,
  creditTitle: 140,
  searchTitle: 100,
  searchTitlePublish: 60,
  searchDescription: 200,
  searchDescriptionMin: 50,
  searchDescriptionMax: 160,
  unpublishReason: 200,
  tagName: 24,
} as const;

const uuid = z.uuid();

// ------------------------------------------------------------------ reads

export const postsQueryInput = z
  .object({
    tab: z.enum(POST_TABS).default('all'),
    q: z.string().max(100).default(''),
    tag: uuid.nullable().default(null),
    page: z.int().min(1).max(1000).default(1),
  })
  .strict();
export type PostsQuery = z.infer<typeof postsQueryInput>;

export const postIdInput = z.object({ postId: uuid }).strict();

// ------------------------------------------------------------------ the save

/** Licenses a credit may name; the refused ones are listed so the answer can say why. */
export const REFUSED_LICENSES = ['CC_BY_NC_ND', 'CC_BY_SA', 'NOT_ALLOWED'] as const;
export const CREDIT_LICENSES = [...USABLE_LICENSES, ...REFUSED_LICENSES] as const;
export type CreditLicenseInput = (typeof CREDIT_LICENSES)[number];

const optionalText = (max: number) => z.string().max(max * 4 + 400);

export const creditInput = z
  .object({
    source: z.enum(CREDIT_SOURCES).nullable(),
    author: optionalText(BLOG_LIMITS.creditAuthor),
    authorUrl: optionalText(512),
    originalUrl: optionalText(512),
    title: optionalText(BLOG_LIMITS.creditTitle),
    license: z.enum(CREDIT_LICENSES).nullable(),
  })
  .strict();
export type CreditInput = z.infer<typeof creditInput>;

export const coverInput = z
  .object({
    /** none: no cover · upload: a BLOG_COVER upload · design-file: keep the seeded cover. */
    kind: z.enum(['none', 'upload', 'design-file']),
    uploadId: uuid.nullable(),
    alt: optionalText(BLOG_LIMITS.coverAlt),
    decorative: z.boolean(),
    credit: creditInput,
  })
  .strict();
export type CoverInput = z.infer<typeof coverInput>;

export const savePostInput = z
  .object({
    postId: uuid.optional(),
    /** The id a new post takes, so a repeated first save finds it instead of making another. */
    newId: uuid,
    expectedVersion: z.int().min(1).optional(),
    /** One per save; the same key again answers the save already made. */
    key: uuid,
    title: optionalText(BLOG_LIMITS.title),
    slug: z.string().max(200),
    excerpt: z.string().max(BLOG_LIMITS.excerpt * 4 + 400),
    document: z.unknown(),
    cover: coverInput,
    tagIds: z.array(uuid).max(20),
    searchTitle: optionalText(BLOG_LIMITS.searchTitle),
    searchDescription: optionalText(BLOG_LIMITS.searchDescription),
  })
  .strict();
export type SavePostInput = z.infer<typeof savePostInput>;

/** The save's text fields once cleaned (`cleanLine`, blank is none). */
export const savedLines = z.object({
  title: cleanLine(BLOG_LIMITS.title, `Keep the title to ${BLOG_LIMITS.title} characters.`),
  excerpt: cleanLine(BLOG_LIMITS.excerpt, `Keep the excerpt to ${BLOG_LIMITS.excerpt} characters.`),
  searchTitle: cleanLine(
    BLOG_LIMITS.searchTitle,
    `Keep the search title to ${BLOG_LIMITS.searchTitle} characters.`,
  ),
  searchDescription: cleanLine(
    BLOG_LIMITS.searchDescription,
    `Keep the search description to ${BLOG_LIMITS.searchDescription} characters.`,
  ),
  coverAlt: cleanLine(
    BLOG_LIMITS.coverAlt,
    `Keep the description to ${BLOG_LIMITS.coverAlt} characters.`,
  ),
  creditAuthor: cleanLine(
    BLOG_LIMITS.creditAuthor,
    `Keep the name to ${BLOG_LIMITS.creditAuthor} characters.`,
  ),
  creditTitle: cleanLine(
    BLOG_LIMITS.creditTitle,
    `Keep the title to ${BLOG_LIMITS.creditTitle} characters.`,
  ),
});

// ------------------------------------------------------------------ state actions

export const versionedPostInput = z
  .object({ postId: uuid, expectedVersion: z.int().min(1) })
  .strict();

export const schedulePostInput = z
  .object({
    postId: uuid,
    expectedVersion: z.int().min(1),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    time: z.string().regex(/^\d{2}:\d{2}$/),
  })
  .strict();

export const unpublishPostInput = z
  .object({
    postId: uuid,
    expectedVersion: z.int().min(1),
    reason: cleanLine(
      BLOG_LIMITS.unpublishReason,
      `Keep the reason to ${BLOG_LIMITS.unpublishReason} characters.`,
    ).optional(),
  })
  .strict();

export const featurePostInput = z.object({ postId: uuid, on: z.boolean() }).strict();

// ------------------------------------------------------------------ tags

export const saveTagInput = z
  .object({
    tagId: uuid.optional(),
    name: requiredLine(
      BLOG_LIMITS.tagName,
      `Keep the tag to ${BLOG_LIMITS.tagName} characters.`,
      'Enter a name for the tag.',
    ).refine((name) => Array.from(name).length >= 2, { message: 'Use at least 2 characters.' }),
    color: z.int().min(1).max(8),
    confirmRename: z.boolean().optional(),
  })
  .strict();

export const tagIdInput = z.object({ tagId: uuid }).strict();

// ------------------------------------------------------------------ answers

export const CHECK_CODES = [
  'TITLE_REQUIRED',
  'TITLE_LENGTH',
  'TITLE_TAKEN',
  'ADDRESS_REQUIRED',
  'EXCERPT_LENGTH',
  'TOO_FEW_WORDS',
  'TAG_REQUIRED',
  'COVER_REQUIRED',
  'COVER_DESCRIPTION_REQUIRED',
  'PICTURE_CREDIT_REQUIRED',
  'PICTURE_NOT_READY',
  'FIELD_TOO_LONG',
  'SEARCH_DESCRIPTION_LENGTH',
  'NO_SEARCH_DESCRIPTION',
  'DESIGN_FILE_COVER',
  'HEADING_SKIPPED',
] as const;
export type CheckCode = (typeof CHECK_CODES)[number];

export type CheckAnchor =
  | 'title'
  | 'address'
  | 'excerpt'
  | 'body'
  | 'tags'
  | 'cover'
  | 'cover:description'
  | 'cover:credit'
  | 'search:title'
  | 'search:description';

export interface PublishCheck {
  code: CheckCode;
  level: 'stop' | 'warning';
  anchor: CheckAnchor;
  /** The checklist's sentence. */
  words: string;
  /** The summary's part: "add a tag". */
  short: string;
  linkTo?: { postId: string; title: string };
}

export interface PublishChecks {
  stops: PublishCheck[];
  warnings: PublishCheck[];
  /** "Not ready to publish: add a tag · add a cover."; null without stops. */
  summary: string | null;
  /** "Ready to publish." · "Ready to publish. 1 thing is worth a look."; null with stops. */
  ready: string | null;
}

export interface TagOption {
  id: string;
  name: string;
  slug: string;
  color: number;
}

export interface TagRow extends TagOption {
  /** Posts carrying it that readers see, and the rest (drafts, scheduled, unpublished). */
  publicPosts: number;
  otherPosts: number;
}

export interface TagsPage {
  rows: TagRow[];
  limit: number;
  canEdit: boolean;
}

export interface PostRow {
  id: string;
  title: string | null;
  slug: string | null;
  state: PostState;
  featured: boolean;
  tags: TagOption[];
  editedAt: string;
  editedBy: string | null;
  scheduledFor: string | null;
  firstPublishedAt: string | null;
}

export interface PostsPage {
  query: PostsQuery;
  rows: PostRow[];
  counts: Record<PostTab, number>;
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  tags: TagOption[];
  canCreate: boolean;
  serverNow: string;
}

export type CoverView =
  | { kind: 'none' }
  | {
      kind: 'upload';
      uploadId: string;
      src: string | null;
      status: 'READY' | 'PENDING' | 'GONE';
      width: number | null;
      height: number | null;
    }
  | { kind: 'design-file'; src: string };

export interface CreditView {
  source: (typeof CREDIT_SOURCES)[number] | null;
  author: string;
  authorUrl: string;
  originalUrl: string;
  title: string;
  license: CreditLicenseInput | null;
}

export interface PostEditorView {
  id: string;
  version: number;
  state: PostState;
  title: string;
  slug: string;
  excerpt: string;
  document: unknown;
  wordCount: number;
  cover: CoverView;
  coverAlt: string;
  coverDecorative: boolean;
  credit: CreditView;
  creditLine: CreditLine | null;
  tagIds: string[];
  searchTitle: string;
  searchDescription: string;
  featured: boolean;
  everPublished: boolean;
  firstPublishedAt: string | null;
  scheduledFor: string | null;
  unpublishedAt: string | null;
  unpublishedReason: string | null;
  deletedAt: string | null;
  editedAt: string;
  editedBy: string | null;
  checks: PublishChecks;
  /** The demo admin and a deleted post. */
  readOnly: boolean;
  canPublish: boolean;
  canDelete: boolean;
  serverNow: string;
  timeZone: string;
}

export interface EditorContext {
  tags: TagOption[];
  canCreateTag: boolean;
}

export interface SavePostResult {
  postId: string;
  version: number;
  created: boolean;
  replayed: boolean;
  /** Text the save cleaned away (invisible characters). */
  cleaned: boolean;
  view: PostEditorView;
}

export interface PostActionResult {
  postId: string;
  notice: string;
  view: PostEditorView;
}

// ------------------------------------------------------------------ what visitors read

export interface PublicCover {
  src: string;
  width: number;
  height: number;
  /** The description, or "" when the cover is decorative. */
  alt: string;
  /** An uploaded file on the storage host (drawn without the image optimiser). */
  remote: boolean;
}

export interface PublicPostCard {
  slug: string;
  title: string;
  excerpt: string;
  cover: PublicCover | null;
  publicFrom: string;
  editedAt: string;
  featured: boolean;
  tags: TagOption[];
  minutes: number;
}

export interface PublicPost extends PublicPostCard {
  blocks: RenderBlock[];
  credit: CreditLine | null;
  searchTitle: string | null;
  searchDescription: string | null;
}

export interface PublicTag extends TagOption {
  postCount: number;
}

export interface PublicPage {
  posts: PublicPostCard[];
  total: number;
  page: number;
  pageCount: number;
  tags: PublicTag[];
  tag: PublicTag | null;
}
