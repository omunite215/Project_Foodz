import 'server-only';
import { headingsOf } from '@/lib/content/anchors';
import { checkDocument, countWords, PAGE_PROFILE, plainText } from '@/lib/content/document';
import {
  isItemSlug,
  isLegalSlug,
  isPageSlug,
  itemState,
  ITEMS,
  ITEM_SLUGS,
  type ItemSlug,
  type PageSlug,
} from '@/lib/content/items';
import {
  cleanSiteLine,
  contactSettings,
  contactValues,
  searchSettings,
  searchValues,
} from '@/lib/content/site-texts';
import { CONTENT_LINK_WORDS } from '@/lib/site-links';
import { can, type Permission } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import {
  AppError,
  type AppErrorCode,
  demoReadOnly,
  forbidden,
  invalidInput,
  notFound,
} from '@/server/errors';
import { audit } from '@/server/modules/audit/service';
import { passStepUp, stepUpFreshUntilFor } from '@/server/modules/staff/service';
import { enforceRateLimit, takeAttempt } from '@/server/security/rate-limit';
import { publicUrl } from '@/server/storage/s3';
import { expireContentCache } from './cache';
import { pageChecks, siteTextChecks, stopsOf } from './checks';
import * as repo from './repo';
import {
  attachPictureInput,
  autosaveInput,
  type ContentCheck,
  type ContentList,
  type ContentWriteResult,
  discardInput,
  itemInput,
  type ItemView,
  publishInput,
  restoreInput,
  versionInput,
  type VersionView,
} from './schema';

// ------------------------------------------------------------------ staff: who may

export const READ_ONLY_WORDS = 'Read-only in the demo';
type ContentVerb = NonNullable<Permission['content']>[number];

export function authorize(actor: UserActor, verb: ContentVerb, write: boolean) {
  if (!can(actor.role, { content: [verb] })) throw forbidden();
  if (write && actor.isDemo) throw demoReadOnly(READ_ONLY_WORDS);
}

const canPublish = (actor: UserActor, slug: ItemSlug) =>
  !actor.isDemo &&
  can(actor.role, { content: ['publish'] }) &&
  (!isLegalSlug(slug) || can(actor.role, { content: ['publish-legal'] }));

// ------------------------------------------------------------------ staff: reads

/** A stored JSON object's fields; anything else reads as no fields. */
const fieldsOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

const LINKABLE: readonly PageSlug[] = ['faq', 'about', 'refund-policy', 'terms', 'privacy'];

async function liveAnchors(ctx: DbContext) {
  const rows = await repo.findPublicItems(ctx, LINKABLE);
  const anchors: Partial<Record<PageSlug, string[]>> = {};
  for (const slug of LINKABLE) {
    const row = rows.find((candidate) => candidate.slug === slug);
    if (row) anchors[slug] = headingsOf(row.content).map((heading) => heading.id);
  }
  return anchors;
}

/** Rows in the list's order, unknown slugs dropped. */
function inOrder<T extends { slug: string }>(rows: T[]): (T & { slug: ItemSlug })[] {
  const known = rows.flatMap((row) => {
    const { slug } = row;
    return isItemSlug(slug) ? [{ ...row, slug }] : [];
  });
  return ITEM_SLUGS.flatMap((slug) => known.filter((row) => row.slug === slug));
}

async function checksOf(ctx: DbContext, row: repo.ItemRow): Promise<ContentCheck[]> {
  if (isPageSlug(row.slug)) {
    return pageChecks({
      slug: row.slug,
      title: row.title,
      document: row.working_copy,
      searchTitle: row.search_title,
      searchDescription: row.search_description,
      liveAnchors: await liveAnchors(ctx),
    });
  }
  return isItemSlug(row.slug) ? siteTextChecks(row.slug, row.working_copy) : [];
}

