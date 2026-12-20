import 'server-only';
import { freePostAddress, POST_ADDRESS_WORDS, postAddressProblem } from '@/lib/blog-address';
import { slugify } from '@/lib/dish-address';
import { checkDocument, EMPTY_DOCUMENT } from '@/lib/content/document';
import { linkedPostSlugs, storefrontResolver, toRenderBlocks } from '@/lib/content/render';
import { creditLineOf, parseCreditLink } from '@/lib/photo-credit';
import { CONTENT_LINK_WORDS } from '@/lib/site-links';
import { clockAt } from '@/server/security/rate-limit';
import { resolveStoreTime } from '@/lib/store-time';
import { can, type Permission } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import { AppError, demoReadOnly, forbidden, invalidInput, notFound } from '@/server/errors';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { getStoreStatus } from '@/server/modules/menu/service';
import { takeAttempt, takeAttempts } from '@/server/security/rate-limit';
import { publicUrl } from '@/server/storage/s3';
import * as repo from './repo';
import { headingLevels, isDue, publishChecks, stateOf, storedCreditOf } from './rules';
import {
  type CoverView,
  type CreditView,
  type EditorContext,
  featurePostInput,
  type PostActionResult,
  type PostEditorView,
  type PostRow,
  type PostsPage,
  type PostState,
  postIdInput,
  type PublishChecks,
  POST_TAGS_MAX,
  POSTS_PAGE_SIZE,
  postsQueryInput,
  REFUSED_LICENSES,
  savedLines,
  savePostInput,
  type SavePostResult,
  schedulePostInput,
  saveTagInput,
  tagIdInput,
  TAGS_MAX,
  type TagOption,
  type TagsPage,
  unpublishPostInput,
  versionedPostInput,
} from './schema';

/*
 * The blog's staff side (F13 brief §5): every action checks the permission again here, writes
 * as the caller (the database's policies admit CONTENT_EDITOR, a real ADMIN and the platform
 * only), refuses a stale version, and audits without body or credit text.
 */

export const READ_ONLY_WORDS = 'Read-only in the demo';
const AUDIT_EVERY_MS = 10 * 60_000;
const SCHEDULE_LEAD_MS = 5 * 60_000;
const UPLOAD_FRESH_MS = 24 * 60 * 60_000;

type BlogVerb = NonNullable<Permission['blog']>[number];

export function authorize(actor: UserActor, verb: BlogVerb, write: boolean) {
  if (!can(actor.role, { blog: [verb] })) throw forbidden();
  if (write && actor.isDemo) throw demoReadOnly(READ_ONLY_WORDS);
}

const refusal = (
  code: AppError['code'],
  message: string,
  status: number,
  details?: Record<string, unknown>,
) => new AppError(code, message, status, details ? { details } : {});

const titleOf = (title: string | null) => title ?? 'Untitled post';

async function storeZone(now: Date) {
  try {
    return (await getStoreStatus(now)).timeZone;
  } catch {
    return 'America/New_York';
  }
}

// ------------------------------------------------------------------ views

function coverOf(post: repo.PostRecord): CoverView {
  if (post.coverUpload) {
    const status = post.coverUpload.status;
    return {
      kind: 'upload',
      uploadId: post.coverUpload.id,
      src: status === 'READY' ? publicUrl(post.coverUpload.key) : null,
      status: status === 'READY' ? 'READY' : status === 'PENDING' ? 'PENDING' : 'GONE',
      width: post.coverUpload.width,
      height: post.coverUpload.height,
    };
  }
  if (post.coverKey) return { kind: 'design-file', src: post.coverKey };
  return { kind: 'none' };
}

function creditOf(post: repo.PostRecord): CreditView {
  return {
    source: post.creditSource,
    author: post.creditAuthor ?? '',
    authorUrl: post.creditAuthorUrl ?? '',
    originalUrl: post.creditOriginalUrl ?? '',
    title: post.creditTitle ?? '',
    license: post.creditLicense,
  };
}

const tagsOf = (post: repo.PostRecord): TagOption[] => post.tags.map((row) => row.tag);

async function checksFor(ctx: DbContext, post: repo.PostRecord, now: Date): Promise<PublishChecks> {
  const holder = post.title ? await repo.titleHolder(ctx, post.title, post.id) : null;
  return publishChecks({
    title: post.title,
    slug: post.slug,
    excerpt: post.excerpt,
    words: post.wordCount,
    headings: headingLevels(post.content),
    tagCount: post.tags.length,
    cover: (() => {
      const cover = coverOf(post);
      return cover.kind === 'upload' ? { kind: 'upload', status: cover.status } : cover;
    })(),
    coverAlt: post.coverAlt,
    coverDecorative: post.coverDecorative,
    credit: creditOf(post),
    searchTitle: post.searchTitle,
    searchDescription: post.searchDescription,
    titleTaken: holder?.title
      ? { postId: holder.id, title: holder.title, state: stateOf(holder, now) }
      : null,
  });
}

