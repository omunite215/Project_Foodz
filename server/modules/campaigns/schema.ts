import { z } from 'zod';
import type { SiteLink } from '@/lib/site-links';
import type { CouponStatus } from '@/server/modules/coupons/schema';
import type { OpeningHours } from '@/server/modules/menu/schema';
import { cleanLine, codePoints, requiredLine } from '@/server/modules/promotions/text-input';
import { searchTerm } from '@/server/modules/users/schema';

/*
 * F12 campaigns: the contract as code (docs/features/F12/contract.md §1–§6). Inputs are strict;
 * every instant crossing to the browser is ISO with Z; every word comes from text.ts.
 */

export const CAMPAIGN_PLACEMENTS = ['ANNOUNCEMENT_BAR', 'HOME_CAROUSEL', 'MENU_TOP'] as const;
export type CampaignPlacement = (typeof CAMPAIGN_PLACEMENTS)[number];

export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'live', 'paused', 'ended'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const HIDDEN_REASONS = [
  'code-off',
  'code-not-started',
  'code-ended',
  'code-used-up',
  'no-dish',
] as const;
export type HiddenReason = (typeof HIDDEN_REASONS)[number];

/** The B10 codes inside `INVALID_INPUT.details.problems` (§0, §20). */
export const PROMOTION_PROBLEM_CODES = [
  'CAMPAIGN_LINK_NOT_SITE_PATH',
  'DISH_NOT_FOUND',
  'DISH_SLUG_INVALID',
  'IMAGE_LINK_INVALID',
  'PLACEMENT_FIELD_NOT_ALLOWED',
  'SCHEDULE_INVALID',
  'TIME_DOES_NOT_EXIST',
  'TIME_AMBIGUOUS',
  'COUPON_NOT_PUBLIC',
  'CODE_RESERVED',
] as const;
export type PromotionProblemCode = (typeof PROMOTION_PROBLEM_CODES)[number];

export interface PromotionProblem {
  field: string;
  code: PromotionProblemCode;
  words: string;
}

/** What `campaign_versions.changed_fields` names. */
export const CHANGED_FIELDS = [
  'title',
  'subtitle',
  'code',
  'dishes',
  'picture',
  'button',
  'schedule',
  'order',
] as const;
export type ChangedField = (typeof CHANGED_FIELDS)[number];

export const HISTORY_KINDS = [
  'created',
  'saved',
  'duplicated',
  'seeded',
  'scheduled',
  'rescheduled',
  'went-live-now',
  'started',
  'paused',
  'resumed',
  'ended-early',
  'ended',
  'order-changed',
  'undone',
] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];

/** Per placement: what shows at once, and the field caps (§4.4). */
export const PLACEMENT_LIMITS = { ANNOUNCEMENT_BAR: 1, MENU_TOP: 1, HOME_CAROUSEL: 5 } as const;
export const CAMPAIGN_LIMITS = {
  title: 60,
  subtitle: 160,
  barSubtitle: 100,
  buttonWords: 24,
  pictureAlt: 125,
  homeDishes: 4,
  menuDishes: 6,
  pageSize: 50,
} as const;

export const CAMPAIGN_FIELD_ERRORS = {
  titleMissing: 'Enter a title.',
  titleLong: 'Keep the title to 60 characters.',
  subtitleLong: 'Keep the subtitle to 160 characters.',
  barSubtitleLong: 'Keep the subtitle to 100 characters.',
  buttonWordsMissing: "Add the button's words.",
  buttonWordsLong: 'Keep the words to 24 characters.',
  altLong: 'Keep the description to 125 characters.',
  altMissing: 'Describe the picture, or mark it as decorative.',
  dishesHome: 'Choose up to 4 dishes.',
  dishesMenu: 'Choose up to 6 dishes.',
  dishesMenuMissing: 'Choose at least one dish.',
  dishesRepeated: 'Each dish can be chosen once.',
} as const;

// ------------------------------------------------------------------ schedule (§3.2)

export const isoDate = z.iso.date();
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const fold = z.enum(['first', 'second']);