export async function getContentList(actor: UserActor): Promise<ContentList> {
  authorize(actor, 'read', false);
  return runAs(actor, async (ctx) => {
    if (actor.isDemo) {
      const states = await repo.itemStates(ctx);
      return {
        readOnly: true,
        rows: inOrder(states).map((row) => {
          const item = ITEMS[row.slug];
          return {
            slug: item.slug,
            kind: item.kind,
            name: item.name,
            path: item.path,
            adminPath: item.adminPath,
            legal: item.legal,
            state: itemState({ hasLive: row.has_live, hasChanges: row.has_changes }, actor),
            liveVersion: row.live_version,
            publishedAt: row.published_at?.toISOString() ?? null,
            updatedAt: row.updated_at.toISOString(),
            updatedBy: null,
          };
        }),
      };
    }
    const rows = await repo.listItems(ctx);
    const names = await repo.staffNames(
      ctx,
      rows.flatMap((row) => (row.updated_by ? [row.updated_by] : [])),
    );
    return {
      readOnly: false,
      rows: inOrder(rows).map((row) => {
        const item = ITEMS[row.slug];
        return {
          slug: item.slug,
          kind: item.kind,
          name: item.name,
          path: item.path,
          adminPath: item.adminPath,
          legal: item.legal,
          state: itemState(
            { hasLive: row.live_version !== null, hasChanges: row.has_changes },
            actor,
          ),
          liveVersion: row.live_version,
          publishedAt: row.published_at?.toISOString() ?? null,
          updatedAt: row.updated_at.toISOString(),
          updatedBy: row.updated_by ? (names.get(row.updated_by) ?? null) : null,
        };
      }),
    };
  });
}

/** An item for its editor. The demo admin sees the live version, never the working copy. */
async function itemView(ctx: DbContext, actor: UserActor, slug: ItemSlug): Promise<ItemView> {
  const item = ITEMS[slug];
  const base = {
    slug,
    name: item.name,
    path: item.path,
    legal: item.legal,
    readOnly: actor.isDemo,
    canPublish: canPublish(actor, slug),
    needsCode: item.legal,
    serverNow: new Date().toISOString(),
  };
  if (actor.isDemo) {
    const live = await repo.findPublicItem(ctx, slug);
    const common = {
      ...base,
      version: 0,
      hasChanges: false,
      restoredFrom: null,
      liveVersion: live?.version ?? null,
      publishedAt: live?.published_at.toISOString() ?? null,
      updatedAt: (live?.published_at ?? new Date(0)).toISOString(),
      updatedBy: null,
      checks: [],
    };
    if (item.kind === 'PAGE') {
      return {
        ...common,
        kind: 'PAGE',
        title: live?.title ?? item.name,
        document: live?.content ?? { type: 'doc', content: [] },
        searchTitle: live?.search_title ?? null,
        searchDescription: live?.search_description ?? null,
        searchAllowed: slug !== 'partner-terms',
        words: countWords(plainText(live?.content)),
      };
    }
    return {
      ...common,
      kind: 'SITE_TEXT',
      values: fieldsOf(live?.content),
      picture: null,
    };
  }
  const row = await repo.findItem(ctx, slug);
  if (!row) throw notFound('That page');
  const names = row.updated_by ? await repo.staffNames(ctx, [row.updated_by]) : new Map();
  const common = {
    ...base,
    version: row.version,
    hasChanges: row.has_changes,
    restoredFrom: row.restored_from,
    liveVersion: row.live_version,
    publishedAt: row.published_at?.toISOString() ?? null,
    updatedAt: row.updated_at.toISOString(),
    updatedBy: row.updated_by ? (names.get(row.updated_by) ?? null) : null,
    checks: await checksOf(ctx, row),
  };
  if (item.kind === 'PAGE') {
    return {
      ...common,
      kind: 'PAGE',
      title: row.title,
      document: row.working_copy,
      searchTitle: row.search_title,
      searchDescription: row.search_description,
      searchAllowed: slug !== 'partner-terms',
      words: countWords(plainText(row.working_copy)),
    };
  }
  const values = fieldsOf(row.working_copy);
  let picture = null;
  const { uploadId } = fieldsOf(values.picture);
  if (typeof uploadId === 'string') {
    const upload = await repo.findSharingUpload(ctx, uploadId);
    if (upload)
      picture = { url: publicUrl(upload.key), width: upload.width, height: upload.height };
  }
  return { ...common, kind: 'SITE_TEXT', values, picture };
}

export async function getContentItem(actor: UserActor, rawInput: unknown): Promise<ItemView> {
  authorize(actor, 'read', false);
  const { slug } = itemInput.parse(rawInput);
  return runAs(actor, (ctx) => itemView(ctx, actor, slug));
}

export async function getContentHistory(
  actor: UserActor,
  rawInput: unknown,
): Promise<VersionView[]> {
  authorize(actor, 'read', false);
  const { slug } = itemInput.parse(rawInput);
  return runAs(actor, async (ctx) => {
    const versions = await repo.listVersions(ctx, slug);
    const live = await repo.findPublishedVersion(ctx, slug);
    const names = await repo.staffNames(
      ctx,
      versions.flatMap((row) => (row.published_by ? [row.published_by] : [])),
    );
    return versions.map((row) => ({
      version: row.version,
      title: row.title,
      publishedAt: row.published_at.toISOString(),
      publishedBy: row.published_by ? (names.get(row.published_by) ?? null) : null,
      how: row.how,
      words: row.word_count,
      restoredFrom: row.restored_from,
      live: row.version === live,
    }));
  });
}