async function editorView(
  ctx: DbContext,
  actor: UserActor,
  post: repo.PostRecord,
  now: Date,
  timeZone: string,
): Promise<PostEditorView> {
  const state = stateOf(post, now);
  const names = await repo.staffNames(ctx, [post.updatedById ?? post.authorId]);
  const credit = creditOf(post);
  const canWrite = !actor.isDemo && can(actor.role, { blog: ['update'] });
  return {
    id: post.id,
    version: post.version,
    state,
    title: post.title ?? '',
    slug: post.slug ?? '',
    excerpt: post.excerpt ?? '',
    document: post.content ?? EMPTY_DOCUMENT,
    wordCount: post.wordCount,
    cover: coverOf(post),
    coverAlt: post.coverAlt ?? '',
    coverDecorative: post.coverDecorative,
    credit,
    creditLine: post.coverUpload ? creditLineOf(storedCreditOf(credit), 'cropped') : null,
    tagIds: post.tags.map((row) => row.tag.id),
    searchTitle: post.searchTitle ?? '',
    searchDescription: post.searchDescription ?? '',
    featured: post.featured,
    everPublished: post.firstPublishedAt !== null,
    firstPublishedAt: post.firstPublishedAt?.toISOString() ?? null,
    scheduledFor: post.scheduledFor?.toISOString() ?? null,
    unpublishedAt: post.unpublishedAt?.toISOString() ?? null,
    unpublishedReason: post.unpublishedReason,
    deletedAt: post.deletedAt?.toISOString() ?? null,
    editedAt: post.editedAt.toISOString(),
    editedBy: names.get(post.updatedById ?? post.authorId) ?? null,
    checks: await checksFor(ctx, post, now),
    readOnly: !canWrite || state === 'deleted',
    canPublish: canWrite && can(actor.role, { blog: ['publish'] }),
    canDelete: canWrite && can(actor.role, { blog: ['delete'] }),
    serverNow: now.toISOString(),
    timeZone,
  };
}

async function viewIn(ctx: DbContext, actor: UserActor, id: string, now: Date, zone: string) {
  const post = await repo.findPost(ctx, id);
  if (!post) throw notFound('That post');
  return editorView(ctx, actor, post, now, zone);
}

// ------------------------------------------------------------------ reads

