import 'server-only';
import { v7 as uuidv7 } from 'uuid';
import { addressFromName, addressProblem, freeAddressSuggestion } from '@/lib/dish-address';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs, runAsSystem } from '@/server/db/context';
import { Cuisine } from '@/server/db/enums';
import {
  AppError,
  type AppErrorCode,
  conflict,
  demoReadOnly,
  forbidden,
  notFound,
} from '@/server/errors';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { setDishAvailability } from '@/server/modules/board/service';
import { expireUnpaidOrder } from '@/server/modules/orders/payment-sync';
import { inTurn } from '@/server/modules/promotions/in-turn';
import { codePoints } from '@/server/modules/promotions/text-input';
import { passStepUp, stepUpFreshUntilFor, stepUpRequired } from '@/server/modules/staff/service';
import { publicUrl } from '@/server/storage/s3';
import {
  editorIn,
  menuClock,
  menuOrderIn,
  problemOf,
  requireRead,
  rowsIn,
  viewerOf,
} from './directory';
import { impactIn } from './impact';
import { announceMenu, type MenuEffects, noteAlert, requestUnpaidCancel } from './live';
import * as repo from './repo';
import { normalizeTags, oneOf, priceChangeFacts } from './rules';
import {
  changeDishPriceInput,
  type ChangeDishPriceResult,
  DISH_FIELD_ERRORS,
  DISH_LIMITS,
  DISH_PROBLEM_CODES,
  type DishProblem,
  type DishRefusalDetails,
  type DishRow,
  type DishState,
  type DishUndo,
  type DishUndoStep,
  type DishStateResult,
  type DeleteDishResult,
  deleteDishInput,
  dishRef,
  hideDishInput,
  type HideDishResult,
  putDishBackInput,
  saveDishInput,
  type SaveDishResult,
  saveMenuOrderInput,
  type SaveMenuOrderResult,
  setDishSoldOutInput,
  type SetDishSoldOutResult,
  undoDishInput,
  type UndoDishResult,
} from './schema';
import {
  deletedNotice,
  duplicatedNotice,
  hiddenNotice,
  inCampaignWords,
  MENU_FULL_WORDS,
  missingWords,
  notOnMenuSoldOutWords,
  notReadyWords,
  ORDER_MEMBERS_WORDS,
  orderSavedNotice,
  priceCheckWords,
  priceMovedWords,
  priceNotice,
  putBackNotice,
  putOnNotice,
  REFUSALS,
  savedNotice,
  soldOutConfirmWords,
  soldOutNotice,
  staleOrderWords,
  staleVersionWords,
  stateRefusalWords,
  undoLabel,
  undoneNotice,
  undoRefusalWords,
  unpaidMovedWords,
  wasOrderedWords,
} from './text';
import { menuUndoSeconds } from './timings';
import { type MenuClock, type MenuViewer, nameFor, undoStepOf } from './views';

/*
 * The menu admin's writes (F12.5 §4): the access check, one transaction through the database
 * function with its audit, then the effects after commit (catalog expiry, realtime, alerts).
 * Every rule of §2 runs in the function before it writes anything and answers every problem
 * together; the service words them. Nothing from the input is spread into a write: each field
 * is mapped into the function's payload by name.
 */

// ------------------------------------------------------------------ access and refusals

type MenuWrite = 'create' | 'update' | 'update-price' | 'delete';

function requireWrite(actor: UserActor, permission: MenuWrite) {
  if (actor.isDemo) throw demoReadOnly(REFUSALS.readOnly);
  if (!can(actor.role, { menu: [permission] })) throw forbidden();
}

/** A price change: CONTENT_EDITOR answers with the words, not a bare 403 (§2.4, §11). */
function requirePrice(actor: UserActor) {
  if (actor.isDemo) throw demoReadOnly(REFUSALS.readOnly);
  if (can(actor.role, { menu: ['update-price'] })) return;
  if (can(actor.role, { menu: ['update'] })) {
    throw new AppError('PRICE_NOT_ALLOWED', REFUSALS.priceNotAllowed, 403, {
      details: { words: REFUSALS.priceNotAllowed, closeOnly: true },
    });
  }
  throw forbidden();
}

const AVAILABILITY = { menu: ['read', 'update-availability'] } as const;

/** Each Undo step keeps its own permission (contract §0): the price, and the kitchen's switch. */
function requireUndoStep(actor: UserActor, kind: string) {
  if (kind === 'price-changed') requirePrice(actor);
  if ((kind === 'sold-out' || kind === 'back-on') && !can(actor.role, AVAILABILITY)) {
    throw forbidden();
  }
}

const refusal = (
  code: AppErrorCode,
  words: string,
  status = 409,
  extra: DishRefusalDetails = {},
  closeOnly = true,
) => new AppError(code, words, status, { details: { words, closeOnly, ...extra } });

/** A key someone else sent, or one sent before for another dish (security S8). */
const keyUsed = () => conflict(REFUSALS.keyUsed);

function invalid(problems: DishProblem[]) {
  const fieldErrors: Record<string, string[]> = {};
  for (const problem of problems) (fieldErrors[problem.field] ??= []).push(problem.words);
  const words = problems[0]?.words ?? 'Check the highlighted fields.';
  return new AppError('INVALID_INPUT', words, 422, {
    fieldErrors,
    details: { problems } satisfies DishRefusalDetails,
  });
}

const cuisineOf = (value: unknown) => oneOf(Object.values(Cuisine), value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown) => (typeof value === 'string' ? value : null);
const int = (value: unknown) => (typeof value === 'number' ? value : null);
const date = (value: unknown) => {
  const text = str(value);
  return text ? new Date(text) : null;
};
const STATES: readonly DishState[] = ['draft', 'on', 'hidden'];
const stateOfOutcome = (value: unknown): DishState =>
  STATES.find((state) => state === value) ?? 'draft';

const ordersOf = (value: unknown) =>
  list(value).flatMap((order) =>
    isRecord(order) && str(order.id)
      ? [{ id: String(order.id), number: String(order.number), status: str(order.status) }]
      : [],
  );

/** The deadline of an Undo the function opened, read on the database's clock. */
function undoFrom(
  out: repo.Outcome,
  step: DishUndoStep,
  title: string,
  eventKey = 'eventId',
): DishUndo | null {
  const eventId = str(out[eventKey]);
  const until = str(out.undoUntil);
  const at = str(out.dbNow);
  if (!eventId || !until || !at) return null;
  return { eventId, until, at, step, label: undoLabel(step, title) };
}

