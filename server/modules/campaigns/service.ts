import 'server-only';
import { v7 as uuidv7 } from 'uuid';
import { parsePictureLink, parseSiteLink } from '@/lib/site-links';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import { AppError, type AppErrorCode, demoReadOnly, forbidden, notFound } from '@/server/errors';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { pictureHosts } from '@/server/modules/menu/catalog';
import { isKnownPage, verifySiteLink } from '@/server/modules/menu/links';
import { dishSlugSchema } from '@/server/modules/menu/schema';
import { inTurn } from '@/server/modules/promotions/in-turn';
import { promotionsTimings } from '@/server/modules/promotions/timings';
import { utcInstant } from '@/server/modules/users/text';
import { getCampaignRows, getCampaignView, nameFor, storeClock, viewerOf } from './directory';
import { announceCampaign, sendSchedule } from './live';
import * as repo from './repo';
import {
  type FieldProblem,
  PLACEMENT_FIELDS,
  placementProblems,
  scheduleProblems,
  statusOf,
} from './rules';
import {
  type CampaignActionResult,
  type CampaignContentInput,
  type CampaignPlacement,
  type CampaignRefusalDetails,
  type CampaignStatus,
  type ChangedField,
  campaignRef,
  deleteDraftInput,
  PROMOTION_PROBLEM_CODES,
  type DuplicateCampaignResult,
  type PromotionProblem,
  type SaveCampaignInput,
  type SaveCampaignResult,
  saveCampaignInput,
  undoCampaignInput,
} from './schema';
import {
  COUPON_LINK_WORDS,
  deletedNotice,
  duplicateTitle,
  endedNotice,
  FIELD_LABELS,
  leftOutCodeEditorWords,
  leftOutCodeWords,
  leftOutDishWords,
  LEFT_OUT_PICTURE_LINK_WORDS,
  LEFT_OUT_PICTURE_UPLOAD_WORDS,
  pausedNotice,
  problemWords,
  raceWords,
  REFUSALS,
  resumedNotice,
  savedNotice,
  SCHEDULE_WORDS,
  scheduleProblemWords,
  undoneNotice,
} from './text';

/*
 * Campaign writes (contract §5): the access check, every rule read in one transaction and
 * answered at once, then one transaction through the database function with its audit, then the
 * effects after commit (catalog expiry, realtime, the schedule event).
 */

// ------------------------------------------------------------------ access

function requireWrite(actor: UserActor, permission: 'create' | 'update' | 'delete') {
  if (actor.isDemo) throw demoReadOnly('Read-only in the demo');
  if (!can(actor.role, { campaign: [permission] })) throw forbidden();
}

const refusal = (
  code: AppErrorCode,
  words: string,
  status = 409,
  extra: CampaignRefusalDetails = {},
) => new AppError(code, words, status, { details: { words, closeOnly: true, ...extra } });