export async function getPostsPage(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<PostsPage> {
  authorize(actor, 'read', false);
  const query = postsQueryInput.parse(rawInput);
  return runAs(actor, async (ctx) => {
    const q = query.q.trim().length >= 2 ? query.q.trim() : '';
    // One query at a time on the transaction.
    const counts = await repo.countByTab(ctx, now);
    const list = await repo.listPostIds(ctx, { ...query, q, pageSize: POSTS_PAGE_SIZE }, now);
    const tags = await repo.listTags(ctx);
    const posts = await repo.findPosts(ctx, list.ids);
    const byId = new Map(posts.map((post) => [post.id, post]));
    const ordered = list.ids.flatMap((id) => {
      const post = byId.get(id);
      return post ? [post] : [];
    });
    const names = await repo.staffNames(
      ctx,
      ordered.map((post) => post.updatedById ?? post.authorId),
    );
    const rows: PostRow[] = ordered.map((post) => ({
      id: post.id,
      title: post.title,
      slug: post.slug,
      state: stateOf(post, now),
      featured: post.featured,
      tags: tagsOf(post),
      editedAt: post.editedAt.toISOString(),
      editedBy: names.get(post.updatedById ?? post.authorId) ?? null,
      scheduledFor: post.scheduledFor?.toISOString() ?? null,
      firstPublishedAt: post.firstPublishedAt?.toISOString() ?? null,
    }));
    const pageCount = Math.max(1, Math.ceil(list.total / POSTS_PAGE_SIZE));
    return {
      query: { ...query, q },
      rows,
      counts: {
        all: counts.all,
        draft: counts.draft,
        scheduled: counts.scheduled,
        published: counts.published,
        unpublished: counts.unpublished,
        deleted: counts.deleted,
      },
      total: list.total,
      page: query.page,
      pageCount,
      pageSize: POSTS_PAGE_SIZE,
      tags,
      canCreate: !actor.isDemo && can(actor.role, { blog: ['create'] }),
      serverNow: now.toISOString(),
    };
  });
}

export async function getPostEditor(actor: UserActor, rawInput: unknown, now = new Date()) {
  authorize(actor, 'read', false);
  const { postId } = postIdInput.parse(rawInput);
  const zone = await storeZone(now);
  return runAs(actor, (ctx) => viewIn(ctx, actor, postId, now, zone));
}

/**
 * The staff preview (F13 design 6): the saved post drawn as readers would see it, links to posts
 * that aren't public drawn as text, with the tags it carries.
 */
export async function getPostPreview(actor: UserActor, rawInput: unknown, now = new Date()) {
  authorize(actor, 'read', false);
  const { postId } = postIdInput.parse(rawInput);
  const zone = await storeZone(now);
  return runAs(actor, async (ctx) => {
    const view = await viewIn(ctx, actor, postId, now, zone);
    const linked = await repo.publicSlugsIn(ctx, linkedPostSlugs(view.document));
    const tags = await repo.findTags(ctx, view.tagIds);
    const order = new Map(view.tagIds.map((id, index) => [id, index]));
    return {
      view,
      blocks: toRenderBlocks(view.document, storefrontResolver(linked)),
      tags: tags.toSorted((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)),
    };
  });
}

export async function getEditorContext(actor: UserActor): Promise<EditorContext> {
  authorize(actor, 'read', false);
  const tags = await runAs(actor, (ctx) => repo.listTags(ctx));
  return { tags, canCreateTag: !actor.isDemo && can(actor.role, { blog: ['update'] }) };
}

// ------------------------------------------------------------------ the save

type Problem = { code: string; words: string; suggestion?: string };

const problemError = (field: string, problem: Problem) =>
  new AppError('INVALID_INPUT', problem.words, 422, {
    fieldErrors: { [field]: [problem.words] },
    details: { problems: [{ field, ...problem }] },
  });

const LICENSE_REFUSALS: Record<(typeof REFUSED_LICENSES)[number], string> = {
  CC_BY_NC_ND: "CC BY-NC and CC BY-ND pictures can't be used: Foodz is a business.",
  CC_BY_SA:
    "CC BY-SA pictures can't be used here: we'd have to share our crop under the same license.",
  NOT_ALLOWED:
    'We can only use pictures we own or whose license allows this. Find another picture.',
};

const isRefusedLicense = (license: string): license is (typeof REFUSED_LICENSES)[number] =>
  REFUSED_LICENSES.some((refused) => refused === license);

/** A credit link, checked: empty is none, anything else must be an https address. */
function creditLink(raw: string, field: string) {
  const value = raw.trim();
  if (!value) return null;
  const parsed = parseCreditLink(value);
  if (!parsed) {
    throw problemError(`cover.credit.${field}`, {
      code: 'LINK_INVALID',
      words: 'Links must start with https://.',
    });
  }
  return parsed;
}

/** The credit as stored: links checked, the license the source implies, the rest cleaned. */
function storedCreditFields(input: ReturnType<typeof savePostInput.parse>['cover']['credit']) {
  const lines = savedLines.pick({ creditAuthor: true, creditTitle: true }).safeParse({
    creditAuthor: input.author,
    creditTitle: input.title,
  });
  if (!lines.success) {
    const issue = lines.error.issues[0];
    throw problemError(`cover.credit.${String(issue?.path[0] ?? 'author')}`, {
      code: 'FIELD_TOO_LONG',
      words: issue?.message ?? 'Too long.',
    });
  }
  const license = input.license;
  if (license && isRefusedLicense(license)) {
    throw problemError('cover.credit.license', {
      code: 'LICENSE_NOT_ALLOWED',
      words: LICENSE_REFUSALS[license],
    });
  }
  const source = input.source;
  const author = source === 'OWN' ? 'Foodz' : lines.data.creditAuthor;
  const usable =
    source === 'UNSPLASH'
      ? 'UNSPLASH'
      : source === 'PEXELS'
        ? 'PEXELS'
        : source === 'OWN' || source === null
          ? null
          : license === 'CC0_1_0' || license === 'CC_BY_2_0' || license === 'CC_BY_4_0'
            ? license
            : null;
  return {
    creditSource: source,
    creditAuthor: source ? author : null,
    creditAuthorUrl: source && source !== 'OWN' ? creditLink(input.authorUrl, 'authorUrl') : null,
    creditOriginalUrl:
      source && source !== 'OWN' ? creditLink(input.originalUrl, 'originalUrl') : null,
    creditTitle:
      source && source !== 'OWN' && source !== 'UNSPLASH' && source !== 'PEXELS'
        ? lines.data.creditTitle
        : null,
    creditLicense: usable,
  } as const;
}

function documentError(
  problem: Extract<ReturnType<typeof checkDocument>, { ok: false }>['problem'],
) {
  switch (problem.code) {
    case 'DOCUMENT_INVALID':
      return new AppError('DOCUMENT_INVALID', problem.words, 422, {
        details: { part: problem.part },
      });
    case 'DOCUMENT_TOO_LONG':
      return new AppError('DOCUMENT_TOO_LONG', problem.words, 422, {
        details: { reason: problem.reason, ...(problem.count ? { words: problem.count } : {}) },
      });
    case 'LINK_NOT_ALLOWED': {
      const words = `We removed a link that isn't allowed: ${problem.href}. The text stays.`;
      return new AppError('LINK_NOT_ALLOWED', words, 422, {
        details: {
          href: problem.href,
          position: problem.position,
          words: CONTENT_LINK_WORDS[problem.problem](problem.href),
        },
      });
    }
    default:
      return invalidInput('That post could not be saved.');
  }
}

async function staleError(ctx: DbContext, id: string, zone: string) {
  const latest = await repo.findPost(ctx, id);
  if (!latest) return notFound('That post');
  const names = await repo.staffNames(ctx, [latest.updatedById ?? latest.authorId]);
  const by = names.get(latest.updatedById ?? latest.authorId) ?? 'Someone';
  const at = clockAt(latest.editedAt, zone);
  return new AppError(
    'STALE_VERSION',
    `${by} saved changes to this post at ${at}. Reload to see them; your last change isn't saved yet.`,
    409,
    { details: { by, at: latest.editedAt.toISOString(), latestVersion: latest.version } },
  );
}

/** A scheduled post whose time came: its publication becomes its own before any other write. */
async function settleDue(ctx: DbContext, post: repo.PostRecord, now: Date) {
  if (!isDue(post, now) || !post.scheduledFor) return post;
  const done = await repo.updatePost(ctx, post.id, post.version, {
    firstPublishedAt: post.scheduledFor,
    scheduledFor: null,
    scheduledById: null,
  });
  if (!done) return post;
  return (await repo.findPost(ctx, post.id)) ?? post;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const changedFields = (before: repo.PostRecord | null, after: repo.PostRecord) => {
  if (!before) return [];
  const fields: string[] = [];
  if (before.title !== after.title) fields.push('title');
  if (before.slug !== after.slug) fields.push('address');
  if (before.excerpt !== after.excerpt) fields.push('excerpt');
  if (!same(before.content, after.content)) fields.push('body');
  if (
    before.coverUploadId !== after.coverUploadId ||
    before.coverKey !== after.coverKey ||
    before.coverAlt !== after.coverAlt ||
    before.coverDecorative !== after.coverDecorative
  ) {
    fields.push('cover');
  }
  if (
    before.creditSource !== after.creditSource ||
    before.creditAuthor !== after.creditAuthor ||
    before.creditAuthorUrl !== after.creditAuthorUrl ||
    before.creditOriginalUrl !== after.creditOriginalUrl ||
    before.creditTitle !== after.creditTitle ||
    before.creditLicense !== after.creditLicense
  ) {
    fields.push('credit');
  }
  if (
    !same(
      tagsOf(before).map((tag) => tag.id),
      tagsOf(after).map((tag) => tag.id),
    )
  )
    fields.push('tags');
  if (
    before.searchTitle !== after.searchTitle ||
    before.searchDescription !== after.searchDescription
  ) {
    fields.push('search');
  }
  return fields;
};

export async function savePost(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<SavePostResult> {
  const input = savePostInput.parse(rawInput);
  authorize(actor, 'update', true);
  if (!input.postId) authorize(actor, 'create', true);
  if (input.postId && input.expectedVersion === undefined) {
    throw invalidInput('Reload the post and try again.');
  }
  // A first save makes a post, so it also counts against the account's new posts (F13 F7).
  await takeAttempts([
    {
      policy: 'blog.autosave-post',
      key: `user:${actor.userId}:post:${input.postId ?? input.newId}`,
    },
    ...(input.postId ? [] : [{ policy: 'blog.create' as const, key: `user:${actor.userId}` }]),
  ]);

  const lines = savedLines
    .pick({
      title: true,
      excerpt: true,
      searchTitle: true,
      searchDescription: true,
      coverAlt: true,
    })
    .safeParse({
      title: input.title,
      excerpt: input.excerpt,
      searchTitle: input.searchTitle,
      searchDescription: input.searchDescription,
      coverAlt: input.cover.alt,
    });
  if (!lines.success) {
    const issue = lines.error.issues[0];
    const field = String(issue?.path[0] ?? 'title');
    throw problemError(field, { code: 'FIELD_TOO_LONG', words: issue?.message ?? 'Too long.' });
  }
  const checked = checkDocument(input.document);
  if (!checked.ok) throw documentError(checked.problem);

  const slugInput = input.slug.trim().toLowerCase();
  const slug = slugInput === '' ? null : slugInput;
  if (slug) {
    const problem = postAddressProblem(slug);
    if (problem) {
      throw problemError('slug', {
        code: problem === 'SLUG_LENGTH' ? 'SLUG_INVALID' : problem,
        words: POST_ADDRESS_WORDS[problem](slug),
      });
    }
  }
  const tagIds = [...new Set(input.tagIds)];
  if (tagIds.length > POST_TAGS_MAX) {
    throw problemError('tags', { code: 'TOO_MANY_TAGS', words: 'Posts can have up to 5 tags.' });
  }
  const credit = storedCreditFields(input.cover.credit);
  const decorative = input.cover.kind === 'none' ? true : input.cover.decorative;
  const coverAlt = decorative ? null : lines.data.coverAlt;
  const zone = await storeZone(now);

  return runAs(actor, async (ctx) => {
    let before: repo.PostRecord | null = null;
    if (input.postId) {
      await repo.lockPost(ctx, input.postId);
      const found = await repo.findPost(ctx, input.postId);
      if (!found) throw notFound('That post');
      if (found.lastSaveKey === input.key) {
        return {
          postId: found.id,
          version: found.version,
          created: false,
          replayed: true,
          cleaned: false,
          view: await editorView(ctx, actor, found, now, zone),
        };
      }
      if (found.deletedAt) {
        throw refusal('INVALID_STATE', 'This draft was deleted. Restore it to keep editing.', 409);
      }
      if (found.version !== input.expectedVersion) throw await staleError(ctx, found.id, zone);
      before = await settleDue(ctx, found, now);
      if (before.firstPublishedAt && slug !== before.slug) {
        throw new AppError(
          'FIELD_NOT_ALLOWED',
          'A published post keeps its address, so links to it keep working.',
          422,
          { fieldErrors: { slug: ['A published post keeps its address.'] } },
        );
      }
    } else {
      const existing = await repo.findPost(ctx, input.newId);
      if (existing) {
        if (existing.createdKey !== input.key || existing.authorId !== actor.userId) {
          throw refusal('CONFLICT', 'That post already exists. Reload and try again.', 409);
        }
        return {
          postId: existing.id,
          version: existing.version,
          created: true,
          replayed: true,
          cleaned: false,
          view: await editorView(ctx, actor, existing, now, zone),
        };
      }
    }

    if (slug && slug !== before?.slug) {
      const holder = await repo.slugHolder(ctx, slug, before?.id ?? null);
      if (holder) {
        const taken = await repo.slugsLike(ctx, slug);
        const suggestion = freePostAddress(slug, (candidate) => taken.has(candidate)) ?? undefined;
        const words = holder.deletedAt
          ? `/blog/${slug} belongs to a deleted draft. Restore it, or choose another.`
          : `/blog/${slug} is ${titleOf(holder.title)}'s address.${suggestion ? ` Try ${suggestion}, or change the title.` : ' Choose another.'}`;
        throw problemError('slug', { code: 'SLUG_TAKEN', words, suggestion });
      }
    }
    const tags = await repo.findTags(ctx, tagIds);
    if (tags.length !== tagIds.length) {
      throw problemError('tags', {
        code: 'TAG_NOT_FOUND',
        words: 'One of those tags was deleted. Choose another.',
      });
    }

    // The cover (§3.4): the actor's own fresh BLOG_COVER upload, or the one the post has.
    let coverUploadId: string | null = null;
    let coverKey: string | null = null;
    if (input.cover.kind === 'upload') {
      const uploadId = input.cover.uploadId;
      if (!uploadId)
        throw problemError('cover', { code: 'PICTURE_NOT_FOUND', words: PICTURE_GONE });
      if (uploadId === before?.coverUploadId) {
        coverUploadId = uploadId;
      } else {
        const upload = await repo.findUpload(ctx, uploadId);
        const usable =
          upload &&
          upload.ownerId === actor.userId &&
          upload.purpose === 'BLOG_COVER' &&
          upload.bucket === 'PUBLIC' &&
          (upload.status === 'READY' || upload.status === 'PENDING') &&
          now.getTime() - upload.createdAt.getTime() < UPLOAD_FRESH_MS &&
          upload.blogCovers.every((post) => post.id === before?.id);
        if (!usable)
          throw problemError('cover', { code: 'PICTURE_NOT_FOUND', words: PICTURE_GONE });
        coverUploadId = uploadId;
      }
    } else if (input.cover.kind === 'design-file') {
      if (!before?.coverKey) {
        throw new AppError(
          'FIELD_NOT_ALLOWED',
          'From the original design file. Its source is unknown, so replace it before launch.',
          422,
          { fieldErrors: { cover: ['Upload a cover.'] } },
        );
      }
      coverKey = before.coverKey;
    }

    const fields = {
      title: lines.data.title,
      slug,
      excerpt: lines.data.excerpt,
      content: checked.document,
      wordCount: checked.words,
      coverUploadId,
      coverKey,
      coverAlt,
      coverDecorative: decorative,
      ...(coverUploadId ? credit : NO_CREDIT),
      searchTitle: lines.data.searchTitle,
      searchDescription: lines.data.searchDescription,
      updatedById: actor.userId,
      editedAt: now,
      updatedAt: now,
      lastSaveKey: input.key,
    };

    let postId: string;
    if (before) {
      const done = await repo.updatePost(ctx, before.id, before.version, fields);
      if (!done) throw await staleError(ctx, before.id, zone);
      postId = before.id;
    } else {
      postId = (
        await repo.createPost(ctx, {
          id: input.newId,
          ...fields,
          authorId: actor.userId,
          createdKey: input.key,
        })
      ).id;
    }
    await repo.setPostTags(ctx, postId, tagIds);
    const after = await repo.findPost(ctx, postId);
    if (!after) throw notFound('That post');

    // A post readers see (or will at its time) stays complete: its save runs the checks.
    const state = stateOf(after, now);
    if (state === 'published' || state === 'scheduled') {
      const checks = await checksFor(ctx, after, now);
      if (checks.stops.length) {
        throw refusal('NOT_READY_TO_PUBLISH', checks.summary ?? 'Not ready to publish.', 409, {
          checks: checks.stops,
        });
      }
    }

    if (!before) {
      await audit(ctx, { action: 'blog.post-created', targetType: 'blog_post', targetId: postId });
    } else {
      const changed = changedFields(before, after);
      const last = before.auditedAt?.getTime() ?? 0;
      // What readers see (or will at its time) changes in place, so every such save is audited;
      // only drafts are coalesced to one entry per 10 minutes.
      const live = state === 'published' || state === 'scheduled';
      if (changed.length && (live || now.getTime() - last >= AUDIT_EVERY_MS)) {
        await audit(ctx, {
          action: 'blog.post-edited',
          targetType: 'blog_post',
          targetId: postId,
          data: { fields: changed, version: after.version },
        });
        await repo.markAudited(ctx, postId, now);
      }
    }
    const final = (await repo.findPost(ctx, postId)) ?? after;
    return {
      postId,
      version: final.version,
      created: !before,
      replayed: false,
      cleaned: checked.cleaned,
      view: await editorView(ctx, actor, final, now, zone),
    };
  });
}

const PICTURE_GONE = "That picture isn't available any more. Upload it again.";
const NO_CREDIT = {
  creditSource: null,
  creditAuthor: null,
  creditAuthorUrl: null,
  creditOriginalUrl: null,
  creditTitle: null,
  creditLicense: null,
} as const;

// ------------------------------------------------------------------ state actions

interface StateStep {
  actor: UserActor;
  postId: string;
  expectedVersion: number | null;
  verb: BlogVerb;
  now: Date;
  /** Same-title publishes take the names lock first. */
  names?: boolean;
  run: (
    ctx: DbContext,
    post: repo.PostRecord,
    state: PostState,
    zone: string,
  ) => Promise<{
    data: Parameters<typeof repo.updatePost>[3];
    audit: { action: string; data?: Record<string, string | number | boolean | null> };
    notice: string;
    before?: () => Promise<void>;
  }>;
}

async function stateStep(step: StateStep): Promise<PostActionResult> {
  authorize(step.actor, step.verb, true);
  const zone = await storeZone(step.now);
  return runAs(step.actor, async (ctx) => {
    if (step.names) await repo.lockNames(ctx);
    await repo.lockPost(ctx, step.postId);
    let post = await repo.findPost(ctx, step.postId);
    if (!post) throw notFound('That post');
    if (step.expectedVersion !== null && post.version !== step.expectedVersion) {
      throw await staleError(ctx, post.id, zone);
    }
    post = await settleDue(ctx, post, step.now);
    const state = stateOf(post, step.now);
    const plan = await step.run(ctx, post, state, zone);
    await plan.before?.();
    const done = await repo.updatePost(ctx, post.id, post.version, {
      ...plan.data,
      updatedById: step.actor.userId,
      editedAt: step.now,
      updatedAt: step.now,
    });
    if (!done) throw await staleError(ctx, post.id, zone);
    await audit(ctx, {
      action: plan.audit.action,
      targetType: 'blog_post',
      targetId: post.id,
      ...(plan.audit.data ? { data: plan.audit.data } : {}),
    });
    return {
      postId: post.id,
      notice: plan.notice,
      view: await viewIn(ctx, step.actor, post.id, step.now, zone),
    };
  });
}

async function requireReady(ctx: DbContext, post: repo.PostRecord, now: Date) {
  const checks = await checksFor(ctx, post, now);
  if (checks.stops.length) {
    throw refusal('NOT_READY_TO_PUBLISH', checks.summary ?? 'Not ready to publish.', 409, {
      checks: checks.stops,
    });
  }
}

function scheduledWords(post: repo.PostRecord, zone: string) {
  const at = post.scheduledFor;
  if (!at) return 'It is scheduled.';
  const day = at.toLocaleDateString('en-US', {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  return `It's scheduled for ${day}, ${clockAt(at, zone)}. Change the time or cancel the schedule first.`;
}

const DELETED_WORDS = 'This draft was deleted. Restore it first.';

export async function publishPost(actor: UserActor, rawInput: unknown, now = new Date()) {
  const input = versionedPostInput.parse(rawInput);
  return stateStep({
    actor,
    postId: input.postId,
    expectedVersion: input.expectedVersion,
    verb: 'publish',
    now,
    names: true,
    async run(ctx, post, state, zone) {
      if (state === 'deleted') throw refusal('INVALID_STATE', DELETED_WORDS, 409);
      if (state === 'scheduled') throw refusal('INVALID_STATE', scheduledWords(post, zone), 409);
      if (state === 'published')
        throw refusal('INVALID_STATE', 'This post is already published.', 409);
      if (state === 'unpublished') {
        throw refusal('INVALID_STATE', 'This post was unpublished. Republish it instead.', 409);
      }
      await requireReady(ctx, post, now);
      return {
        data: { firstPublishedAt: now },
        audit: { action: 'blog.post-published', data: { how: 'NOW' } },
        notice: `${titleOf(post.title)} is published.`,
      };
    },
  });
}

export async function republishPost(actor: UserActor, rawInput: unknown, now = new Date()) {
  const input = versionedPostInput.parse(rawInput);
  return stateStep({
    actor,
    postId: input.postId,
    expectedVersion: input.expectedVersion,
    verb: 'publish',
    now,
    names: true,
    async run(ctx, post, state) {
      if (state !== 'unpublished') {
        throw refusal('INVALID_STATE', 'Only unpublished posts can be republished.', 409);
      }
      await requireReady(ctx, post, now);
      return {
        data: { unpublishedAt: null, unpublishedById: null, unpublishedReason: null },
        audit: { action: 'blog.post-republished' },
        notice: `${titleOf(post.title)} is back on the blog.`,
      };
    },
  });
}

export async function schedulePost(actor: UserActor, rawInput: unknown, now = new Date()) {
  const input = schedulePostInput.parse(rawInput);
  return stateStep({
    actor,
    postId: input.postId,
    expectedVersion: input.expectedVersion,
    verb: 'publish',
    now,
    names: true,
    async run(ctx, post, state, zone) {
      if (state === 'deleted') throw refusal('INVALID_STATE', DELETED_WORDS, 409);
      if (state !== 'draft' && state !== 'scheduled') {
        throw refusal(
          'INVALID_STATE',
          'Only drafts that have never been published can be scheduled.',
          409,
        );
      }
      const wall = resolveStoreTime(input.date, input.time, zone);
      if (!wall.ok) {
        const words =
          wall.code === 'TIME_DOES_NOT_EXIST'
            ? `${input.time} doesn't happen on that day: the clocks go forward. Try ${wall.firstValid}.`
            : `${input.time} happens twice that day: the clocks go back. Pick another time.`;
        throw problemError('time', { code: wall.code, words });
      }
      if (wall.at.getTime() < now.getTime() + SCHEDULE_LEAD_MS) {
        throw problemError('time', {
          code: 'SCHEDULE_INVALID',
          words: 'Pick a time at least 5 minutes from now.',
        });
      }
      await requireReady(ctx, post, now);
      const when = `${wall.at.toLocaleDateString('en-US', { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric' })}, ${clockAt(wall.at, zone)}`;
      return {
        data: { scheduledFor: wall.at, scheduledById: actor.userId },
        audit: {
          action: 'blog.post-scheduled',
          data: { at: wall.at.toISOString(), changed: state === 'scheduled' },
        },
        notice: `${titleOf(post.title)} is scheduled for ${when}.`,
      };
    },
  });
}

export async function cancelSchedule(actor: UserActor, rawInput: unknown, now = new Date()) {
  const input = versionedPostInput.parse(rawInput);
  return stateStep({
    actor,
    postId: input.postId,
    expectedVersion: input.expectedVersion,
    verb: 'publish',
    now,
    async run(_ctx, post, state) {
      if (state !== 'scheduled') {
        throw refusal(
          'INVALID_STATE',
          "This post isn't scheduled, so there's nothing to cancel.",
          409,
        );
      }
      return {
        data: { scheduledFor: null, scheduledById: null },
        audit: { action: 'blog.post-schedule-cancelled' },
        notice: `The schedule for ${titleOf(post.title)} is cancelled. It's a draft again.`,
      };
    },
  });
}

export async function unpublishPost(actor: UserActor, rawInput: unknown, now = new Date()) {
  const input = unpublishPostInput.parse(rawInput);
  authorize(actor, 'publish', true);
  const attempt = await takeAttempt('blog.unpublish', `user:${actor.userId}`);
  if (attempt.consumed === 5) {
    logger.warn(
      { alert: 'blog.unpublish-many', userId: actor.userId },
      'five unpublishes in an hour',
    );
  }
  return stateStep({
    actor,
    postId: input.postId,
    expectedVersion: input.expectedVersion,
    verb: 'publish',
    now,
    async run(_ctx, post, state) {
      if (state !== 'published') {
        throw refusal(
          'POST_NOT_PUBLISHED',
          "This post isn't published, so there's nothing to unpublish.",
          409,
        );
      }
      const reason = input.reason ?? null;
      return {
        data: {
          unpublishedAt: now,
          unpublishedById: actor.userId,
          unpublishedReason: reason,
          featured: false,
        },
        audit: { action: 'blog.post-unpublished', data: { reasonGiven: reason !== null } },
        notice: `${titleOf(post.title)} is unpublished. Its address shows "not found" now.`,
      };
    },
  });
}

export async function featurePost(actor: UserActor, rawInput: unknown, now = new Date()) {
  const input = featurePostInput.parse(rawInput);
  return stateStep({
    actor,
    postId: input.postId,
    expectedVersion: null,
    verb: 'publish',
    now,
    async run(ctx, post, state) {
      if (input.on) {
        if (state !== 'published') {
          throw refusal('POST_NOT_PUBLISHED', 'Only published posts can be featured.', 409);
        }
        return {
          data: { featured: true },
          before: () => repo.clearFeatured(ctx, post.id),
          audit: { action: 'blog.post-featured' },
          notice: `${titleOf(post.title)} is the featured post.`,
        };
      }
      if (!post.featured) {
        throw refusal('POST_NOT_PUBLISHED', `${titleOf(post.title)} isn't featured.`, 409);
      }
      return {
        data: { featured: false },
        audit: { action: 'blog.post-unfeatured' },
        notice: `${titleOf(post.title)} isn't featured any more.`,
      };
    },
  });
}

export async function deletePostDraft(actor: UserActor, rawInput: unknown, now = new Date()) {
  const input = versionedPostInput.parse(rawInput);
  return stateStep({
    actor,
    postId: input.postId,
    expectedVersion: input.expectedVersion,
    verb: 'delete',
    now,
    async run(_ctx, post, state) {
      if (post.firstPublishedAt) {
        throw refusal(
          'POST_WAS_PUBLISHED',
          'Posts that have been on the blog are kept, with their address, for the record. Unpublish it instead.',
          409,
          { closeOnly: true },
        );
      }
      if (state === 'deleted')
        throw refusal('INVALID_STATE', 'This draft is already deleted.', 409);
      return {
        data: {
          deletedAt: now,
          deletedById: actor.userId,
          scheduledFor: null,
          scheduledById: null,
        },
        audit: { action: 'blog.post-deleted' },
        notice: `${titleOf(post.title)} is deleted. You can restore it from Recently deleted.`,
      };
    },
  });
}

export async function restoreDeletedPost(actor: UserActor, rawInput: unknown, now = new Date()) {
  const input = postIdInput.parse(rawInput);
  return stateStep({
    actor,
    postId: input.postId,
    expectedVersion: null,
    verb: 'delete',
    now,
    async run(_ctx, post, state) {
      if (state !== 'deleted') throw refusal('INVALID_STATE', "This post isn't deleted.", 409);
      return {
        data: { deletedAt: null, deletedById: null },
        audit: { action: 'blog.post-undeleted' },
        notice: `${titleOf(post.title)} is restored as a draft.`,
      };
    },
  });
}

// ------------------------------------------------------------------ tags (A150, §4.14)

export async function getTagsPage(actor: UserActor, now = new Date()): Promise<TagsPage> {
  authorize(actor, 'read', false);
  return runAs(actor, async (ctx) => {
    const tags = await repo.listTags(ctx);
    const usage = await repo.tagUsage(ctx, now);
    const byTag = new Map(usage.map((row) => [row.tag_id, row]));
    return {
      rows: tags.map((tag) => ({
        id: tag.id,
        name: tag.name,
        slug: tag.slug,
        color: tag.color,
        publicPosts: byTag.get(tag.id)?.public_posts ?? 0,
        otherPosts: byTag.get(tag.id)?.other_posts ?? 0,
      })),
      limit: TAGS_MAX,
      canEdit: !actor.isDemo && can(actor.role, { blog: ['update'] }),
    };
  });
}

const TAG_TAKEN = (name: string) => `${name} is already a tag.`;

export async function saveTag(actor: UserActor, rawInput: unknown, now = new Date()) {
  const input = saveTagInput.parse(rawInput);
  authorize(actor, 'update', true);
  return runAs(actor, async (ctx) => {
    const holder = await repo.tagNameHolder(ctx, input.name, input.tagId ?? null);
    if (holder) throw problemError('name', { code: 'TAG_TAKEN', words: TAG_TAKEN(holder.name) });
    if (!input.tagId) {
      if ((await repo.countTags(ctx)) >= TAGS_MAX) {
        throw refusal(
          'TAG_LIMIT',
          'The blog has 30 tags, the most it can have. Delete one first.',
          409,
        );
      }
      const base = slugify(input.name) || 'tag';
      const taken = await repo.tagSlugsLike(ctx, base);
      let slug = base.length >= 2 ? base : `${base}-tag`;
      for (let n = 2; taken.has(slug) && n < 100; n++) slug = `${base}-${n}`;
      const tag = await repo.createTag(ctx, { name: input.name, slug, color: input.color });
      await audit(ctx, {
        action: 'blog.tag-created',
        targetType: 'tag',
        targetId: tag.id,
        data: { name: tag.name },
      });
      return { tag, notice: `${tag.name} is a tag now.` };
    }
    const current = await repo.findTag(ctx, input.tagId);
    if (!current) throw notFound('That tag');
    if (current.name !== input.name && !input.confirmRename) {
      const usage = (await repo.tagUsage(ctx, now)).find((row) => row.tag_id === current.id);
      const shown = usage?.public_posts ?? 0;
      const other = usage?.other_posts ?? 0;
      throw refusal(
        'RENAME_CONFIRM_NEEDED',
        `Rename ${current.name} to ${input.name}? It shows on ${shown} published ${shown === 1 ? 'post' : 'posts'} and ${other} ${other === 1 ? 'other' : 'others'}. Its address stays the same.`,
        409,
        { publicPosts: shown, otherPosts: other },
      );
    }
    const tag = await repo.updateTag(ctx, current.id, { name: input.name, color: input.color });
    await audit(ctx, {
      action: current.name !== input.name ? 'blog.tag-renamed' : 'blog.tag-recoloured',
      targetType: 'tag',
      targetId: tag.id,
      data: { from: current.name, to: tag.name, color: tag.color },
    });
    return { tag, notice: `${tag.name} is saved.` };
  });
}

export async function deleteTag(actor: UserActor, rawInput: unknown) {
  const input = tagIdInput.parse(rawInput);
  authorize(actor, 'delete', true);
  return runAs(actor, async (ctx) => {
    const tag = await repo.findTag(ctx, input.tagId);
    if (!tag) throw notFound('That tag');
    const left = await repo.postLeftWithoutTags(ctx, tag.id);
    if (left) {
      throw refusal(
        'TAG_LAST_ON_POST',
        `${titleOf(left.title)} would have no tag left. Give it another tag first.`,
        409,
        { post: { id: left.id, title: titleOf(left.title) } },
      );
    }
    await repo.deleteTag(ctx, tag.id);
    await audit(ctx, {
      action: 'blog.tag-deleted',
      targetType: 'tag',
      targetId: tag.id,
      data: { name: tag.name },
    });
    return { tagId: tag.id, notice: `${tag.name} is deleted.` };
  });
}