/** Reads after a write, in their own transaction; a failure leaves the write's answer whole. */
async function rowAfter(
  actor: UserActor,
  viewer: MenuViewer,
  clock: MenuClock,
  dishId: string,
): Promise<DishRow | null> {
  try {
    return (await runAs(actor, (ctx) => rowsIn(ctx, viewer, clock, [dishId]))).get(dishId) ?? null;
  } catch (error) {
    logger.warn({ err: error, dishId }, 'dish row not read after a write');
    return null;
  }
}

async function effects(change: MenuEffects) {
  try {
    await announceMenu(change);
  } catch (error) {
    logger.warn({ err: error }, 'menu change effects failed');
  }
}

// ------------------------------------------------------------------ stale content (A137.4)

const CONTENT_FIELDS: Record<string, string> = {
  'address-changed': 'slug',
  'photo-added': 'photos',
  'photo-removed': 'photos',
  'photo-restored': 'photos',
  'photo-cover': 'photos',
  undone: 'photos',
};

async function staleVersion(
  actor: UserActor,
  viewer: MenuViewer,
  clock: MenuClock,
  dishId: string,
  expected: number,
  words?: string,
): Promise<AppError> {
  const facts = await runAs(actor, async (ctx) => {
    const view = await editorIn(ctx, viewer, clock, dishId);
    const since = await repo.contentEventsSince(ctx, dishId, expected);
    const last = await repo.lastContentEvent(ctx, dishId);
    return { view, since, last };
  });
  if (!facts.view) return notFound('That dish');
  const fields = [
    ...new Set(
      facts.since.flatMap((event) =>
        event.kind === 'saved' && isRecord(event.changes)
          ? Object.keys(event.changes)
          : CONTENT_FIELDS[event.kind]
            ? [CONTENT_FIELDS[event.kind] ?? '']
            : [],
      ),
    ),
  ];
  const byName = facts.last ? nameFor(viewer, facts.last.actorId, facts.last.actorName) : 'Someone';
  const at = facts.last?.at ?? clock.now;
  const view = facts.view;
  const text =
    words ?? staleVersionWords({ byName, title: view.title, at, fields }, clock.zone, clock.now);
  return refusal(
    'STALE_VERSION',
    text,
    409,
    {
      latest: {
        title: view.title,
        slug: view.slug,
        description: view.description,
        cuisine: view.cuisine,
        priceCents: view.priceCents,
        prepMinutes: view.prepMinutes,
        flavors: view.flavors,
        tags: view.tags,
        isSpecial: view.isSpecial,
        photos: view.photos,
        version: view.version,
        byName,
        at: at.toISOString(),
        fields,
      },
    },
    false,
  );
}

// ------------------------------------------------------------------ the save's problems (§2)

async function wordProblems(
  ctx: DbContext,
  raw: unknown,
  input: { title: string; slug: string; flavors: string[] },
): Promise<DishProblem[]> {
  const problems: DishProblem[] = [];
  const taken = await repo.takenAddresses(ctx);
  const entries = list(raw).filter(isRecord);
  // The dishes that hold a name or address, and who made the one a race just created.
  const holderIds = [...new Set(entries.flatMap((entry) => str(entry.holderId) ?? []))];
  const holders = new Map(
    (await inTurn(holderIds, (id) => repo.findDish(ctx, id))).flatMap((dish) =>
      dish ? [[dish.id, dish] as const] : [],
    ),
  );
  const makers = await repo.staffNames(
    ctx,
    entries.map((entry) =>
      entry.race === true ? (holders.get(str(entry.holderId) ?? '')?.createdById ?? null) : null,
    ),
  );
  for (const entry of entries) {
    const field = str(entry.field) ?? 'form';
    const code = oneOf(DISH_PROBLEM_CODES, entry.code) ?? 'FIELD_NOT_ALLOWED';
    const holderId = str(entry.holderId);
    const holderDish = holderId ? (holders.get(holderId) ?? null) : null;
    const holder = holderDish
      ? {
          title: holderDish.title,
          state:
            holderDish.publishedAt === null
              ? ('draft' as const)
              : holderDish.hiddenAt === null
                ? ('on' as const)
                : ('hidden' as const),
          cuisine: holderDish.cuisine,
        }
      : null;
    const justCreatedBy =
      entry.race === true && holderDish?.createdById
        ? (makers.get(holderDish.createdById) ?? null)
        : null;
    const flavorIndex = /^flavors\.(\d+)$/.exec(field)?.[1];
    problems.push(
      problemOf(
        {
          field,
          code,
          why:
            code === 'SLUG_INVALID'
              ? (addressProblem(input.slug) ?? 'pattern')
              : (str(entry.why) ?? undefined),
          title: input.title,
          holder,
          justCreatedBy,
          slug: input.slug,
          suggestion:
            code === 'SLUG_TAKEN'
              ? freeAddressSuggestion(input.slug, (candidate) => taken.has(candidate))
              : null,
          flavor: flavorIndex === undefined ? undefined : input.flavors[Number(flavorIndex)],
        },
        holderId,
      ),
    );
  }
  return problems;
}

// ------------------------------------------------------------------ save (§4.2)

const STEP_KINDS: Record<string, string> = {
  created: 'menu.dish-created',
  saved: 'menu.dish-updated',
  'address-changed': 'menu.dish-address-changed',
  'photo-added': 'menu.photo-added',
  'photo-removed': 'menu.photo-removed',
  'put-on': 'menu.dish-put-on',
};

/** One audit entry per event the save wrote: field names and ids, never free text (§14). */
async function auditSave(ctx: DbContext, out: repo.Outcome) {
  const dishId = String(out.dishId);
  const version = int(out.version);
  const entries: Parameters<typeof audit>[1][] = [];
  for (const event of list(out.events)) {
    if (!isRecord(event)) continue;
    const action = STEP_KINDS[String(event.kind)];
    if (!action) continue;
    const data: Record<string, string | number | boolean | string[] | null> = { version };
    if (event.kind === 'saved') data.fields = list(event.fields).map(String);
    if (event.kind === 'address-changed') {
      data.from = str(event.from);
      data.to = str(event.to);
    }
    if (event.kind === 'photo-added') {
      data.photoId = str(event.photoId);
      data.uploadId = str(event.uploadId);
    }
    if (event.kind === 'photo-removed') data.photoId = str(event.photoId);
    if (event.kind === 'put-on') data.first = event.first === true;
    entries.push({ action, targetType: 'menu_item', targetId: dishId, data });
  }
  await inTurn(entries, (entry) => audit(ctx, entry));
}