export const wallClock = z
  .object({ date: isoDate, time: clockTime, fold: fold.optional() })
  .strict();
export type WallClockInput = z.infer<typeof wallClock>;

export const startInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('now') }).strict(),
  z
    .object({ kind: z.literal('at'), date: isoDate, time: clockTime, fold: fold.optional() })
    .strict(),
  z.object({ kind: z.literal('keep') }).strict(),
]);
export const scheduleInput = z.object({ start: startInput, end: wallClock }).strict();
export type ScheduleInput = z.infer<typeof scheduleInput>;

// ------------------------------------------------------------------ content (§5.1)

export const pictureInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('upload'),
      uploadId: z.uuid(),
      alt: cleanLine(CAMPAIGN_LIMITS.pictureAlt, CAMPAIGN_FIELD_ERRORS.altLong).nullable(),
      decorative: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('url'),
      url: z.string().max(4096),
      alt: cleanLine(CAMPAIGN_LIMITS.pictureAlt, CAMPAIGN_FIELD_ERRORS.altLong).nullable(),
      decorative: z.boolean(),
    })
    .strict(),
]);
export type PictureInput = z.infer<typeof pictureInput>;

export const campaignContentInput = z
  .object({
    title: requiredLine(
      CAMPAIGN_LIMITS.title,
      CAMPAIGN_FIELD_ERRORS.titleLong,
      CAMPAIGN_FIELD_ERRORS.titleMissing,
    ),
    subtitle: cleanLine(CAMPAIGN_LIMITS.subtitle, CAMPAIGN_FIELD_ERRORS.subtitleLong).nullable(),
    couponId: z.uuid().nullable(),
    dishIds: z
      .array(z.uuid())
      .max(CAMPAIGN_LIMITS.menuDishes, CAMPAIGN_FIELD_ERRORS.dishesMenu)
      .refine((ids) => new Set(ids).size === ids.length, CAMPAIGN_FIELD_ERRORS.dishesRepeated),
    picture: pictureInput.nullable(),
    button: z
      .object({
        label: requiredLine(
          CAMPAIGN_LIMITS.buttonWords,
          CAMPAIGN_FIELD_ERRORS.buttonWordsLong,
          CAMPAIGN_FIELD_ERRORS.buttonWordsMissing,
        ),
        href: z.string().max(400),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type CampaignContentInput = z.infer<typeof campaignContentInput>;

export const orderInput = z
  .object({
    aboveId: z.uuid().nullable(),
    belowId: z.uuid().nullable(),
    seen: z.array(z.uuid()).max(50),
  })
  .strict();
export type OrderInput = z.infer<typeof orderInput>;

export const SAVE_MODES = ['draft', 'schedule', 'live-now', 'save'] as const;
export type SaveMode = (typeof SAVE_MODES)[number];

export const saveCampaignInput = z
  .object({
    campaignId: z.uuid().optional(),
    expectedVersion: z.int().min(1).optional(),
    idempotencyKey: z.uuid(),
    placement: z.enum(CAMPAIGN_PLACEMENTS),
    content: campaignContentInput,
    schedule: scheduleInput.nullable(),
    mode: z.enum(SAVE_MODES),
    order: orderInput.nullable(),
    restoredFrom: z.int().min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.campaignId && value.expectedVersion === undefined) {
      ctx.addIssue({ code: 'custom', path: ['expectedVersion'], message: 'Required.' });
    }
    const start = value.schedule?.start.kind;
    if (value.mode === 'schedule' && start !== 'at') {
      ctx.addIssue({ code: 'custom', path: ['schedule', 'start'], message: 'Enter a start date.' });
    }
    if (value.mode === 'live-now' && start !== 'now') {
      ctx.addIssue({
        code: 'custom',
        path: ['schedule', 'start'],
        message: 'Choose Now to go live.',
      });
    }
    if (value.mode === 'draft' && start === 'now') {
      ctx.addIssue({
        code: 'custom',
        path: ['schedule', 'start'],
        message: 'A draft has no Now start.',
      });
    }
    const { subtitle, dishIds } = value.content;
    if (
      value.placement === 'ANNOUNCEMENT_BAR' &&
      subtitle !== null &&
      codePoints(subtitle) > CAMPAIGN_LIMITS.barSubtitle
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['content', 'subtitle'],
        message: CAMPAIGN_FIELD_ERRORS.barSubtitleLong,
      });
    }
    if (value.placement === 'HOME_CAROUSEL' && dishIds.length > CAMPAIGN_LIMITS.homeDishes) {
      ctx.addIssue({
        code: 'custom',
        path: ['content', 'dishIds'],
        message: CAMPAIGN_FIELD_ERRORS.dishesHome,
      });
    }
    if (value.placement === 'MENU_TOP' && dishIds.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['content', 'dishIds'],
        message: CAMPAIGN_FIELD_ERRORS.dishesMenuMissing,
      });
    }
  });