export async function getContentVersion(actor: UserActor, rawInput: unknown) {
  authorize(actor, 'read', false);
  const { slug, version } = versionInput.parse(rawInput);
  return runAs(actor, async (ctx) => {
    const found = (await repo.listVersions(ctx, slug)).find((row) => row.version === version);
    if (!found) throw notFound('That version');
    return {
      version: found.version,
      title: found.title,
      content: found.content,
      searchTitle: found.search_title,
      searchDescription: found.search_description,
      publishedAt: found.published_at.toISOString(),
    };
  });
}

// ------------------------------------------------------------------ staff: writes

const refusal = (
  code: AppError['code'],
  message: string,
  status: number,
  details?: Record<string, unknown>,
) => new AppError(code, message, status, details ? { details } : {});

const sizeOf = (value: unknown) => (typeof value === 'number' ? String(value) : '0');

/** The publish checks that stop, as their error codes. */
const STOP_CODES: readonly AppErrorCode[] = [
  'FIELD_REQUIRED',
  'FIELD_TOO_SHORT',
  'FIELD_TOO_LONG',
  'PHONE_INVALID',
  'EMAIL_INVALID',
  'FAQ_QUESTION_UNANSWERED',
  'FAQ_QUESTION_REPEATED',
  'FAQ_TOO_MANY_QUESTIONS',
  'PICTURE_DESCRIPTION_REQUIRED',
  'PICTURE_CREDIT_REQUIRED',
];
const stopCode = (code: string | undefined) =>
  STOP_CODES.find((known) => known === code) ?? 'INVALID_INPUT';

/** A definer function's refusal, in words (C §15). */
function refuse(result: repo.Outcome, slug: ItemSlug): never {
  switch (result.outcome) {
    case 'demo':
      throw demoReadOnly(READ_ONLY_WORDS);
    case 'not-allowed':
      throw forbidden();
    case 'admin-only':
      throw refusal('ADMIN_ONLY', 'Only an admin publishes this page.', 403);
    case 'not-found':
      throw notFound(slug === 'search-and-sharing' ? 'That picture' : 'That version');
    case 'too-small':
      throw refusal(
        'PICTURE_TOO_SMALL',
        `This picture is ${sizeOf(result.width)} × ${sizeOf(result.height)}. Sharing pictures need at least 1200 × 630.`,
        422,
      );
    case 'nothing':
      throw refusal(
        'NOTHING_TO_PUBLISH',
        'Nothing to publish: this matches what customers see.',
        409,
      );
    case 'stale': {
      const by = typeof result.by === 'string' ? result.by : 'Someone';
      throw refusal(
        'STALE_VERSION',
        `${by} changed this a moment ago. Reload to see their changes; your last change isn't saved yet.`,
        409,
        { by, at: result.at ?? null, latestVersion: result.latestVersion ?? null },
      );
    }
    case 'conflict':
      throw refusal('CONFLICT', 'That publish was already used. Reload and try again.', 409);
    case 'invalid':
    default:
      throw invalidInput('These changes could not be saved. Reload the page and try again.');
  }
}

function documentRefusal(
  problem: Extract<ReturnType<typeof checkDocument>, { ok: false }>['problem'],
) {
  if (problem.code === 'DOCUMENT_INVALID') {
    return refusal('DOCUMENT_INVALID', problem.words, 422, { part: problem.part });
  }
  if (problem.code === 'DOCUMENT_TOO_LONG') {
    return refusal('DOCUMENT_TOO_LONG', problem.words, 422, { reason: problem.reason });
  }
  const contact = /^(mailto|tel):/i.test(problem.href.trim());
  const words = contact
    ? 'Pages link to our contact page, not to an email address or a phone number. Link /contact instead.'
    : CONTENT_LINK_WORDS[problem.problem](problem.href);
  return refusal('LINK_NOT_ALLOWED', words, 422, {
    href: problem.href,
    position: problem.position,
    words,
  });
}

/** A page's title or search words: cleaned as the site texts are (bidi and other format characters out). */
const lineOf = (raw: string | null | undefined, max: number) => {
  if (raw === null || raw === undefined) return null;
  const value = cleanSiteLine(raw);
  if (Array.from(value).length > max) {
    throw refusal('FIELD_TOO_LONG', `Keep it to ${max} characters.`, 422);
  }
  return value || null;
};