function saveOutcomeError(out: repo.Outcome, title: string, mode: string): AppError | null {
  switch (out.outcome) {
    case 'not-allowed':
      return forbidden();
    case 'demo':
      return demoReadOnly(REFUSALS.readOnly);
    case 'not-found':
      return notFound('That dish');
    case 'state': {
      const state = stateOfOutcome(out.state);
      const action = mode === 'put-on' ? 'put-on' : 'save';
      return refusal('INVALID_STATE', stateRefusalWords(title, action, state), 409, { state });
    }
    case 'price-not-allowed':
      return refusal('PRICE_NOT_ALLOWED', REFUSALS.priceNotAllowed, 403);
    case 'field-not-allowed':
      return refusal('FIELD_NOT_ALLOWED', REFUSALS.priceInForm, 403);
    case 'menu-full': {
      const limit = out.limit === 'all' ? 'all' : 'menu';
      return refusal('MENU_FULL', MENU_FULL_WORDS[limit], 409, { limit });
    }
    case 'key-used':
      return keyUsed();
    default:
      return null;
  }
}

/** NOT_READY with what is missing, worded (§4.5): put on, put back and the Undo of a hide. */
function notReadyRefusal(out: repo.Outcome, title: string): AppError {
  const missing = list(out.missing).flatMap((entry) =>
    isRecord(entry) && str(entry.field)
      ? [
          {
            field: String(entry.field),
            words: missingWords({
              field: String(entry.field),
              why: str(entry.why) ?? '',
              position: int(entry.position) ?? undefined,
            }),
          },
        ]
      : [],
  );
  return refusal('NOT_READY', notReadyWords(title), 409, { missing });
}