export type SaveCampaignInput = z.infer<typeof saveCampaignInput>;

export const campaignRef = z.object({ campaignId: z.uuid(), idempotencyKey: z.uuid() }).strict();
export const deleteDraftInput = z
  .object({ campaignId: z.uuid(), expectedVersion: z.int().min(1) })
  .strict();
export const undoCampaignInput = z.object({ eventId: z.uuid() }).strict();
export const campaignIdInput = z.object({ campaignId: z.uuid() }).strict();
/** Rows a list holds, read again by id whatever their tab (design 1.10): 50 at most. */
export const campaignRowsInput = z.object({ ids: z.array(z.uuid()).min(1).max(50) }).strict();
export const campaignHistoryInput = z
  .object({ campaignId: z.uuid(), cursor: z.string().max(200).optional() })
  .strict();
export const campaignVersionInput = z
  .object({ campaignId: z.uuid(), version: z.int().min(1) })
  .strict();

/** The builder's unsaved form (§6.5): every field optional, nothing refused for content. */
export const campaignNotesInput = z
  .object({
    campaignId: z.uuid().optional(),
    placement: z.enum(CAMPAIGN_PLACEMENTS).optional(),
    content: z
      .object({
        title: z.string().max(400).optional(),
        subtitle: z.string().max(1000).nullable().optional(),
        couponId: z.uuid().nullable().optional(),
        dishIds: z.array(z.uuid()).max(20).optional(),
        picture: z.unknown().optional(),
        button: z
          .object({ label: z.string().max(200), href: z.string().max(400) })
          .strict()
          .nullable()
          .optional(),
      })
      .strict()
      .optional(),
    schedule: z
      .object({
        start: z
          .object({
            kind: z.enum(['now', 'at', 'keep']),
            date: z.string().max(20).optional(),
            time: z.string().max(10).optional(),
            fold: fold.optional(),
          })
          .strict()
          .optional(),
        end: z
          .object({
            date: z.string().max(20).optional(),
            time: z.string().max(10).optional(),
            fold: fold.optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .nullable()
      .optional(),
    order: orderInput.nullable().optional(),
  })
  .strict();
export type CampaignNotesInput = z.infer<typeof campaignNotesInput>;

// ------------------------------------------------------------------ the list (§6.1)

export const CAMPAIGN_TABS = ['live', 'scheduled', 'paused', 'drafts', 'ended'] as const;
export type CampaignTab = (typeof CAMPAIGN_TABS)[number];

export const campaignsQueryInput = z
  .object({
    tab: z.enum(CAMPAIGN_TABS).default('live').catch('live'),
    q: z.string().default('').catch('').transform(searchTerm),
    placement: z.enum(['all', 'bar', 'home', 'menu']).default('all').catch('all'),
    sort: z.enum(['start', 'end', 'edited']).optional().catch(undefined),
    dir: z.enum(['asc', 'desc']).optional().catch(undefined),
    page: z.int().min(1).max(1000).default(1).catch(1),
  })
  .strict();
export type CampaignsQuery = z.infer<typeof campaignsQueryInput>;

export const PLACEMENT_FILTER: Record<'bar' | 'home' | 'menu', CampaignPlacement> = {
  bar: 'ANNOUNCEMENT_BAR',
  home: 'HOME_CAROUSEL',
  menu: 'MENU_TOP',
};

export const timelineInput = z
  .object({
    from: isoDate.optional(),
    placement: z.enum(['all', 'bar', 'home', 'menu']).optional(),
  })
  .strict();

// ------------------------------------------------------------------ DTOs (§5–§6)

export interface ShowingLine {
  kind: 'shown' | 'hidden' | 'outranked';
  reason: HiddenReason | 'first-wins' | 'home-full' | null;
  words: string;
  spoken: string;
}

export interface CampaignActions {
  pause: boolean;
  resume: boolean;
  endNow: boolean;
  duplicate: boolean;
  deleteDraft: boolean;
  readOnly: boolean;
}

export interface CampaignUndo {
  eventId: string;
  until: string;
  step: 'pause' | 'end';
}

export interface CampaignRow {
  id: string;
  title: string;
  placement: CampaignPlacement;
  placementWords: string;
  status: CampaignStatus;
  statusWords: string;
  statusSpoken: string;
  showing: ShowingLine | null;
  partHidden: { kind: 'button' | 'picture'; words: string }[];
  code: string | null;
  dishCount: number;
  startsAt: string | null;
  endsAt: string | null;
  effectiveEndsAt: string | null;
  pausedBy: string | null;
  pausedAt: string | null;
  endedEarly: { by: string; at: string } | null;
  editedBy: string;
  editedAt: string;
  version: number;
  scheduleVersion: number;
  actions: CampaignActions;
  undo: CampaignUndo | null;
}

export interface CampaignsPage {
  serverNow: string;
  query: CampaignsQuery;
  rows: CampaignRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: 50;
  counts: Record<CampaignTab, number>;
  captionWords: string;
  countWords: string;
}

export interface PlacementCard {
  placement: CampaignPlacement;
  nameWords: string;
  limitWords: string;
  shown: { id: string; title: string; metaWords: string }[];
  countWords: string | null;
  lines: {
    kind: 'outranked' | 'hidden' | 'next';
    campaignId: string;
    words: string;
    /** A hidden line's title, at the start of its words, drawn as a link to it (design 1.3). */
    title: string | null;
  }[];
  nothingWords: string | null;
}

export interface PlacementsNow {
  serverNow: string;
  atWords: string;
  cards: PlacementCard[];
}

export interface TimelineBar {
  id: string;
  title: string;
  status: CampaignStatus;
  startsAt: string;
  endsAt: string;
  spans: { from: string; to: string; kind: 'shows' | 'outranked' | 'hidden' }[];
  labelWords: string;
  tooltipWords: string;
  listWords: string;
  listLineWords: string | null;
  clockChangeWords: string | null;
}

export interface TimelineLane {
  placement: CampaignPlacement;
  nameWords: string;
  limitWords: string;
  bars: TimelineBar[];
  emptyWords: string | null;
}

export interface Timeline {
  serverNow: string;
  from: string;
  to: string;
  rangeWords: string;
  earlierAllowed: boolean;
  lanes: TimelineLane[];
  clockChanges: { at: string; direction: 'forward' | 'back'; words: string }[];
}

export interface WallClockValue {
  date: string;
  time: string;
  fold: 'first' | 'second' | null;
  abbr: string;
}

export type PictureView =
  | {
      kind: 'upload';
      uploadId: string;
      src: string | null;
      alt: string | null;
      decorative: boolean;
    }
  | { kind: 'url'; url: string; src: string | null; alt: string | null; decorative: boolean };

export interface CampaignView {
  serverNow: string;
  id: string;
  placement: CampaignPlacement;
  placementWords: string;
  status: CampaignStatus;
  /** The header's words: a live campaign's also give its end (design 2.2). */
  statusWords: string;
  /** The chip and its words as one phrase, "Live, ends in 30 days, Sun, Jan 3, 2027, 5:30 pm". */
  statusSpoken: string;
  showing: ShowingLine | null;
  partHidden: CampaignRow['partHidden'];
  content: {
    title: string;
    subtitle: string | null;
    couponId: string | null;
    dishIds: string[];
    picture: PictureView | null;
    button: {
      label: string;
      href: string;
      link: SiteLink | null;
      problemWords: string | null;
    } | null;
  };
  schedule: {
    start: WallClockValue | null;
    end: WallClockValue | null;
    startsAt: string | null;
    endsAt: string | null;
    effectiveEndsAt: string | null;
    summaryWords: string;
    startLocked: boolean;
    startLockedWords: string | null;
  };
  priority: number;
  version: number;
  scheduleVersion: number;
  publishedAt: string | null;
  firstLiveAt: string | null;
  versionLineWords: string;
  lastChangeWords: string;
  timeZone: string;
  openingHours: OpeningHours;
  save: 'draft-or-publish' | 'save' | 'save-live' | null;
  actions: CampaignActions;
  readOnlyWords: string | null;
  undo: CampaignUndo | null;
}

export interface CampaignNotes {
  serverNow: string;
  scheduleProblem: {
    code: PromotionProblemCode;
    words: string;
    choices?: { fold: 'first' | 'second'; words: string }[];
  } | null;
  summaryWords: string | null;
  order: {
    titleWords: string;
    leadWords: string;
    items: { id: string; title: string; isThis: boolean; metaWords: string }[];
    seen: string[];
  } | null;
  overlaps: string[];
  codeWarnings: string[];
  code: {
    optionWords: string;
    whatWords: string;
    whoWords: string;
    datesWords: string;
    /** Drawn as its chip (design 2.5). */
    status: CouponStatus;
    statusWords: string;
    problemWords: string | null;
  } | null;
  dishes: {
    id: string;
    /** F12.5: the dish's name, for a featured dish the menu's dish list no longer offers. */
    title: string | null;
    soldOutWords: string | null;
    sharedWords: string | null;
    goneWords: string | null;
    /** F12.5 §18.9: "Hidden from the menu. The banner leaves it out until it's put back." */
    hiddenWords: string | null;
  }[];
  hiddenNow: ShowingLine | null;
  slideWords: string | null;
  linkNoteWords: string | null;
  /**
   * F12.5 §18.9: the dish's address now when the button names an old one, for "Use
   * /menu/pad-kra-pao"; null otherwise.
   */
  linkCurrentHref: string | null;
  barNoteWords: string | null;
}

export interface HistoryEntry {
  id: string;
  at: string;
  dayWords: string;
  timeWords: string;
  kind: HistoryKind;
  sentence: string;
  details: string[];
  version: number | null;
  current: boolean;
}

export interface CampaignHistoryPage {
  entries: HistoryEntry[];
  nextCursor: string | null;
}

export interface CampaignVersionView {
  version: number;
  content: CampaignView['content'];
  compare: { field: ChangedField | 'placement'; label: string; then: string; now: string }[];
  restorable: { content: CampaignContentInput; leftOut: string[]; noteWords: string };
}

export interface SaveCampaignResult {
  campaign: CampaignView;
  noticeWords: string;
  replayed: boolean;
}

export interface CampaignActionResult {
  campaign: CampaignRow | null;
  noticeWords: string;
  noticeLink: { href: string; words: string } | null;
  /**
   * The Undo's deadline, and the database's clock when it answered, read in the same statement:
   * the time left is `until − at`, counted on the screen from when the action was sent, so the
   * screen never mixes the database's clock with this server's `serverNow` (design 3.1).
   */
  undo: { eventId: string; until: string; at: string } | null;
  replayed: boolean;
}

export interface DuplicateCampaignResult {
  campaignId: string;
  notes: string[];
  replayed: boolean;
}

/** What a refusal carries besides its words (`AppError.details`). */
export interface CampaignRefusalDetails {
  words?: string;
  closeOnly?: boolean;
  problems?: PromotionProblem[];
  latest?: CampaignVersionView['content'] & { version: number };
  notes?: CampaignNotes;
  why?: string;
}