/** Save as you type (C §5.1). */
export async function autosaveItem(
  actor: UserActor,
  rawInput: unknown,
): Promise<ContentWriteResult> {
  authorize(actor, 'update', true);
  const input = autosaveInput.parse(rawInput);
  const { slug } = input;
  await takeAttempt('content.autosave-item', `user:${actor.userId}:${slug}`);

  let title: string | null = null;
  let copy: unknown;
  let searchTitle: string | null = null;
  let searchDescription: string | null = null;
  if (isPageSlug(slug)) {
    if (input.values !== undefined) throw invalidInput('Pages are saved with a title and a body.');
    if (slug === 'partner-terms' && (input.searchTitle || input.searchDescription)) {
      throw refusal('FIELD_NOT_ALLOWED', "The Partner Terms aren't shown to search engines.", 422);
    }
    const checked = checkDocument(input.document, PAGE_PROFILE);
    if (!checked.ok) throw documentRefusal(checked.problem);
    copy = checked.document;
    title = lineOf(input.title ?? '', 120) ?? '';
    if (slug !== 'partner-terms') {
      searchTitle = lineOf(input.searchTitle, 120);
      searchDescription = lineOf(input.searchDescription, 320);
    }
  } else {
    if (input.document !== undefined || input.title !== undefined) {
      throw invalidInput('Site texts are saved with their values.');
    }
    const schema = slug === 'contact-and-footer' ? contactValues : searchValues;
    const parsed = schema.safeParse(input.values);
    if (!parsed.success) {
      throw new AppError('INVALID_INPUT', 'Check the highlighted fields.', 422, {
        fieldErrors: Object.fromEntries(
          parsed.error.issues.map((issue) => [String(issue.path[0] ?? 'values'), [issue.message]]),
        ),
      });
    }
    copy = parsed.data;
  }

  return runAs(actor, async (ctx) => {
    if (slug === 'search-and-sharing') {
      const before = await repo.findItem(ctx, slug);
      const stored = fieldsOf(fieldsOf(before?.working_copy).picture).uploadId;
      const sent = fieldsOf(fieldsOf(copy).picture).uploadId;
      if (sent !== undefined && sent !== stored) {
        throw refusal('FIELD_NOT_ALLOWED', "Add the picture with 'Add picture'.", 422);
      }
    }
    const result = await repo.save(ctx, {
      slug,
      expectedVersion: input.expectedVersion,
      title,
      copy,
      searchTitle,
      searchDescription,
    });
    if (result.outcome !== 'done') refuse(result, slug);
    const row = await repo.findItem(ctx, slug);
    if (!row) throw notFound('That page');
    return { version: row.version, hasChanges: row.has_changes, checks: await checksOf(ctx, row) };
  });
}