export async function saveDish(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<SaveDishResult> {
  const input = saveDishInput.parse(rawInput);
  requireWrite(actor, input.dishId ? 'update' : 'create');
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const content = input.content;
  const tags = normalizeTags(content.tags);

  const run = await runAs(actor, async (ctx) => {
    const uploads = new Map(
      (
        await repo.findUploads(
          ctx,
          content.photos.flatMap((photo) => (photo.kind === 'new' ? [photo.uploadId] : [])),
        )
      ).map((upload) => [upload.id, upload]),
    );
    const payload = {
      dishId: input.dishId ?? null,
      newId: input.dishId ? null : uuidv7(),
      expectedVersion: input.expectedVersion ?? null,
      key: input.idempotencyKey,
      mode: input.mode,
      title: content.title,
      slug: content.slug,
      description: content.description,
      cuisine: content.cuisine,
      priceCents: content.priceCents ?? null,
      prepMinutes: content.prepMinutes,
      flavors: content.flavors,
      tags,
      isSpecial: content.isSpecial,
      photos: content.photos.map((photo) => {
        const upload = photo.kind === 'new' ? uploads.get(photo.uploadId) : undefined;
        return {
          kind: photo.kind,
          id: photo.kind === 'new' ? photo.uploadId : photo.photoId,
          url: upload ? publicUrl(upload.key) : null,
          alt: photo.alt,
          decorative: photo.decorative,
          credit: photo.credit && {
            source: photo.credit.source,
            author: photo.credit.author,
            authorUrl: photo.credit.authorUrl,
            originalUrl: photo.credit.originalUrl,
            title: photo.credit.title,
            license: photo.credit.license,
          },
        };
      }),
      undoSeconds: menuUndoSeconds(),
    };
    const out = await repo.saveDish(ctx, payload);
    if (out.outcome === 'invalid') {
      return {
        out,
        problems: await wordProblems(ctx, out.problems, {
          title: content.title,
          slug: content.slug,
          flavors: content.flavors,
        }),
      };
    }
    if (out.outcome === 'done' && out.unchanged !== true) await auditSave(ctx, out);
    return { out, problems: [] as DishProblem[] };
  });

  const { out } = run;
  if (out.outcome === 'invalid') throw invalid(run.problems);
  if (out.outcome === 'stale' && input.dishId) {
    throw await staleVersion(actor, viewer, clock, input.dishId, input.expectedVersion ?? 0);
  }
  const error = saveOutcomeError(out, content.title, input.mode);
  if (error) throw error;
  if (out.outcome !== 'done' && out.outcome !== 'replayed') {
    throw new Error(`app_save_dish answered ${out.outcome}`);
  }

  const dishId = String(out.dishId);
  const state = stateOfOutcome(out.state);
  const title = str(out.title) ?? content.title;
  const replayed = out.outcome === 'replayed';
  if (!replayed && out.unchanged !== true) {
    const putOn = input.mode === 'put-on';
    const created = out.created === true;
    const cuisine = cuisineOf(out.cuisine);
    if (putOn && cuisine && typeof content.priceCents === 'number') {
      await noteLowPrice(actor, { id: dishId, cuisine, priceCents: content.priceCents });
    }
    await effects({
      expire: out.onMenu === true || out.was === 'on',
      changes: [
        {
          dishId,
          cuisine: cuisineOf(out.cuisine),
          kind: putOn ? 'put-on' : created ? 'created' : 'saved',
          version: int(out.version),
        },
      ],
      back: putOn ? [dishId] : [],
      at: now,
    });
  }

  const view = await runAs(actor, (ctx) => editorIn(ctx, viewer, clock, dishId));
  if (!view) throw notFound('That dish');
  const savedAs = input.mode === 'put-on' ? 'put-on' : state === 'draft' ? 'draft' : state;
  return {
    dishId,
    version: int(out.version) ?? view.version,
    state,
    slug: str(out.slug) ?? view.slug,
    replayed,
    created: out.created === true,
    notice: out.unchanged === true && !replayed ? REFUSALS.noChanges : savedNotice(savedAs, title),
    undo: replayed
      ? view.undo
      : undoFrom(out, input.mode === 'put-on' ? 'put-on' : 'photo-removed', title, 'undoEventId'),
    view,
  };
}

// ------------------------------------------------------------------ duplicate (§4.3)

const COPY_TRIES = 20;

/** A name cut at a word to fit `room` characters. */
function fitName(base: string, room: number) {
  if (codePoints(base) <= room) return base;
  const cut = Array.from(base).slice(0, room).join('');
  const space = cut.lastIndexOf(' ');
  return (space > 8 ? cut.slice(0, space) : cut).trimEnd();
}

/** "Copy of Kimchi", "Copy of Kimchi 2", …, each cut at a word to fit the name's 50. */
export function copyTitles(title: string): string[] {
  const base = `Copy of ${title}`;
  const titles = [fitName(base, DISH_LIMITS.nameMax)];
  for (let n = 2; n <= COPY_TRIES; n++) {
    const suffix = ` ${n}`;
    titles.push(`${fitName(base, DISH_LIMITS.nameMax - suffix.length)}${suffix}`);
  }
  return titles;
}

/** Each title's address, then "-2", "-3", … of the first, all within 60. */
export function copySlugs(titles: readonly string[]): string[] {
  const slugs = titles.map(addressFromName).filter((slug) => slug.length >= 2);
  const first = slugs[0] ?? 'copy';
  const more: string[] = [];
  freeAddressSuggestion(first, (candidate) => {
    more.push(candidate);
    return true;
  });
  return [...new Set([...slugs, ...more])];
}

export async function duplicateDish(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<SaveDishResult> {
  const input = dishRef.parse(rawInput);
  requireWrite(actor, 'create');
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const out = await runAs(actor, async (ctx) => {
    const source = await repo.findDish(ctx, input.dishId);
    if (!source) throw notFound('That dish');
    const titles = copyTitles(source.title);
    const result = await repo.duplicateDish(ctx, {
      sourceId: source.id,
      newId: uuidv7(),
      key: input.idempotencyKey,
      titles,
      slugs: copySlugs(titles),
    });
    if (result.outcome === 'done') {
      await audit(ctx, {
        action: 'menu.dish-duplicated',
        targetType: 'menu_item',
        targetId: String(result.dishId),
        data: { fromId: source.id, version: 1 },
      });
    }
    return result;
  });
  switch (out.outcome) {
    case 'done':
    case 'replayed':
      break;
    case 'invalid':
      throw refusal('MENU_FULL', MENU_FULL_WORDS.all, 409, { limit: 'all' });
    default: {
      const error = saveOutcomeError(out, '', 'draft');
      throw error ?? new Error(`app_duplicate_dish answered ${out.outcome}`);
    }
  }
  const dishId = String(out.dishId);
  if (out.outcome === 'done') {
    await effects({
      expire: false,
      changes: [
        {
          dishId,
          cuisine: cuisineOf(out.cuisine),
          kind: 'created',
          version: 1,
        },
      ],
      at: now,
    });
  }
  const view = await runAs(actor, (ctx) => editorIn(ctx, viewer, clock, dishId));
  if (!view) throw notFound('That dish');
  return {
    dishId,
    version: view.version,
    state: view.state,
    slug: view.slug,
    replayed: out.outcome === 'replayed',
    created: true,
    notice: duplicatedNotice(view.title),
    undo: null,
    view,
  };
}

// ------------------------------------------------------------------ price (§4.4)

/** A price cut asks for a code unless a fresh window covers it (A126.5, A138.1). */
async function codeStep(
  actor: UserActor,
  cut: boolean,
  code: unknown,
  now: Date,
): Promise<'entered' | 'window' | null> {
  if (!cut) return null;
  if (await stepUpFreshUntilFor(actor, now)) return 'window';
  await passStepUp(actor, code, now, 'menu');
  return 'entered';
}

async function priceImpactChanged(
  actor: UserActor,
  viewer: MenuViewer,
  clock: MenuClock,
  dishId: string,
  priceCents: number,
): Promise<AppError> {
  const facts = await runAs(actor, async (ctx) => {
    const dish = await repo.findDish(ctx, dishId);
    const last = await repo.findHistory(ctx, dishId, null, 20);
    const impact = dish
      ? await impactIn(ctx, clock, dishId, { kind: 'price', priceCents }, { stepUpFresh: false })
      : null;
    return { dish, change: last.find((event) => event.kind === 'price-changed'), impact };
  });
  if (!facts.dish || !facts.impact) return notFound('That dish');
  const byName = facts.change
    ? nameFor(viewer, facts.change.actorId, facts.change.actorName)
    : 'Someone';
  const words = priceMovedWords(
    byName,
    facts.dish.priceCents,
    facts.change?.at ?? clock.now,
    clock.zone,
    clock.now,
  );
  return refusal('IMPACT_CHANGED', words, 409, { impact: facts.impact }, false);
}

export async function changeDishPrice(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<ChangeDishPriceResult> {
  const input = changeDishPriceInput.parse(rawInput);
  requirePrice(actor);
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);

  const { dish, replay } = await runAs(actor, async (ctx) => {
    const keyed = await repo.findEventByKey(ctx, input.idempotencyKey);
    return {
      dish: await repo.findDish(ctx, input.dishId),
      // Only this person's press on this dish answers again; any other use of the key is refused.
      replay: keyed !== null && keyed.actorId === actor.userId && keyed.menuItemId === input.dishId,
    };
  });
  if (!dish) throw notFound('That dish');
  // A retried press answers what the first one did: the price it set already matches.
  let stepUp: 'entered' | 'window' | null = null;
  if (!replay) {
    if (dish.publishedAt === null) throw refusal('INVALID_STATE', REFUSALS.draftPrice);
    if (input.priceCents === dish.priceCents) {
      throw new AppError('INVALID_INPUT', REFUSALS.samePrice, 422, {
        fieldErrors: { priceCents: [REFUSALS.samePrice] },
      });
    }
    if (input.fromPriceCents !== dish.priceCents) {
      throw await priceImpactChanged(actor, viewer, clock, dish.id, input.priceCents);
    }
    const facts = priceChangeFacts(dish.priceCents, input.priceCents);
    if (facts.large && !input.largeChangeConfirmed) {
      const words = priceCheckWords(dish.priceCents, input.priceCents, facts.percent);
      throw refusal('PRICE_CHECK_NEEDED', words, 409, {}, false);
    }
    stepUp = await codeStep(actor, facts.cut, input.stepUp, now);
  }

  const out = await runAs(actor, async (ctx) => {
    const result = await repo.changePrice(ctx, {
      dishId: dish.id,
      expectedCents: input.fromPriceCents,
      cents: input.priceCents,
      stepUp,
      key: input.idempotencyKey,
      undoSeconds: menuUndoSeconds(),
    });
    if (result.outcome === 'done') {
      await audit(ctx, {
        action: 'menu.dish-price-changed',
        targetType: 'menu_item',
        targetId: dish.id,
        data: {
          from: int(result.fromPriceCents),
          to: int(result.priceCents),
          stepUp: stepUp ?? 'none',
          version: int(result.version),
        },
      });
    }
    return result;
  });

  switch (out.outcome) {
    case 'done':
    case 'replayed':
      break;
    case 'changed':
      throw await priceImpactChanged(actor, viewer, clock, dish.id, input.priceCents);
    case 'state':
      throw refusal('INVALID_STATE', REFUSALS.draftPrice);
    case 'invalid':
      throw new AppError('INVALID_INPUT', REFUSALS.samePrice, 422, {
        fieldErrors: { priceCents: [DISH_FIELD_ERRORS.price] },
      });
    case 'step-up':
      throw stepUpRequired('menu');
    case 'price-not-allowed':
      throw refusal('PRICE_NOT_ALLOWED', REFUSALS.priceNotAllowed, 403);
    case 'key-used':
      throw keyUsed();
    case 'not-allowed':
      throw forbidden();
    case 'demo':
      throw demoReadOnly(REFUSALS.readOnly);
    case 'not-found':
      throw notFound('That dish');
    default:
      throw new Error(`app_change_dish_price answered ${out.outcome}`);
  }

  const replayed = out.outcome === 'replayed';
  const cents = int(out.priceCents) ?? input.priceCents;
  const from = int(out.fromPriceCents) ?? input.fromPriceCents;
  if (!replayed) {
    await effects({
      expire: out.onMenu === true,
      changes: [
        {
          dishId: dish.id,
          cuisine: dish.cuisine,
          kind: 'price',
          version: int(out.version),
        },
      ],
      at: now,
    });
    if (priceChangeFacts(from, cents).percent <= -30) {
      await noteAlert('menu-price-cuts', actor.userId);
    }
  }
  const row = await rowAfter(actor, viewer, clock, dish.id);
  return {
    dishId: dish.id,
    priceCents: cents,
    fromPriceCents: from,
    notice: priceNotice(dish.title, cents),
    undo: replayed ? (row?.undo ?? null) : undoFrom(out, 'price', dish.title),
    row,
    replayed,
  };
}

// ------------------------------------------------------------------ put on, hide, put back (§4.5)

function stateOutcomeError(
  out: repo.Outcome,
  title: string,
  action: 'put-on' | 'hide' | 'put-back',
): AppError | null {
  switch (out.outcome) {
    case 'not-allowed':
      return forbidden();
    case 'demo':
      return demoReadOnly(REFUSALS.readOnly);
    case 'not-found':
      return notFound('That dish');
    case 'state': {
      const state = stateOfOutcome(out.state);
      return refusal('INVALID_STATE', stateRefusalWords(title, action, state), 409, { state });
    }
    case 'menu-full':
      return refusal('MENU_FULL', MENU_FULL_WORDS.menu, 409, { limit: 'menu' });
    case 'not-ready':
      return notReadyRefusal(out, title);
    case 'invalid': {
      const why = list(out.problems).find(isRecord)?.why;
      const words =
        why === 'characters' ? DISH_FIELD_ERRORS.characters : DISH_FIELD_ERRORS.hideReasonLong;
      return new AppError('INVALID_INPUT', words, 422, { fieldErrors: { reason: [words] } });
    }
    case 'key-used':
      return keyUsed();
    default:
      return null;
  }
}

async function stateWrite(
  actor: UserActor,
  dishId: string,
  action: 'put-on' | 'hide' | 'put-back',
  payload: Record<string, unknown>,
  key: string,
) {
  return runAs(actor, async (ctx) => {
    const dish = await repo.findDish(ctx, dishId);
    if (!dish) throw notFound('That dish');
    const out = await repo.changeState(ctx, {
      dishId,
      action,
      payload,
      key,
      undoSeconds: menuUndoSeconds(),
    });
    if (out.outcome === 'done') {
      const unpaid = ordersOf(out.unpaidOrders);
      const data =
        action === 'put-on'
          ? { first: str(out.was) === 'draft' }
          : action === 'hide'
            ? {
                reasonGiven: typeof payload.reason === 'string' && payload.reason.length > 0,
                unpaidOrders: unpaid.length,
                cancelUnpaid: payload.kitchenCanMake === false,
              }
            : { keptSoldOut: isRecord(out.soldOut) };
      await audit(ctx, {
        action:
          action === 'put-on'
            ? 'menu.dish-put-on'
            : action === 'hide'
              ? 'menu.dish-hidden'
              : 'menu.dish-put-back',
        targetType: 'menu_item',
        targetId: dishId,
        data: { ...data, version: int(out.version) },
      });
    }
    return { dish, out };
  });
}

/**
 * Security S9: a dish going on the menu at half its category's median price or less logs an
 * alert, as a deep price cut does. It blocks nothing.
 */
async function noteLowPrice(
  actor: UserActor,
  dish: { id: string; cuisine: Cuisine; priceCents: number | null },
) {
  if (dish.priceCents === null) return;
  const cents = dish.priceCents;
  try {
    const median = await runAs(actor, (ctx) => repo.medianMenuPrice(ctx, dish.cuisine, dish.id));
    if (median !== null && cents * 2 <= median) {
      logger.warn(
        {
          alert: 'menu-low-price-put-on',
          userId: actor.userId,
          dishId: dish.id,
          priceCents: cents,
          medianCents: Math.round(median),
        },
        "a dish went on the menu at half its category's median price or less",
      );
    }
  } catch (error) {
    logger.warn({ err: error, dishId: dish.id }, 'low price alert not checked');
  }
}

export async function putDishOnMenu(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<DishStateResult> {
  const input = dishRef.parse(rawInput);
  requireWrite(actor, 'update');
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const { dish, out } = await stateWrite(actor, input.dishId, 'put-on', {}, input.idempotencyKey);
  const error = stateOutcomeError(out, dish.title, 'put-on');
  if (error) throw error;
  const replayed = out.outcome === 'replayed';
  if (!replayed) {
    await noteLowPrice(actor, { id: dish.id, cuisine: dish.cuisine, priceCents: dish.priceCents });
    await effects({
      expire: true,
      changes: [
        { dishId: dish.id, cuisine: dish.cuisine, kind: 'put-on', version: int(out.version) },
      ],
      back: [dish.id],
      at: now,
    });
  }
  const row = await rowAfter(actor, viewer, clock, dish.id);
  return {
    dishId: dish.id,
    state: stateOfOutcome(out.state),
    notice: putOnNotice(dish.title),
    undo: replayed ? (row?.undo ?? null) : undoFrom(out, 'put-on', dish.title),
    row,
    replayed,
  };
}

/**
 * CP2's "No, cancel them now": the first 20 orders settled in turn as the system, after the hide's
 * commit; the rest, and any Stripe couldn't settle, go to the retry (security S6).
 */
async function cancelUnpaid(
  dishId: string,
  all: { id: string; number: string }[],
  by: string,
  now: Date,
) {
  const cancelled: string[] = [];
  const paidMeanwhile: string[] = [];
  const orders = all.slice(0, DISH_LIMITS.hideCancelsInline);
  const pending: { id: string; number: string }[] = all.slice(DISH_LIMITS.hideCancelsInline);
  // Each order settles in its own transaction with Stripe; one that fails is retried by the job.
  const results = await inTurn(orders, async (order) => {
    try {
      return await expireUnpaidOrder(order.id, now, 'dish-off-menu', { dishIds: [dishId], by });
    } catch (error) {
      logger.warn({ err: error, orderId: order.id }, 'unpaid order not settled inline');
      return 'failed' as const;
    }
  });
  for (const [index, order] of orders.entries()) {
    const result = results[index];
    if (result === 'expired') cancelled.push(order.number);
    else if (result === 'paid') paidMeanwhile.push(order.number);
    else if (result !== 'none') pending.push(order);
  }
  return { cancelled, paidMeanwhile, pending };
}

/**
 * §15: the retry for one unpaid order a hide didn't settle inline, as the system. It acts only
 * while the hide still stands for the order (security S5): not undone, the dish still off the
 * menu, the order one the hide named, still holding the dish and waiting for payment. Otherwise,
 * and for an order settled since, it answers `none` (or `paid`, when the payment won) and leaves
 * it alone; one whose payment is still processing throws, so the step runs again.
 */
export async function cancelUnpaidForHiddenDish(
  data: { dishId: string; eventId: string; orderId: string; by: string },
  now = new Date(),
) {
  const stands = await runAsSystem('menu unpaid cancel', (ctx) => repo.hideStillCancels(ctx, data));
  if (!stands) return 'none';
  const result = await expireUnpaidOrder(data.orderId, now, 'dish-off-menu', {
    dishIds: [data.dishId],
    by: data.by,
  });
  if (result === 'wait') throw new Error('the payment is still processing');
  return result;
}

export async function hideDish(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<HideDishResult> {
  const input = hideDishInput.parse(rawInput);
  requireWrite(actor, 'update');
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const { dish, out } = await stateWrite(
    actor,
    input.dishId,
    'hide',
    {
      reason: input.reason,
      kitchenCanMake: input.kitchenCanMake,
      expectedUnpaidOrderIds: input.expectedUnpaidOrderIds,
    },
    input.idempotencyKey,
  );

  if (out.outcome === 'impact-changed' || out.outcome === 'answer-needed') {
    const impact = await runAs(actor, (ctx) =>
      impactIn(ctx, clock, dish.id, { kind: 'hide' }, { stepUpFresh: false }),
    );
    if (out.outcome === 'answer-needed') {
      throw refusal('KITCHEN_ANSWER_NEEDED', REFUSALS.kitchenAnswer, 409, { impact }, false);
    }
    const left = ordersOf(out.leftOrders);
    const waiting = ordersOf(out.unpaidOrders);
    const expected = new Set(input.expectedUnpaidOrderIds);
    const words = unpaidMovedWords(
      left.filter((order) => order.status !== 'CANCELLED').map((order) => order.number),
      waiting.filter((order) => !expected.has(order.id)).map((order) => order.number),
      dish.title,
    );
    throw refusal('IMPACT_CHANGED', words, 409, { impact }, false);
  }
  const error = stateOutcomeError(out, dish.title, 'hide');
  if (error) throw error;

  const replayed = out.outcome === 'replayed';
  let settled = {
    cancelled: [] as string[],
    paidMeanwhile: [] as string[],
    pending: [] as { id: string; number: string }[],
  };
  if (!replayed) {
    const unpaid = ordersOf(out.unpaidOrders);
    if (out.kitchenCanMake === false && unpaid.length > 0) {
      settled = await cancelUnpaid(dish.id, unpaid, actor.userId, now);
      const eventId = str(out.eventId);
      if (settled.pending.length > 0 && eventId) {
        await requestUnpaidCancel({
          dishId: dish.id,
          eventId,
          orderIds: settled.pending.map((order) => order.id),
          by: actor.userId,
        });
      }
    }
    await effects({
      expire: true,
      changes: [
        { dishId: dish.id, cuisine: dish.cuisine, kind: 'hidden', version: int(out.version) },
      ],
      left: [dish.id],
      at: now,
    });
    await noteAlert('menu-hides', actor.userId);
  } else if (isRecord(out.changes) && out.changes.kitchenCanMake === false) {
    // The first press may have stopped between its commit and its cancellations: queue them again
    // (the retry ids match the first press's, and each step checks its order still waits).
    const named = ordersOf(out.changes.cancelledOrders);
    const eventId = str(out.eventId);
    if (named.length > 0 && eventId) {
      await requestUnpaidCancel({
        dishId: dish.id,
        eventId,
        orderIds: named.map((order) => order.id),
        by: actor.userId,
      });
    }
  }
  const outcome = {
    cancelled: settled.cancelled,
    paidMeanwhile: settled.paidMeanwhile,
    pending: settled.pending.map((order) => order.number),
  };
  const row = await rowAfter(actor, viewer, clock, dish.id);
  return {
    dishId: dish.id,
    state: replayed ? (row?.state ?? 'hidden') : 'hidden',
    notice: hiddenNotice(dish.title, outcome),
    undo: replayed ? (row?.undo ?? null) : undoFrom(out, 'hidden', dish.title),
    row,
    replayed,
    cancelled: outcome.cancelled.map((number) => ({ number })),
    paidMeanwhile: outcome.paidMeanwhile.map((number) => ({ number })),
    pending: outcome.pending.map((number) => ({ number })),
  };
}

export async function putDishBack(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<DishStateResult> {
  const input = putDishBackInput.parse(rawInput);
  requireWrite(actor, 'update');
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const { dish, out } = await stateWrite(
    actor,
    input.dishId,
    'put-back',
    {
      keepSoldOut: input.keepSoldOut,
      todayOpensAt: clock.todayOpensAt?.toISOString() ?? null,
    },
    input.idempotencyKey,
  );
  if (out.outcome === 'sold-out-confirm') {
    const words = soldOutConfirmWords(dish.title);
    throw refusal(
      'SOLD_OUT_CONFIRM_NEEDED',
      words,
      409,
      { soldOutAt: str(out.soldOutAt) ?? undefined, byName: str(out.byName) },
      false,
    );
  }
  const error = stateOutcomeError(out, dish.title, 'put-back');
  if (error) throw error;
  const replayed = out.outcome === 'replayed';
  if (!replayed) {
    await effects({
      expire: true,
      changes: [
        { dishId: dish.id, cuisine: dish.cuisine, kind: 'put-back', version: int(out.version) },
      ],
      back: [dish.id],
      at: now,
    });
  }
  const soldOut = isRecord(out.soldOut) ? out.soldOut : null;
  const row = await rowAfter(actor, viewer, clock, dish.id);
  return {
    dishId: dish.id,
    state: replayed ? (row?.state ?? 'on') : 'on',
    notice: putBackNotice(
      dish.title,
      soldOut ? { byName: str(soldOut.byName), since: date(soldOut.at) } : null,
      clock.zone,
      clock.now,
    ),
    undo: replayed ? (row?.undo ?? null) : undoFrom(out, 'put-back', dish.title),
    row,
    replayed,
  };
}

// ------------------------------------------------------------------ delete (§4.6)

export async function deleteDish(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<DeleteDishResult> {
  const input = deleteDishInput.parse(rawInput);
  requireWrite(actor, 'delete');
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const { dish, out } = await runAs(actor, async (ctx) => {
    const found = await repo.findDish(ctx, input.dishId);
    if (!found) throw notFound('That dish');
    const result = await repo.deleteDish(ctx, found.id, input.expectedVersion);
    if (result.outcome === 'done') {
      await audit(ctx, {
        action: 'menu.dish-deleted',
        targetType: 'menu_item',
        targetId: found.id,
        data: {
          title: found.title,
          slug: found.slug,
          favorites: int(result.favorites) ?? 0,
          campaignsTouched: list(result.campaignsTouched).flatMap((c) =>
            isRecord(c) && str(c.id) ? [String(c.id)] : typeof c === 'string' ? [c] : [],
          ),
          version: found.version,
        },
      });
    }
    return { dish: found, out: result };
  });
  switch (out.outcome) {
    case 'done':
      break;
    case 'stale':
      throw await staleVersion(actor, viewer, clock, dish.id, input.expectedVersion);
    case 'was-ordered': {
      const count = int(out.count) ?? 1;
      throw refusal('DISH_WAS_ORDERED', wasOrderedWords(dish.title, count), 409, {
        orderedCount: count,
      });
    }
    case 'in-campaign': {
      const campaigns = list(out.campaigns).flatMap((c) =>
        isRecord(c) && str(c.id)
          ? [
              {
                id: String(c.id),
                title: String(c.title),
                statusWords: campaignStatusWords(str(c.status)),
              },
            ]
          : [],
      );
      throw refusal('DISH_IN_CAMPAIGN', inCampaignWords(dish.title, campaigns), 409, {
        campaigns,
      });
    }
    case 'not-allowed':
      throw forbidden();
    case 'demo':
      throw demoReadOnly(REFUSALS.readOnly);
    case 'not-found':
      throw notFound('That dish');
    default:
      throw new Error(`app_delete_dish answered ${out.outcome}`);
  }
  const wasOnMenu = out.wasOnMenu === true;
  await effects({
    expire: wasOnMenu,
    changes: [{ dishId: dish.id, cuisine: dish.cuisine, kind: 'deleted', version: null }],
    left: wasOnMenu ? [dish.id] : [],
    at: now,
  });
  return { dishId: dish.id, notice: deletedNotice(dish.title) };
}

const campaignStatusWords = (status: string | null) =>
  status ? `${status.charAt(0).toUpperCase()}${status.slice(1)}` : 'Live';

// ------------------------------------------------------------------ the menu order (§4.7)

export async function saveMenuOrder(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<SaveMenuOrderResult> {
  const input = saveMenuOrderInput.parse(rawInput);
  requireWrite(actor, 'update');
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const out = await runAs(actor, async (ctx) => {
    const result = await repo.saveMenuOrder(ctx, {
      cuisine: input.cuisine,
      ids: input.orderedIds,
      expected: input.expectedOrderVersion,
      key: input.idempotencyKey,
      undoSeconds: menuUndoSeconds(),
    });
    if (result.outcome === 'done' && (int(result.moved) ?? 0) > 0) {
      await audit(ctx, {
        action: 'menu.order-changed',
        targetType: 'menu_order',
        targetId: input.cuisine,
        data: { cuisine: input.cuisine, moved: int(result.moved) ?? 0 },
      });
    }
    return result;
  });
  switch (out.outcome) {
    case 'done':
    case 'replayed':
      break;
    case 'stale-order':
      throw await staleOrder(actor, viewer, clock, input.cuisine, out);
    case 'invalid':
      throw new AppError('INVALID_INPUT', ORDER_MEMBERS_WORDS, 422, {
        fieldErrors: { orderedIds: [ORDER_MEMBERS_WORDS] },
      });
    case 'key-used':
      throw keyUsed();
    case 'not-allowed':
      throw forbidden();
    case 'demo':
      throw demoReadOnly(REFUSALS.readOnly);
    default:
      throw new Error(`app_save_menu_order answered ${out.outcome}`);
  }
  const replayed = out.outcome === 'replayed';
  const orderVersion = int(out.orderVersion) ?? input.expectedOrderVersion;
  if (!replayed && out.unchanged !== true) {
    await effects({
      expire: true,
      changes: [{ dishId: null, cuisine: input.cuisine, kind: 'order', version: orderVersion }],
      at: now,
    });
  }
  return {
    cuisine: input.cuisine,
    orderVersion,
    notice: orderSavedNotice(input.cuisine),
    undo: replayed ? null : undoFrom(out, 'moved', ''),
    replayed,
  };
}

async function staleOrder(
  actor: UserActor,
  viewer: MenuViewer,
  clock: MenuClock,
  cuisine: Cuisine,
  out: repo.Outcome,
): Promise<AppError> {
  const latestOrder = await runAs(actor, (ctx) => menuOrderIn(ctx, viewer, clock, cuisine));
  // `app_staff_names` already masks the name for the demo admin.
  const byName = str(out.byName) ?? 'Someone';
  const words = staleOrderWords(byName, cuisine, date(out.at) ?? clock.now, clock.zone, clock.now);
  return refusal('STALE_ORDER', words, 409, { latestOrder }, false);
}

// ------------------------------------------------------------------ sold out from here (§4.8)

export async function setDishSoldOut(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<SetDishSoldOutResult> {
  const input = setDishSoldOutInput.parse(rawInput);
  requireRead(actor);
  if (actor.isDemo) throw demoReadOnly(REFUSALS.readOnly);
  if (!can(actor.role, { menu: ['read', 'update-availability'] })) throw forbidden();
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  let result: Awaited<ReturnType<typeof setDishAvailability>>;
  try {
    result = await setDishAvailability(
      actor,
      { dishId: input.dishId, available: input.available },
      now,
      { from: 'menu-admin', idempotencyKey: input.idempotencyKey },
    );
  } catch (error) {
    if (error instanceof AppError && error.code === 'DISH_NOT_ON_MENU') {
      const title = await runAs(
        actor,
        async (ctx) => (await repo.findDish(ctx, input.dishId))?.title,
      );
      if (title) throw refusal('DISH_NOT_ON_MENU', notOnMenuSoldOutWords(title));
    }
    throw error;
  }
  const row = await rowAfter(actor, viewer, clock, input.dishId);
  const step: DishUndoStep = input.available ? 'back-on' : 'sold-out';
  const undoUntil = result.undoUntil ?? null;
  const at = undoUntil ? await runAs(actor, (ctx) => repo.dbNow(ctx)).catch(() => now) : now;
  return {
    dishId: result.dishId,
    title: result.title,
    available: result.available,
    changed: result.changed,
    notice: soldOutNotice(result.title, result.available),
    undo:
      result.eventId && undoUntil
        ? {
            eventId: result.eventId,
            until: undoUntil,
            at: at.toISOString(),
            step,
            label: undoLabel(step, result.title),
          }
        : null,
    row,
  };
}

// ------------------------------------------------------------------ Undo (§4.9)

function undoOutcomeError(
  out: repo.Outcome,
  step: DishUndoStep,
  title: string,
  cuisine: Cuisine | null,
): AppError | null {
  switch (out.outcome) {
    case 'not-allowed':
      return forbidden();
    case 'demo':
      return demoReadOnly(REFUSALS.readOnly);
    case 'not-found':
      return notFound('That change');
    case 'not-yours':
      return refusal('FORBIDDEN', REFUSALS.undoNotYours, 403);
    case 'window-over':
      return refusal('UNDO_WINDOW_OVER', REFUSALS.undoOver);
    case 'state':
      return refusal('INVALID_STATE', undoRefusalWords(step, title, cuisine), 409, {
        state: stateOfOutcome(out.state),
      });
    case 'changed':
      return step === 'price'
        ? refusal('IMPACT_CHANGED', undoRefusalWords(step, title, cuisine))
        : refusal('INVALID_STATE', undoRefusalWords(step, title, cuisine));
    case 'stale':
      return refusal('STALE_VERSION', undoRefusalWords(step, title, cuisine));
    case 'menu-full':
      return refusal('MENU_FULL', MENU_FULL_WORDS.menu, 409, { limit: 'menu' });
    case 'not-ready':
      return notReadyRefusal(out, title);
    case 'price-not-allowed':
      return refusal('PRICE_NOT_ALLOWED', REFUSALS.priceNotAllowed, 403);
    case 'invalid':
      return new AppError('INVALID_INPUT', DISH_FIELD_ERRORS.photosMax, 422, {
        fieldErrors: { photos: [DISH_FIELD_ERRORS.photosMax] },
      });
    default:
      return null;
  }
}

export async function undoDish(
  actor: UserActor,
  rawInput: unknown,
  now = new Date(),
): Promise<UndoDishResult> {
  const input = undoDishInput.parse(rawInput);
  requireWrite(actor, 'update');
  const viewer = viewerOf(actor);
  const clock = await menuClock(now);
  const { event, dish, out } = await runAs(actor, async (ctx) => {
    const found = await repo.findEvent(ctx, input.eventId);
    if (!found) throw notFound('That change');
    requireUndoStep(actor, found.kind);
    const target = await repo.findDish(ctx, found.menuItemId);
    const result = await repo.undoDish(ctx, found.id, menuUndoSeconds());
    if (result.outcome === 'done') {
      await audit(ctx, {
        action: 'menu.undone',
        targetType: 'menu_item',
        targetId: found.menuItemId,
        data: { step: str(result.step), of: found.id, version: int(result.version) },
      });
    }
    return { event: found, dish: target, out: result };
  });
  const step = undoStepOf(event.kind);
  if (!step) throw notFound('That change');
  const title = str(out.title) ?? dish?.title ?? '';
  const changes = isRecord(event.changes) ? event.changes : {};
  const cuisine =
    step === 'moved'
      ? cuisineOf(changes.cuisine)
      : (cuisineOf(out.cuisine) ?? dish?.cuisine ?? null);
  if (out.outcome === 'stale-order' && cuisine) {
    throw await staleOrder(actor, viewer, clock, cuisine, out);
  }
  const error = undoOutcomeError(out, step, title, cuisine);
  if (error) throw error;
  if (out.outcome !== 'done' && out.outcome !== 'replayed') {
    throw new Error(`app_undo_dish answered ${out.outcome}`);
  }

  const replayed = out.outcome === 'replayed';
  const result = str(out.result);
  const state = str(out.state) ? stateOfOutcome(out.state) : null;
  const dishId = str(out.dishId) ?? event.menuItemId;
  if (!replayed) {
    const leaves = (step === 'put-on' || step === 'put-back') && result !== 'on';
    const comesBack = step === 'hidden';
    await effects({
      expire: step !== 'moved' ? out.onMenu === true || leaves : true,
      changes: [
        {
          dishId: step === 'moved' ? null : dishId,
          cuisine,
          kind: 'undone',
          version: step === 'moved' ? int(out.orderVersion) : int(out.version),
        },
      ],
      left: leaves ? [dishId] : [],
      back: comesBack ? [dishId] : [],
      availability:
        step === 'sold-out' || step === 'back-on'
          ? [{ dishId, available: step === 'sold-out' }]
          : [],
      at: now,
    });
  }
  const firstPutOn = step === 'put-on' && changes.first === true;
  const row = step === 'moved' ? null : await rowAfter(actor, viewer, clock, dishId);
  return {
    eventId: str(out.eventId) ?? str(out.undone) ?? input.eventId,
    step,
    dishId: step === 'moved' ? null : dishId,
    cuisine,
    notice: undoneNotice(step === 'put-on' && !firstPutOn ? 'put-back' : step, {
      title,
      cuisine,
      result: result ? stateOfOutcome(result) : state,
      priceCents: int(changes.from) ?? undefined,
      cancelled: ordersOf(changes.cancelledOrders).map((order) => order.number),
    }),
    state,
    version: step === 'photo-removed' ? int(out.version) : null,
    orderVersion: step === 'moved' ? int(out.orderVersion) : null,
    row,
    replayed,
  };
}