function invalid(problems: PromotionProblem[], fieldErrors: Record<string, string[]> = {}) {
  const errors: Record<string, string[]> = { ...fieldErrors };
  for (const problem of problems) (errors[problem.field] ??= []).push(problem.words);
  const words = problems[0]?.words ?? 'Check the highlighted fields.';
  return new AppError('INVALID_INPUT', words, 422, {
    fieldErrors: errors,
    details: { problems } satisfies CampaignRefusalDetails,
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : null);
const num = (value: unknown) => (typeof value === 'number' ? value : null);

// ------------------------------------------------------------------ the facts a save is checked against

interface SaveFacts {
  stored: repo.CampaignRecord | null;
  coupon: repo.CouponFactsRow | null;
  dishes: Awaited<ReturnType<typeof repo.findDishes>>;
  upload: Awaited<ReturnType<typeof repo.findUpload>>;
  linkOk: boolean;
  zone: string;
  /** The database's clock, read with the rows: the save is checked at it. */
  now: Date;
}

async function saveFacts(
  ctx: DbContext,
  input: SaveCampaignInput,
  zone: string,
): Promise<SaveFacts> {
  const now = await repo.databaseNow(ctx);
  const stored = input.campaignId ? await repo.findCampaign(ctx, input.campaignId) : null;
  if (input.campaignId && !stored) throw notFound('That campaign');
  const couponId = input.content.couponId;
  const coupon = couponId ? ((await repo.findCoupons(ctx, [couponId]))[0] ?? null) : null;
  const dishes = await repo.findDishes(ctx, input.content.dishIds);
  const picture = input.content.picture;
  const upload = picture?.kind === 'upload' ? await repo.findUpload(ctx, picture.uploadId) : null;
  let linkOk = true;
  const href = input.content.button?.href;
  if (href) {
    const parsed = parseSiteLink(href);
    if (parsed.ok) linkOk = (await verifySiteLink(ctx, parsed.link)).ok;
  }
  return { stored, coupon, dishes, upload, linkOk, zone, now };
}

const couponUsableNow = (coupon: repo.CouponFactsRow, now: Date) =>
  coupon.isActive &&
  (coupon.endsAt === null || coupon.endsAt > now) &&
  (coupon.usageLimit === null || coupon.usedCount < coupon.usageLimit);

/** §2's checks with every problem at once; null when it may be saved. */
function saveProblems(
  actor: UserActor,
  input: SaveCampaignInput,
  facts: SaveFacts,
  now: Date,
): {
  problems: PromotionProblem[];
  startsAt: Date | null;
  endsAt: Date | null;
  alreadyLive: boolean;
} {
  const placement = input.placement;
  const words = (field: string, code: PromotionProblem['code'], href?: string | null) =>
    problemWords(code, field, { placement, href });
  const problems: PromotionProblem[] = [];
  const add = (p: FieldProblem, href?: string | null) =>
    problems.push({ field: p.field, code: p.code, words: words(p.field, p.code, href) });

  if (facts.stored?.publishedAt && facts.stored.placement !== placement) {
    add({ field: 'placement', code: 'PLACEMENT_FIELD_NOT_ALLOWED' });
  }
  for (const p of placementProblems(placement, input.content)) add(p);

  const button = input.content.button;
  if (button) {
    const parsed = parseSiteLink(button.href);
    if (!parsed.ok) {
      const code =
        parsed.problem === 'dish-slug-invalid'
          ? 'DISH_SLUG_INVALID'
          : 'CAMPAIGN_LINK_NOT_SITE_PATH';
      add({ field: 'button', code }, button.href.trim());
    } else if (!facts.linkOk) {
      add({ field: 'button', code: 'DISH_NOT_FOUND' }, parsed.href);
    }
  }

  // A newly featured dish is on the menu; one featured already may stay while hidden (F12.5 §18.9).
  const featured = new Set(facts.stored?.menuItems.map((dish) => dish.id) ?? []);
  const found = new Map(
    facts.dishes
      .filter((dish) => dish.onMenu || (dish.publishedAt !== null && featured.has(dish.id)))
      .map((dish) => [dish.id, dish]),
  );
  if (input.content.dishIds.some((id) => !found.has(id)))
    add({ field: 'dishes', code: 'DISH_NOT_FOUND' });
  else if (facts.dishes.some((dish) => !dishSlugSchema.safeParse(dish.slug).success)) {
    add({ field: 'dishes', code: 'DISH_SLUG_INVALID' });
  }

  const picture = input.content.picture;
  if (picture?.kind === 'upload') {
    const upload = facts.upload;
    // Kept from the stored campaign, or the saver's own upload from the last day.
    const ok =
      upload !== null &&
      (facts.stored?.imageUploadId === upload.id
        ? usableBanner(upload)
        : freshOwnUpload(upload, actor, now));
    if (!ok) add({ field: 'picture', code: 'IMAGE_LINK_INVALID' });
  } else if (picture?.kind === 'url' && !parsePictureLink(picture.url, pictureHosts()).ok) {
    add({ field: 'picture', code: 'IMAGE_LINK_INVALID' });
  }

  if (input.content.couponId) {
    const coupon = facts.coupon;
    const newlyAttached = input.content.couponId !== facts.stored?.couponId;
    const usable =
      coupon &&
      !coupon.isStoreCredit &&
      coupon.ownerUserId === null &&
      !(actor.role === 'content_editor' && newlyAttached && !couponUsableNow(coupon, now));
    if (!usable) add({ field: 'code', code: 'COUPON_NOT_PUBLIC' });
  }

  const schedule = scheduleProblems(
    input.schedule,
    input.mode,
    facts.stored
      ? {
          publishedAt: facts.stored.publishedAt,
          firstLiveAt: facts.stored.firstLiveAt,
          startsAt: facts.stored.startsAt,
          endsAt: facts.stored.endsAt,
        }
      : null,
    now,
    facts.zone,
  );
  for (const p of schedule.problems) {
    problems.push({ field: p.field, code: p.code, words: scheduleProblemWords(p) });
  }
  return {
    problems,
    startsAt: schedule.startsAt,
    endsAt: schedule.endsAt,
    alreadyLive: schedule.alreadyLive,
  };
}

/** Which modes a status takes (design 2.12); a published campaign never goes back to a draft. */
function modeAllowed(status: CampaignStatus | null, mode: SaveCampaignInput['mode']) {
  if (status === null || status === 'draft')
    return mode === 'draft' || mode === 'schedule' || mode === 'live-now';
  if (status === 'scheduled') return mode === 'save' || mode === 'live-now';
  if (status === 'live' || status === 'paused') return mode === 'save';
  return false;
}

// ------------------------------------------------------------------ outcomes

async function staleError(
  ctx: DbContext,
  actor: UserActor,
  campaignId: string,
  now: Date,
  zone: string,
) {
  const [latest] = await repo.latestVersions(ctx, [campaignId]);
  const fields = (latest?.changedFields ?? []).filter((f): f is ChangedField => f in FIELD_LABELS);
  const by = latest
    ? latest.actorKind === 'seed'
      ? 'The seed'
      : (nameFor(viewerOf(actor), latest.actorId, latest.actorName) ?? 'Someone')
    : 'Someone';
  const words = REFUSALS.stale(by, latest?.at ?? now, fields, now, zone);
  return new AppError('STALE_VERSION', words, 409, {
    details: {
      words,
      closeOnly: false,
      ...(latest && {
        latest: {
          version: latest.version,
          title: latest.title,
          subtitle: latest.subtitle,
          couponId: latest.couponId,
          dishIds: latest.dishIds,
          picture: null,
          button:
            latest.ctaLabel && latest.ctaHref
              ? { label: latest.ctaLabel, href: latest.ctaHref, link: null, problemWords: null }
              : null,
        },
      }),
    } satisfies CampaignRefusalDetails,
  });
}

function endedError(outcome: repo.Outcome, now: Date, zone: string) {
  const at = text(outcome.at) ? utcInstant(String(outcome.at)) : now;
  if (outcome.whilePaused) return refusal('CAMPAIGN_ENDED', REFUSALS.endedWhilePaused);
  if (typeof outcome.early === 'boolean') {
    const early = outcome.early;
    if (text(outcome.endsAt) && outcome.at === undefined) {
      return refusal(
        'CAMPAIGN_ENDED',
        REFUSALS.undoAfterEnd(utcInstant(String(outcome.endsAt)), now, zone),
      );
    }
    return refusal(
      'CAMPAIGN_ENDED',
      REFUSALS.endedOnSave(text(outcome.byName), at, now, zone, early),
    );
  }
  return refusal('CAMPAIGN_ENDED', REFUSALS.endedWhilePaused);
}

function commonOutcome(outcome: repo.Outcome): AppError | null {
  switch (outcome.outcome) {
    case 'not-allowed':
      return forbidden();
    case 'demo':
      return demoReadOnly('Read-only in the demo');
    case 'not-found':
      return notFound('That campaign');
    case 'not-yours':
      return refusal('FORBIDDEN', REFUSALS.notYours, 403);
    case 'window-over':
      return refusal('UNDO_WINDOW_OVER', REFUSALS.undoWindowOver);
    default:
      return null;
  }
}

const STATUSES: readonly CampaignStatus[] = ['draft', 'scheduled', 'live', 'paused', 'ended'];
const statusOrLive = (value: string | null): CampaignStatus =>
  STATUSES.find((status) => status === value) ?? 'live';

const raceError = (outcome: repo.Outcome) => {
  const latest = isRecord(outcome.latest) ? outcome.latest : null;
  const status = statusOrLive(text(outcome.status));
  const words = raceWords(
    latest
      ? {
          kind: text(latest.kind) ?? '',
          actorName: text(latest.actorName),
          actorKind: text(latest.actorKind) ?? 'staff',
        }
      : null,
    status,
  );
  return refusal('STALE_VERSION', words);
};

// ------------------------------------------------------------------ save (§5.2)

function payloadOf(
  input: SaveCampaignInput,
  facts: {
    startsAt: Date | null;
    endsAt: Date | null;
    newId: string;
    kind?: 'duplicated';
    duplicatedFrom?: string;
  },
) {
  const picture = input.content.picture;
  const start = input.schedule?.start.kind ?? null;
  return {
    campaignId: input.campaignId ?? null,
    newId: facts.newId,
    expectedVersion: input.expectedVersion ?? null,
    key: input.idempotencyKey,
    mode: input.mode,
    kind: facts.kind ?? (input.campaignId ? 'saved' : 'created'),
    placement: input.placement,
    title: input.content.title,
    subtitle: input.content.subtitle,
    couponId: input.content.couponId,
    dishIds: input.content.dishIds,
    imageUploadId: picture?.kind === 'upload' ? picture.uploadId : null,
    imageUrl: picture?.kind === 'url' ? picture.url.trim() : null,
    imageAlt: picture && !picture.decorative ? picture.alt : null,
    imageDecorative: picture?.decorative ?? false,
    ctaLabel: input.content.button?.label ?? null,
    ctaHref: input.content.button?.href.trim() ?? null,
    startKind: start === 'now' ? 'now' : start === 'keep' ? 'keep' : start === 'at' ? 'at' : null,
    startsAt: start === 'at' ? (facts.startsAt?.toISOString() ?? null) : null,
    endsAt: facts.endsAt?.toISOString() ?? null,
    order: input.order,
    restoredFrom: input.restoredFrom ?? null,
    duplicatedFrom: facts.duplicatedFrom ?? null,
  };
}

type UploadFacts = NonNullable<Awaited<ReturnType<typeof repo.findUpload>>>;

const usableBanner = (upload: UploadFacts) =>
  upload.purpose === 'BANNER' && upload.bucket === 'PUBLIC' && upload.status === 'READY';

/** An upload a new picture may use: the actor's own ready banner from the last 24 hours. */
const freshOwnUpload = (upload: UploadFacts | null, actor: UserActor, now: Date) =>
  upload !== null &&
  usableBanner(upload) &&
  upload.ownerId === actor.userId &&
  upload.createdAt.getTime() > now.getTime() - 86_400_000;

const auditOf = (kind: string) =>
  kind === 'went-live-now' ? 'campaign.scheduled' : AUDIT_FOR_EVENT[kind];

const AUDIT_FOR_EVENT: Partial<Record<string, string>> = {
  scheduled: 'campaign.scheduled',
  rescheduled: 'campaign.rescheduled',
  'order-changed': 'campaign.order-changed',
};

interface SaveOptions {
  now?: Date;
  duplicatedFrom?: string;
  /** Problems found while building a duplicate's content, kept for the answer. */
  notes?: string[];
}

export async function saveCampaign(
  actor: UserActor,
  input: unknown,
  options: SaveOptions = {},
): Promise<SaveCampaignResult> {
  const appNow = options.now ?? new Date();
  const parsed = saveCampaignInput.parse(input);
  requireWrite(actor, 'update');
  if (!parsed.campaignId) requireWrite(actor, 'create');
  const { zone } = await storeClock(appNow);

  // Every rule at once, before anything is written (§5.2 step 1).
  const facts = await runAs(actor, (ctx) => saveFacts(ctx, parsed, zone));
  const now = facts.now;
  const status = facts.stored ? statusOf(facts.stored, now) : null;
  if (status === 'ended' && facts.stored) {
    const early = facts.stored.endedEarlyAt !== null;
    const names = early
      ? await runAs(actor, (ctx) => repo.staffNames(ctx, [facts.stored?.endedBy ?? null]))
      : new Map<string, string>();
    throw refusal(
      'CAMPAIGN_ENDED',
      REFUSALS.endedOnSave(
        facts.stored.endedBy ? (names.get(facts.stored.endedBy) ?? null) : null,
        facts.stored.endedEarlyAt ?? facts.stored.endsAt ?? now,
        now,
        zone,
        early,
      ),
    );
  }
  if (facts.stored && parsed.expectedVersion !== facts.stored.version) {
    throw await runAs(actor, (ctx) => staleError(ctx, actor, facts.stored?.id ?? '', now, zone));
  }
  const checked = saveProblems(actor, parsed, facts, now);
  if (checked.alreadyLive && facts.stored) {
    throw refusal(
      'CAMPAIGN_ALREADY_LIVE',
      REFUSALS.alreadyLive(facts.stored.firstLiveAt ?? facts.stored.startsAt ?? now, now, zone),
    );
  }
  if (!modeAllowed(status, parsed.mode)) {
    checked.problems.push({
      field: 'schedule',
      code: 'SCHEDULE_INVALID',
      words: SCHEDULE_WORDS.mode ?? '',
    });
  }
  if (checked.problems.length > 0) throw invalid(checked.problems);

  // One transaction through the function, with its audit (§5.2 step 2).
  const newId = uuidv7();
  const box: { outcome: repo.Outcome | null } = { outcome: null };
  await runAs(actor, async (ctx) => {
    const outcome = await repo.saveCampaign(
      ctx,
      payloadOf(parsed, {
        startsAt: checked.startsAt,
        endsAt: checked.endsAt,
        newId,
        ...(options.duplicatedFrom && {
          kind: 'duplicated' as const,
          duplicatedFrom: options.duplicatedFrom,
        }),
      }),
    );
    box.outcome = outcome;
    if (outcome.outcome === 'replayed') return;
    if (outcome.outcome !== 'done') {
      const common = commonOutcome(outcome);
      if (common) throw common;
      switch (outcome.outcome) {
        case 'stale':
          throw await staleError(ctx, actor, parsed.campaignId ?? '', now, zone);
        case 'ended':
          throw endedError(outcome, now, zone);
        case 'already-live':
          throw refusal(
            'CAMPAIGN_ALREADY_LIVE',
            REFUSALS.alreadyLive(
              text(outcome.at) ? utcInstant(String(outcome.at)) : now,
              now,
              zone,
            ),
          );
        case 'overlap-changed':
          throw refusal('OVERLAP_CHANGED', REFUSALS.overlapChanged, 409, { closeOnly: false });
        case 'invalid': {
          const problems = Array.isArray(outcome.problems) ? outcome.problems.filter(isRecord) : [];
          throw invalid(
            problems.map((p) => {
              const code =
                PROMOTION_PROBLEM_CODES.find((c) => c === text(p.code)) ?? 'SCHEDULE_INVALID';
              const field = text(p.field) ?? 'schedule';
              const why = text(p.why);
              return {
                field,
                code,
                words:
                  code === 'SCHEDULE_INVALID' && why
                    ? (SCHEDULE_WORDS[why] ?? SCHEDULE_WORDS.mode ?? '')
                    : problemWords(code, field, {
                        placement: parsed.placement,
                        href: parsed.content.button?.href ?? null,
                      }),
              };
            }),
          );
        }
        default:
          logger.error({ outcome: outcome.outcome }, 'unexpected campaign save outcome');
          throw new AppError('CONFLICT', 'Something changed. Open the campaign again.', 409);
      }
    }
    if (outcome.unchanged === true) return;
    const campaignId = String(outcome.campaignId);
    const fields = Array.isArray(outcome.changedFields) ? outcome.changedFields.map(String) : [];
    const events = Array.isArray(outcome.events) ? outcome.events.map(String) : [];
    const base = { targetType: 'campaign', targetId: campaignId };
    const data = { version: num(outcome.version), scheduleVersion: num(outcome.scheduleVersion) };
    // A change with no event of its own (a draft's dates, say) is still an update on record.
    const eventAudited = events.some((kind) => auditOf(kind) !== undefined);
    if (options.duplicatedFrom) {
      await audit(ctx, {
        ...base,
        action: 'campaign.duplicated',
        data: { ...data, fromId: options.duplicatedFrom },
      });
    } else if (!parsed.campaignId) {
      await audit(ctx, {
        ...base,
        action: 'campaign.created',
        data: { ...data, placement: parsed.placement },
      });
    } else if (parsed.restoredFrom) {
      await audit(ctx, {
        ...base,
        action: 'campaign.restored',
        data: { ...data, fromVersion: parsed.restoredFrom, fields },
      });
    } else if (
      fields.some((f) => f !== 'order' && f !== 'schedule') ||
      (fields.length > 0 && !eventAudited)
    ) {
      await audit(ctx, { ...base, action: 'campaign.updated', data: { ...data, fields } });
    }
    await inTurn(events, async (kind) => {
      const action = auditOf(kind);
      if (!action) return;
      const extra =
        kind === 'order-changed'
          ? { placement: parsed.placement, position: num(outcome.position) }
          : kind === 'rescheduled'
            ? {
                from: facts.stored
                  ? {
                      startsAt: facts.stored.startsAt?.toISOString() ?? null,
                      endsAt: facts.stored.endsAt?.toISOString() ?? null,
                    }
                  : null,
                to: { startsAt: text(outcome.startsAt), endsAt: text(outcome.endsAt) },
              }
            : {
                startsAt: text(outcome.startsAt),
                endsAt: text(outcome.endsAt),
                now: kind === 'went-live-now',
              };
      await audit(ctx, { ...base, action, data: { ...data, ...extra } });
    });
  });

  const outcome: repo.Outcome = box.outcome ?? { outcome: 'not-found' };
  const campaignId = text(outcome.campaignId) ?? parsed.campaignId ?? '';
  if (outcome.outcome === 'done' && outcome.unchanged !== true) {
    const scheduleMoved = outcome.scheduleMoved === true;
    const statusAfter = text(outcome.status) ?? 'draft';
    await announceCampaign({
      id: campaignId,
      kind: outcome.publishedNow === true && statusAfter === 'scheduled' ? 'scheduled' : 'saved',
      version: Number(outcome.version ?? 1),
    });
    if (scheduleMoved) {
      await sendSchedule({
        campaignId,
        scheduleVersion: Number(outcome.scheduleVersion),
        startsAt: text(outcome.startsAt)
          ? utcInstant(String(outcome.startsAt)).toISOString()
          : null,
        endsAt: text(outcome.endsAt) ? utcInstant(String(outcome.endsAt)).toISOString() : null,
      });
    }
  }
  const view = await getCampaignView(actor, campaignId, appNow);
  return {
    campaign: view,
    noticeWords:
      outcome.unchanged === true
        ? REFUSALS.noChanges
        : savedNotice(
            {
              title: view.content.title,
              mode: parsed.mode,
              status: view.status,
              startsAt: view.schedule.startsAt ? new Date(view.schedule.startsAt) : null,
              publishedNow: outcome.publishedNow === true,
            },
            now,
            zone,
          ),
    replayed: outcome.outcome === 'replayed',
  };
}

// ------------------------------------------------------------------ duplicate (§5.3)

export async function duplicateCampaign(
  actor: UserActor,
  input: unknown,
  appNow = new Date(),
): Promise<DuplicateCampaignResult> {
  const parsed = campaignRef.parse(input);
  requireWrite(actor, 'create');
  const built = await runAs(actor, async (ctx) => {
    const now = await repo.databaseNow(ctx);
    const source = await repo.findCampaign(ctx, parsed.campaignId);
    if (!source) throw notFound('That campaign');
    const dishes = await repo.findDishes(
      ctx,
      source.menuItems.map((d) => d.id),
    );
    const coupon = source.couponId
      ? ((await repo.findCoupons(ctx, [source.couponId]))[0] ?? null)
      : null;
    const upload = source.imageUploadId ? await repo.findUpload(ctx, source.imageUploadId) : null;
    return { source, dishes, coupon, upload, now };
  });
  const { source, now } = built;
  const notes: string[] = [];
  const fields = PLACEMENT_FIELDS[source.placement];
  const dishIds = source.menuItems
    .map((d) => d.id)
    .filter((id) => {
      const dish = built.dishes.find((d) => d.id === id);
      // A copy features its dishes anew, so each must be on the menu (F12.5 §18.9).
      if (dish?.onMenu && dishSlugSchema.safeParse(dish.slug).success) return true;
      notes.push(leftOutDishWords(dish?.title ?? 'A dish'));
      return false;
    })
    .slice(0, Math.max(fields.dishes, 0));
  let couponId = fields.code ? source.couponId : null;
  const coupon = built.coupon;
  if (couponId) {
    if (!coupon || coupon.isStoreCredit || coupon.ownerUserId !== null) {
      notes.push(leftOutCodeWords(coupon?.code ?? 'Its code'));
      couponId = null;
    } else if (actor.role === 'content_editor' && !couponUsableNow(coupon, now)) {
      notes.push(leftOutCodeEditorWords(coupon.code));
      couponId = null;
    }
  }
  // A new campaign takes an address that still passes, or the copier's own upload from the last
  // day (as any new campaign does); any other picture is left out with a note.
  let picture: CampaignContentInput['picture'] = null;
  if (fields.picture && source.imageUrl) {
    if (parsePictureLink(source.imageUrl, pictureHosts()).ok) {
      picture = {
        kind: 'url',
        url: source.imageUrl,
        alt: source.imageAlt,
        decorative: source.imageDecorative,
      };
    } else notes.push(LEFT_OUT_PICTURE_LINK_WORDS);
  } else if (fields.picture && source.imageUploadId) {
    if (freshOwnUpload(built.upload, actor, now)) {
      picture = {
        kind: 'upload',
        uploadId: source.imageUploadId,
        alt: source.imageAlt,
        decorative: source.imageDecorative,
      };
    } else notes.push(LEFT_OUT_PICTURE_UPLOAD_WORDS);
  }
  const content: CampaignContentInput = {
    title: duplicateTitle(source.title),
    subtitle: source.subtitle,
    couponId,
    dishIds,
    picture,
    button:
      fields.button && source.ctaLabel && source.ctaHref && parseSiteLink(source.ctaHref).ok
        ? { label: source.ctaLabel, href: source.ctaHref }
        : null,
  };
  const result = await saveCampaign(
    actor,
    {
      idempotencyKey: parsed.idempotencyKey,
      placement: source.placement,
      content,
      schedule: null,
      mode: 'draft',
      order: null,
    },
    { now: appNow, duplicatedFrom: source.id },
  );
  return { campaignId: result.campaign.id, notes, replayed: result.replayed };
}

// ------------------------------------------------------------------ pause, resume, end now (§5.4)

type QuickAction = 'pause' | 'resume' | 'end-now';

async function quick(
  actor: UserActor,
  input: unknown,
  action: QuickAction,
  appNow = new Date(),
): Promise<CampaignActionResult> {
  const parsed = campaignRef.parse(input);
  requireWrite(actor, 'update');
  const { zone } = await storeClock(appNow);
  const timings = promotionsTimings();
  const box: {
    outcome: repo.Outcome | null;
    before: repo.CampaignRecord | null;
    code: string | null;
    now: Date;
  } = {
    outcome: null,
    before: null,
    code: null,
    now: appNow,
  };
  await runAs(actor, async (ctx) => {
    // The instant the database function decides at: `now()` holds for the transaction.
    box.now = await repo.databaseNow(ctx);
    box.before = await repo.findCampaign(ctx, parsed.campaignId);
    const outcome = await repo.quickAction(
      ctx,
      parsed.campaignId,
      action,
      parsed.idempotencyKey,
      timings.undoSeconds,
    );
    box.outcome = outcome;
    if (outcome.outcome === 'replayed') return;
    if (outcome.outcome !== 'done') {
      const common = commonOutcome(outcome);
      if (common) throw common;
      if (outcome.outcome === 'ended') throw endedError(outcome, box.now, zone);
      if (outcome.outcome === 'state') throw raceError(outcome);
      throw new AppError('CONFLICT', 'Something changed. Check the campaign again.', 409);
    }
    const couponId = text(outcome.couponId);
    if (couponId) box.code = (await repo.findCoupons(ctx, [couponId]))[0]?.code ?? null;
    const actionName =
      action === 'pause'
        ? 'campaign.paused'
        : action === 'resume'
          ? 'campaign.resumed'
          : 'campaign.ended';
    await audit(ctx, {
      action: actionName,
      targetType: 'campaign',
      targetId: parsed.campaignId,
      data: {
        scheduleVersion: num(outcome.scheduleVersion),
        ...(action === 'end-now' && { how: 'EARLY', plannedEnd: text(outcome.plannedEnd) }),
      },
    });
  });
  const outcome: repo.Outcome = box.outcome ?? { outcome: 'not-found' };
  const replayed = outcome.outcome === 'replayed';
  if (!replayed) {
    await announceCampaign({
      id: parsed.campaignId,
      kind: action === 'pause' ? 'paused' : action === 'resume' ? 'resumed' : 'ended',
      version: box.before?.version ?? 1,
    });
    await sendSchedule({
      campaignId: parsed.campaignId,
      scheduleVersion: Number(outcome.scheduleVersion),
      startsAt: text(outcome.startsAt) ? utcInstant(String(outcome.startsAt)).toISOString() : null,
      endsAt: text(outcome.endsAt) ? utcInstant(String(outcome.endsAt)).toISOString() : null,
    });
  }
  const now = box.now;
  const [row] = await getCampaignRows(actor, [parsed.campaignId], appNow);
  const before = box.before;
  const title = row?.title ?? before?.title ?? 'The campaign';
  const code = box.code;
  // The database decided the action at its own clock; the words follow its statuses, so a
  // campaign that went live a moment ago never reads as not started yet on a server whose clock
  // is a little behind.
  const was = text(outcome.was);
  const after = text(outcome.status);
  let noticeWords: string;
  if (action === 'pause') {
    noticeWords = pausedNotice(
      title,
      was ? was === 'scheduled' : before ? statusOf(before, now) === 'scheduled' : false,
      before?.startsAt ?? null,
      code,
      actor.role,
      now,
      zone,
    );
  } else if (action === 'resume') {
    noticeWords = resumedNotice(
      title,
      after ? statusOrLive(after) : (row?.status ?? 'live'),
      before?.startsAt ?? null,
      now,
      zone,
    );
  } else {
    noticeWords = endedNotice(title, code, actor.role);
  }
  const undoUntil = text(outcome.undoUntil);
  const eventId = text(outcome.eventId);
  // The deadline and the clock it was set by, read together (design 3.1: the screen counts the
  // time left from this pair, never from this server's clock).
  const dbNow = text(outcome.dbNow);
  return {
    campaign: row ?? null,
    noticeWords,
    noticeLink:
      code && actor.role === 'admin' && action !== 'resume' && before?.couponId
        ? { href: `/admin/coupons/${before.couponId}`, words: COUPON_LINK_WORDS }
        : null,
    undo:
      action !== 'resume' && eventId && undoUntil
        ? {
            eventId,
            until: utcInstant(undoUntil).toISOString(),
            at: utcInstant(dbNow ?? undoUntil).toISOString(),
          }
        : null,
    replayed,
  };
}

export const pauseCampaign = (actor: UserActor, input: unknown, now?: Date) =>
  quick(actor, input, 'pause', now);
export const resumeCampaign = (actor: UserActor, input: unknown, now?: Date) =>
  quick(actor, input, 'resume', now);
export const endCampaignNow = (actor: UserActor, input: unknown, now?: Date) =>
  quick(actor, input, 'end-now', now);

// ------------------------------------------------------------------ undo (§5.5)

export async function undoCampaign(
  actor: UserActor,
  input: unknown,
  now = new Date(),
): Promise<CampaignActionResult> {
  const parsed = undoCampaignInput.parse(input);
  requireWrite(actor, 'update');
  const { zone } = await storeClock(now);
  const box: { outcome: repo.Outcome | null } = { outcome: null };
  await runAs(actor, async (ctx) => {
    const outcome = await repo.undoCampaign(ctx, parsed.eventId);
    box.outcome = outcome;
    if (outcome.outcome === 'replayed') return;
    if (outcome.outcome !== 'done') {
      const common = commonOutcome(outcome);
      if (common) throw common;
      if (outcome.outcome === 'ended') {
        const endsAt = text(outcome.endsAt) ? utcInstant(String(outcome.endsAt)) : now;
        throw refusal('CAMPAIGN_ENDED', REFUSALS.undoAfterEnd(endsAt, now, zone));
      }
      if (outcome.outcome === 'state') throw raceError(outcome);
      throw new AppError('CONFLICT', 'Something changed. Check the campaign again.', 409);
    }
    await audit(ctx, {
      action: 'campaign.undone',
      targetType: 'campaign',
      targetId: String(outcome.campaignId),
      data: { step: text(outcome.step), scheduleVersion: num(outcome.scheduleVersion) },
    });
  });
  const outcome: repo.Outcome = box.outcome ?? { outcome: 'not-found' };
  const campaignId = text(outcome.campaignId) ?? '';
  const [row] = await getCampaignRows(actor, [campaignId], now);
  if (outcome.outcome === 'done') {
    await announceCampaign({ id: campaignId, kind: 'resumed', version: row?.version ?? 1 });
    await sendSchedule({
      campaignId,
      scheduleVersion: Number(outcome.scheduleVersion),
      startsAt: text(outcome.startsAt) ? utcInstant(String(outcome.startsAt)).toISOString() : null,
      endsAt: text(outcome.endsAt) ? utcInstant(String(outcome.endsAt)).toISOString() : null,
    });
  }
  const step = outcome.step === 'end' ? 'end' : 'pause';
  // As for pause and resume: the database decided the undo at its own clock, so the words follow
  // the status it read at that instant, not this server's read a moment later or behind.
  const after = text(outcome.status);
  return {
    campaign: row ?? null,
    noticeWords: undoneNotice(
      row?.title ?? 'The campaign',
      step,
      row?.endsAt ? new Date(row.endsAt) : null,
      after ? statusOrLive(after) : (row?.status ?? 'live'),
      now,
      zone,
    ),
    noticeLink: null,
    undo: null,
    replayed: outcome.outcome === 'replayed',
  };
}

// ------------------------------------------------------------------ delete a draft (§5.4)

export async function deleteCampaignDraft(
  actor: UserActor,
  input: unknown,
): Promise<CampaignActionResult> {
  const parsed = deleteDraftInput.parse(input);
  requireWrite(actor, 'delete');
  const box: { title: string } = { title: '' };
  await runAs(actor, async (ctx) => {
    const outcome = await repo.deleteDraft(ctx, parsed.campaignId, parsed.expectedVersion);
    if (outcome.outcome !== 'done') {
      const common = commonOutcome(outcome);
      if (common) throw common;
      if (outcome.outcome === 'was-live') throw refusal('CAMPAIGN_WAS_LIVE', REFUSALS.wasLive);
      if (outcome.outcome === 'not-draft') throw refusal('CAMPAIGN_NOT_DRAFT', REFUSALS.notDraft);
      if (outcome.outcome === 'stale') {
        throw refusal(
          'STALE_VERSION',
          'This draft changed since you opened it. Check it, then try again.',
        );
      }
      throw new AppError('CONFLICT', 'Something changed. Check the campaign again.', 409);
    }
    box.title = text(outcome.title) ?? '';
    await audit(ctx, {
      action: 'campaign.deleted',
      targetType: 'campaign',
      targetId: parsed.campaignId,
      data: { version: parsed.expectedVersion },
    });
  });
  // A draft never showed on the site; staff lists still hear it went.
  await announceCampaign({
    id: parsed.campaignId,
    kind: 'deleted',
    version: parsed.expectedVersion,
  });
  return {
    campaign: null,
    noticeWords: deletedNotice(box.title),
    noticeLink: null,
    undo: null,
    replayed: false,
  };
}

// ------------------------------------------------------------------ builder note helpers shared with notes.ts

export function linkNoteFor(href: string | null | undefined): string | null {
  if (!href) return null;
  const parsed = parseSiteLink(href);
  if (!parsed.ok || parsed.link.kind !== 'page') return null;
  return isKnownPage(parsed.link.path) ? null : parsed.link.path;
}

export type { CampaignPlacement };