/** Publish (C §5.4): the checks, the code for legal pages, one transaction, then the caches. */
export async function publishItem(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<ContentWriteResult> {
  authorize(actor, 'publish', true);
  const input = publishInput.parse(rawInput);
  const { slug } = input;
  const legal = isLegalSlug(slug);
  if (legal) {
    if (!can(actor.role, { content: ['publish-legal'] })) {
      throw refusal(
        'ADMIN_ONLY',
        'Only an admin publishes this page. Ask an admin to publish it.',
        403,
      );
    }
    const fresh = await stepUpFreshUntilFor(actor, now);
    if (!fresh) await passStepUp(actor, input.stepUp, now, 'content');
    // After the code, so a wrong code doesn't spend a publish; fails closed.
    await enforceRateLimit('content.publish-legal', `user:${actor.userId}`);
  }

  const done = await runAs(actor, async (ctx) => {
    // A replay answers the first publish, whatever has moved since (C §5.4).
    const replay = await repo.findPublishedByKey(ctx, input.idempotencyKey);
    if (replay) {
      if (replay.slug !== slug) refuse({ outcome: 'conflict' }, slug);
      const after = await repo.findItem(ctx, slug);
      return {
        version: after?.version ?? input.expectedVersion,
        hasChanges: after?.has_changes ?? false,
        checks: after ? await checksOf(ctx, after) : [],
        published: { version: replay.version, how: replay.how, path: ITEMS[slug].path },
        replayed: true,
      };
    }
    const row = await repo.findItem(ctx, slug);
    if (!row) throw notFound('That page');
    if (row.version !== input.expectedVersion) {
      refuse({ outcome: 'stale', by: null, latestVersion: row.version }, slug);
    }
    if (!row.has_changes && row.live_version !== null) refuse({ outcome: 'nothing' }, slug);
    const checks = await checksOf(ctx, row);
    const stops = stopsOf(checks);
    if (stops.length > 0) {
      const first = stops[0];
      throw new AppError(stopCode(first?.code), first?.words ?? 'Fix the problems first.', 422, {
        details: { problems: stops },
      });
    }
    let settings: Record<string, unknown> | null = null;
    if (slug === 'contact-and-footer') {
      settings = contactSettings(contactValues.parse(row.working_copy));
    } else if (slug === 'search-and-sharing') {
      settings = searchSettings(searchValues.parse(row.working_copy));
    }
    const words = isPageSlug(slug) ? countWords(plainText(row.working_copy)) : null;
    const result = await repo.publish(ctx, {
      slug,
      expectedVersion: input.expectedVersion,
      expectedLiveVersion: input.expectedLiveVersion,
      idempotencyKey: input.idempotencyKey,
      words,
      settings,
    });
    if (result.outcome !== 'done' && result.outcome !== 'replayed') refuse(result, slug);
    const version = Number(result.version);
    const how = String(result.how);
    if (result.outcome === 'done') {
      const fields = isPageSlug(slug)
        ? ['title', 'body', 'searchTitle', 'searchDescription']
        : Object.keys(fieldsOf(row.working_copy));
      await audit(ctx, {
        action: 'content.item-published',
        targetType: 'content_item',
        targetId: slug,
        data: {
          item: slug,
          version,
          how,
          fields,
          ...(slug === 'contact-and-footer'
            ? {
                phoneChanged: fieldsOf(row.working_copy).phone !== fieldsOf(row.live_content).phone,
                emailChanged: fieldsOf(row.working_copy).email !== fieldsOf(row.live_content).email,
              }
            : {}),
        },
      });
    }
    const after = await repo.findItem(ctx, slug);
    return {
      version: after?.version ?? input.expectedVersion + 1,
      hasChanges: after?.has_changes ?? false,
      checks: after ? await checksOf(ctx, after) : [],
      published: { version, how, path: ITEMS[slug].path },
      replayed: false,
    };
  });
  if (!done.replayed) await expireContentCache(slug);
  const { replayed: _replayed, ...result } = done;
  return result satisfies ContentWriteResult;
}

async function simpleStep(
  actor: UserActor,
  slug: ItemSlug,
  run: (ctx: DbContext) => Promise<repo.Outcome>,
  entry: { action: string; data: Record<string, string | number> },
): Promise<ContentWriteResult> {
  return runAs(actor, async (ctx) => {
    const result = await run(ctx);
    if (result.outcome !== 'done') refuse(result, slug);
    await audit(ctx, {
      action: entry.action,
      targetType: 'content_item',
      targetId: slug,
      data: { item: slug, ...entry.data },
    });
    const row = await repo.findItem(ctx, slug);
    if (!row) throw notFound('That page');
    return { version: row.version, hasChanges: row.has_changes, checks: await checksOf(ctx, row) };
  });
}

/** The working copy back to what customers see (C §5.6). */
export async function discardChanges(actor: UserActor, rawInput: unknown) {
  authorize(actor, 'update', true);
  const input = discardInput.parse(rawInput);
  return simpleStep(
    actor,
    input.slug,
    async (ctx) => {
      const result = await repo.discard(ctx, input.slug, input.expectedVersion);
      if (result.outcome === 'nothing') {
        throw refusal(
          'NOTHING_TO_PUBLISH',
          'Nothing to discard: this matches what customers see.',
          409,
        );
      }
      return result;
    },
    { action: 'content.changes-discarded', data: {} },
  );
}

/** vK into the working copy; never publishes (C §5.7). */
export async function restoreVersion(actor: UserActor, rawInput: unknown) {
  authorize(actor, 'update', true);
  const input = restoreInput.parse(rawInput);
  return simpleStep(
    actor,
    input.slug,
    async (ctx) => {
      const result = await repo.restore(ctx, input.slug, input.expectedVersion, input.version);
      if (result.outcome === 'nothing') {
        throw refusal('NOTHING_TO_PUBLISH', 'This is what customers see now.', 409);
      }
      return result;
    },
    { action: 'content.item-restored', data: { fromVersion: input.version } },
  );
}

/** Add picture (C §5.9): the caller's own ready sharing picture. */
export async function attachSharingPicture(actor: UserActor, rawInput: unknown) {
  authorize(actor, 'update', true);
  const input = attachPictureInput.parse(rawInput);
  return simpleStep(
    actor,
    'search-and-sharing',
    (ctx) => repo.attachPicture(ctx, input.expectedVersion, input.uploadId),
    { action: 'content.picture-attached', data: { uploadId: input.uploadId } },
  );
}
