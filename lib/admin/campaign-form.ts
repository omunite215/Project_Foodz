import type {
  CampaignNotesInput,
  CampaignPlacement,
  CampaignView,
  SaveCampaignInput,
  SaveMode,
} from '@/server/modules/campaigns/schema';
import { CAMPAIGN_LIMITS, saveCampaignInput } from '@/server/modules/campaigns/schema';
import { codePoints } from '@/server/modules/promotions/text-input';
import { twiceWords } from '@/server/modules/campaigns/text';
import { clockZoneWords, dayWords, sameStoreDay } from '@/server/modules/promotions/words';
import { parseSiteLink, SITE_LINK_WORDS } from '@/lib/site-links';
import { resolveStoreTime } from '@/lib/store-time';

/*
 * The campaign builder's form (F12 design 2): what the form holds, the save it sends, the notes
 * request it asks for while she types, and every problem it can name before the server does. The
 * server checks again on every save; its problems land on the same fields.
 */

export type LinkKind = 'tab' | 'dish' | 'page' | 'path';

export interface BuilderValues {
  placement: CampaignPlacement | null;
  title: string;
  subtitle: string;
  /** '' = no code. */
  couponId: string;
  dishIds: string[];
  picture:
    | null
    | { kind: 'upload'; uploadId: string; src: string | null }
    | { kind: 'url'; url: string };
  /** Shown while she types an address before it counts as a picture. */
  pictureAddress: string;
  pictureAlt: string;
  /** null: not chosen yet (required once a picture is set). */
  pictureDecorative: boolean | null;
  buttonOn: boolean;
  buttonLabel: string;
  linkKind: LinkKind;
  linkTab: string;
  linkDish: string;
  linkPage: string;
  linkPath: string;
  startKind: 'now' | 'at' | 'keep';
  startDate: string;
  startTime: string;
  startFold: '' | 'first' | 'second';
  endDate: string;
  endTime: string;
  endFold: '' | 'first' | 'second';
  /** The order list's ids, top first, once she moved this campaign (null: as saved). */
  order: string[] | null;
}

/** Which fields each placement uses (A107.1). */
export const PLACEMENT_FIELDS: Record<
  CampaignPlacement,
  { code: boolean; dishes: boolean; maxDishes: number; picture: boolean; button: boolean }
> = {
  ANNOUNCEMENT_BAR: { code: true, dishes: false, maxDishes: 0, picture: false, button: false },
  HOME_CAROUSEL: { code: true, dishes: true, maxDishes: 4, picture: true, button: true },
  MENU_TOP: { code: false, dishes: true, maxDishes: 6, picture: false, button: false },
};

export const subtitleCap = (placement: CampaignPlacement | null) =>
  placement === 'ANNOUNCEMENT_BAR' ? CAMPAIGN_LIMITS.barSubtitle : CAMPAIGN_LIMITS.subtitle;

const TAB_HREFS: Record<string, string> = {
  KOREAN: '/menu?cuisine=korean',
  THAI: '/menu?cuisine=thai',
  VIETNAMESE: '/menu?cuisine=vietnamese',
};

/** The site pages a button can go to (design 2.8). */
export const SITE_PAGES = [
  { path: '/menu', label: 'Menu' },
  { path: '/blog', label: 'Blog' },
  { path: '/contact', label: 'Contact' },
  { path: '/about', label: 'About' },
  { path: '/faq', label: 'FAQ' },
] as const;

/** The button's link as the form's choice, for a stored link. */
function linkChoice(href: string, dishes: readonly { id: string; slug: string }[]) {
  const parsed = parseSiteLink(href);
  const blank = { linkTab: 'KOREAN', linkDish: '', linkPage: '/menu', linkPath: '' };
  if (!parsed.ok) return { ...blank, linkKind: 'path' as const, linkPath: href };
  if (parsed.link.kind === 'menuTab') {
    return { ...blank, linkKind: 'tab' as const, linkTab: parsed.link.cuisine };
  }
  if (parsed.link.kind === 'dish') {
    const slug = parsed.link.slug;
    const dish = dishes.find((item) => item.slug === slug);
    return dish
      ? { ...blank, linkKind: 'dish' as const, linkDish: dish.id }
      : { ...blank, linkKind: 'path' as const, linkPath: href };
  }
  const page = SITE_PAGES.find((item) => item.path === href);
  return page
    ? { ...blank, linkKind: 'page' as const, linkPage: page.path }
    : { ...blank, linkKind: 'path' as const, linkPath: href };
}

export const EMPTY_VALUES: BuilderValues = {
  placement: null,
  title: '',
  subtitle: '',
  couponId: '',
  dishIds: [],
  picture: null,
  pictureAddress: '',
  pictureAlt: '',
  pictureDecorative: null,
  buttonOn: false,
  buttonLabel: 'Order now',
  linkKind: 'tab',
  linkTab: 'KOREAN',
  linkDish: '',
  linkPage: '/menu',
  linkPath: '',
  startKind: 'at',
  startDate: '',
  startTime: '',
  startFold: '',
  endDate: '',
  endTime: '',
  endFold: '',
  order: null,
};

/** The form's values for a saved campaign. */
export function valuesFrom(
  view: CampaignView,
  dishes: readonly { id: string; slug: string }[],
): BuilderValues {
  const { content, schedule } = view;
  const picture = content.picture;
  const button = content.button;
  return {
    ...EMPTY_VALUES,
    placement: view.placement,
    title: content.title,
    subtitle: content.subtitle ?? '',
    couponId: content.couponId ?? '',
    dishIds: content.dishIds,
    picture: picture
      ? picture.kind === 'upload'
        ? { kind: 'upload', uploadId: picture.uploadId, src: picture.src }
        : { kind: 'url', url: picture.url }
      : null,
    pictureAddress: picture?.kind === 'url' ? picture.url : '',
    pictureAlt: picture?.alt ?? '',
    pictureDecorative: picture ? picture.decorative : null,
    buttonOn: button !== null,
    buttonLabel: button?.label ?? 'Order now',
    ...(button ? linkChoice(button.href, dishes) : {}),
    startKind: schedule.startLocked ? 'keep' : 'at',
    startDate: schedule.start?.date ?? '',
    startTime: schedule.start?.time ?? '',
    startFold: schedule.start?.fold ?? '',
    endDate: schedule.end?.date ?? '',
    endTime: schedule.end?.time ?? '',
    endFold: schedule.end?.fold ?? '',
  };
}

/** The button's address from the form's choice ('' when none is chosen). */
export function buttonHref(
  values: BuilderValues,
  dishes: readonly { id: string; slug: string }[],
): string {
  switch (values.linkKind) {
    case 'tab':
      return TAB_HREFS[values.linkTab] ?? '';
    case 'dish': {
      const dish = dishes.find((item) => item.id === values.linkDish);
      return dish ? `/menu/${dish.slug}` : '';
    }
    case 'page':
      return values.linkPage;
    default:
      return values.linkPath.trim();
  }
}

/**
 * What a placement change drops (A104.7): the fields the new placement doesn't use, with the
 * sentence the form shows ("The picture and button were removed: the announcement bar has
 * neither.").
 */
export function changePlacement(
  values: BuilderValues,
  next: CampaignPlacement,
): { values: BuilderValues; note: string | null } {
  const fields = PLACEMENT_FIELDS[next];
  const dropped: string[] = [];
  const out: BuilderValues = { ...values, placement: next };
  if (!fields.picture && values.picture) {
    dropped.push('picture');
    out.picture = null;
    out.pictureAddress = '';
    out.pictureAlt = '';
    out.pictureDecorative = null;
  }
  if (!fields.button && values.buttonOn) {
    dropped.push('button');
    out.buttonOn = false;
  }
  if (!fields.dishes && values.dishIds.length > 0) {
    dropped.push('dishes');
    out.dishIds = [];
  } else if (fields.dishes && values.dishIds.length > fields.maxDishes) {
    out.dishIds = values.dishIds.slice(0, fields.maxDishes);
  }
  if (!fields.code && values.couponId) {
    dropped.push('code');
    out.couponId = '';
  }
  out.order = null;
  if (dropped.length === 0 || values.placement === null) return { values: out, note: null };
  const name = PLACEMENT_NAMES[next];
  if (dropped.length === 1 && dropped[0] === 'code') {
    return { values: out, note: `The code was removed: ${name} shows no code.` };
  }
  const list = dropped.filter((item) => item !== 'code');
  const things =
    list.length === 1
      ? `The ${list[0]} was`
      : `The ${list.slice(0, -1).join(', ')} and ${list.at(-1)} were`;
  const lacks =
    list.length === 1
      ? `has no ${list[0]}`
      : list.length === 2
        ? 'has neither'
        : 'has none of them';
  return { values: out, note: `${things} removed: ${name} ${lacks}.` };
}

const PLACEMENT_NAMES: Record<CampaignPlacement, string> = {
  ANNOUNCEMENT_BAR: 'the announcement bar',
  HOME_CAROUSEL: 'the Home carousel',
  MENU_TOP: 'the top of the menu',
};

/** The primary button's mode and words (design 2.12). */
export function primaryOf(
  save: CampaignView['save'] | 'new',
  values: BuilderValues,
): { mode: SaveMode; label: string; pending: string } {
  if (save === 'save-live')
    return { mode: 'save', label: 'Save changes (live)', pending: 'Saving…' };
  if (values.startKind === 'now') {
    return { mode: 'live-now', label: 'Save and go live now', pending: 'Going live…' };
  }
  if (save === 'save') return { mode: 'save', label: 'Save changes', pending: 'Saving…' };
  return { mode: 'schedule', label: 'Save and schedule', pending: 'Scheduling…' };
}

export interface FormProblems {
  /** Field key → words; keys are the form's sections ("title", "start", "button"…). */
  fields: Record<string, string>;
  /** In the form's order, for the summary at the top. */
  list: { field: string; label: string; words: string }[];
}

export const FIELD_LABELS: Record<string, string> = {
  placement: 'Where it shows',
  title: 'Title',
  subtitle: 'Subtitle',
  code: 'Code',
  dishes: 'Dishes',
  picture: 'Picture',
  pictureAlt: 'Picture description',
  buttonLabel: 'Button words',
  button: 'Where it goes',
  start: 'Start',
  end: 'End',
  order: 'Order',
};

const ORDER = Object.keys(FIELD_LABELS);

/** The server's field names (problems and zod paths) as the form's keys. */
export function formFieldOf(path: string): string {
  if (path.startsWith('schedule.start') || path === 'schedule') return 'start';
  if (path.startsWith('schedule.end')) return 'end';
  if (path === 'content.title') return 'title';
  if (path === 'content.subtitle') return 'subtitle';
  if (path === 'content.dishIds' || path === 'dishes') return 'dishes';
  if (path === 'content.couponId' || path === 'code') return 'code';
  if (path === 'content.button.label') return 'buttonLabel';
  if (path.startsWith('content.button') || path === 'button') return 'button';
  if (path === 'content.picture.alt') return 'pictureAlt';
  if (path.startsWith('content.picture') || path === 'picture') return 'picture';
  if (path === 'order') return 'order';
  return path === 'placement' ? 'placement' : path;
}

export function problemsOf(fields: Record<string, string>): FormProblems {
  const list = Object.entries(fields)
    .map(([field, words]) => ({ field, label: FIELD_LABELS[field] ?? field, words }))
    .toSorted((a, b) => ORDER.indexOf(a.field) - ORDER.indexOf(b.field));
  return { fields, list };
}

export interface SaveContext {
  campaignId: string | null;
  version: number | null;
  idempotencyKey: string;
  save: CampaignView['save'] | 'new';
  dishes: readonly { id: string; slug: string }[];
  /** The order list's neighbours and the ids she saw (from the builder's notes). */
  seen: string[] | null;
  restoredFrom?: number;
}

/** The save for `mode`, or the problems that stop it (named before the server is asked). */
export function buildSave(
  values: BuilderValues,
  mode: SaveMode,
  context: SaveContext,
): { ok: true; input: SaveCampaignInput } | { ok: false; problems: FormProblems } {
  const fields: Record<string, string> = {};
  if (!values.placement) {
    return { ok: false, problems: problemsOf({ placement: 'Choose where it shows.' }) };
  }
  const placement = values.placement;
  const use = PLACEMENT_FIELDS[placement];

  // The picture: set means described or marked decorative.
  let picture: SaveCampaignInput['content']['picture'] = null;
  if (use.picture && values.picture) {
    if (values.pictureDecorative === null) {
      fields.pictureAlt = 'Describe the picture, or mark it as decorative.';
    } else if (!values.pictureDecorative && values.pictureAlt.trim() === '') {
      fields.pictureAlt = 'Describe the picture, or mark it as decorative.';
    }
    const alt = values.pictureDecorative ? null : values.pictureAlt;
    picture =
      values.picture.kind === 'upload'
        ? {
            kind: 'upload',
            uploadId: values.picture.uploadId,
            alt,
            decorative: values.pictureDecorative === true,
          }
        : {
            kind: 'url',
            url: values.picture.url,
            alt,
            decorative: values.pictureDecorative === true,
          };
  }

  let button: SaveCampaignInput['content']['button'] = null;
  if (use.button && values.buttonOn) {
    const href = buttonHref(values, context.dishes);
    if (!href) fields.button = 'Choose where the button goes.';
    else {
      const parsed = parseSiteLink(href);
      if (!parsed.ok) fields.button = SITE_LINK_WORDS[parsed.problem](href);
    }
    button = { label: values.buttonLabel, href };
  }

  const hasStart = values.startDate !== '' || values.startTime !== '';
  const hasEnd = values.endDate !== '' || values.endTime !== '';
  let schedule: SaveCampaignInput['schedule'] = null;
  const fold = (value: BuilderValues['startFold']) => (value ? { fold: value } : {});
  const startOf = (): NonNullable<SaveCampaignInput['schedule']>['start'] | null => {
    if (values.startKind === 'keep') return { kind: 'keep' };
    if (values.startKind === 'now') return { kind: 'now' };
    if (!values.startDate) {
      fields.start = 'Enter a start date.';
      return null;
    }
    if (!values.startTime) {
      fields.start = 'Enter a start time.';
      return null;
    }
    return {
      kind: 'at',
      date: values.startDate,
      time: values.startTime,
      ...fold(values.startFold),
    };
  };
  const needsSchedule = mode !== 'draft' || hasStart || hasEnd;
  if (needsSchedule && !(mode === 'draft' && values.startKind === 'now' && !hasEnd)) {
    const start = mode === 'draft' && values.startKind === 'now' ? null : startOf();
    if (!values.endDate) fields.end = 'Enter an end date.';
    else if (!values.endTime) fields.end = 'Enter an end time.';
    if (start && !fields.end) {
      schedule = {
        start,
        end: { date: values.endDate, time: values.endTime, ...fold(values.endFold) },
      };
    }
  }

  const order = values.order
    ? orderInputOf(values.order, context.campaignId ?? NEW_ID, context.seen ?? values.order)
    : null;

  const input: SaveCampaignInput = {
    ...(context.campaignId ? { campaignId: context.campaignId } : {}),
    ...(context.campaignId && context.version ? { expectedVersion: context.version } : {}),
    idempotencyKey: context.idempotencyKey,
    placement,
    content: {
      title: values.title,
      subtitle: values.subtitle.trim() === '' ? null : values.subtitle,
      couponId: use.code && values.couponId ? values.couponId : null,
      dishIds: use.dishes ? values.dishIds : [],
      picture,
      button,
    },
    schedule,
    mode,
    order,
    ...(context.restoredFrom ? { restoredFrom: context.restoredFrom } : {}),
  };

  const parsed = saveCampaignInput.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = formFieldOf(issue.path.join('.'));
      // A schedule held back by its end isn't also missing its start.
      if (field === 'start' && fields.end && values.startDate && values.startTime) continue;
      fields[field] ??= issue.message;
    }
  }
  if (Object.keys(fields).length > 0) return { ok: false, problems: problemsOf(fields) };
  return { ok: true, input };
}

/** A new campaign's place in the order list before it has an id. */
export const NEW_ID = 'this';

const realId = (value: string | undefined) => (value && value !== NEW_ID ? value : null);

function orderInputOf(order: string[], selfId: string, seen: string[]) {
  const at = order.indexOf(selfId);
  return {
    aboveId: realId(at > 0 ? order[at - 1] : undefined),
    belowId: realId(at >= 0 ? order[at + 1] : undefined),
    seen: seen.filter((id) => id !== NEW_ID && id !== selfId).slice(0, 50),
  };
}

/** The unsaved form as the notes request (§6.5): loose, never refused for content. */
export function notesInputOf(
  values: BuilderValues,
  campaignId: string | null,
  dishes: readonly { id: string; slug: string }[],
): CampaignNotesInput | null {
  if (!values.placement) return null;
  const use = PLACEMENT_FIELDS[values.placement];
  const hasEnd = values.endDate !== '' && values.endTime !== '';
  return {
    ...(campaignId ? { campaignId } : {}),
    placement: values.placement,
    content: {
      title: values.title.slice(0, 400),
      subtitle: values.subtitle ? values.subtitle.slice(0, 1000) : null,
      couponId: use.code && values.couponId ? values.couponId : null,
      dishIds: use.dishes ? values.dishIds.slice(0, 20) : [],
      button:
        use.button && values.buttonOn
          ? {
              label: values.buttonLabel.slice(0, 200),
              href: buttonHref(values, dishes).slice(0, 400),
            }
          : null,
    },
    schedule:
      values.startDate || values.endDate || values.startKind !== 'at'
        ? {
            start: {
              kind: values.startKind,
              ...(values.startKind === 'at' && values.startDate ? { date: values.startDate } : {}),
              ...(values.startKind === 'at' && values.startTime ? { time: values.startTime } : {}),
              ...(values.startFold ? { fold: values.startFold } : {}),
            },
            ...(hasEnd
              ? {
                  end: {
                    date: values.endDate,
                    time: values.endTime,
                    ...(values.endFold ? { fold: values.endFold } : {}),
                  },
                }
              : {}),
          }
        : null,
  };
}

/** "18/60": the counter beside a field, and whether it is over. */
export function counterOf(text: string, cap: number) {
  const count = codePoints(text);
  return { words: `${count}/${cap}`, over: count > cap };
}

/** Whether two form states differ (what "Unsaved changes" and the leave guard read). */
export const sameValues = (a: BuilderValues, b: BuilderValues) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * `values` with the start fields of `from`. When a job starts the campaign while the builder is
 * open (design 2.13), the start turns read-only on both sides, what was saved and what she has,
 * so the start alone never reads as an unsaved change while everything else she typed still does.
 */
export function withStartOf(values: BuilderValues, from: BuilderValues): BuilderValues {
  return {
    ...values,
    startKind: from.startKind,
    startDate: from.startDate,
    startTime: from.startTime,
    startFold: from.startFold,
  };
}

/**
 * Design 2.13's banner when a job starts the campaign while the builder is open: "Thai Friday
 * flash went live at 6:00 pm. Saving now changes the site at once." Store time, judged by the
 * server's clock (`now`): the time alone today, with its day otherwise (design 0).
 */
export function wentLiveWords(title: string, at: Date, zone: string, now: Date): string {
  const clock = clockZoneWords(at, zone);
  const when = sameStoreDay(at, now, zone)
    ? `at ${clock}`
    : `on ${dayWords(at, zone, now)} at ${clock}`;
  return `${title} went live ${when}. Saving now changes the site at once.`;
}

/**
 * The banner when someone else saves while the builder is open (A117.2, design 2.x): who, when
 * and what from the fresh read's "Taylor Brooks saved changes at 5:42 pm (Subtitle, Dishes).",
 * or "Someone saved changes to this campaign." while that read hasn't come.
 */
export function othersSavedWords(lastChangeWords: string | null): string {
  const who = lastChangeWords?.trim() || 'Someone saved changes to this campaign.';
  return `${who} Your save will ask you to review them.`;
}

/** "Thai Friday flash is now 1st of 2." */
export function movedWords(title: string, position: number, of: number) {
  const tens = position % 100;
  const suffix =
    tens >= 11 && tens <= 13
      ? 'th'
      : (({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[position % 10] ?? 'th');
  return `${title} is now ${position}${suffix} of ${of}.`;
}

/** A start or end whose wall clock happens twice, the night the clocks go back (design 2.9). */
export interface RepeatedTime {
  side: 'start' | 'end';
  /** "1:30 am happens twice on Sun, Nov 7, 2027, when clocks go back. Which one?" */
  legend: string;
  choices: { fold: 'first' | 'second'; words: string }[];
}

/**
 * The sides of the schedule that need "which one?": each while its time is a repeated one,
 * picked or not, so a pick stays shown and checked (staff acceptance M3).
 */
export function repeatedTimes(values: BuilderValues, zone: string): RepeatedTime[] {
  const sides = [
    values.startKind === 'at'
      ? { side: 'start' as const, date: values.startDate, time: values.startTime }
      : null,
    { side: 'end' as const, date: values.endDate, time: values.endTime },
  ];
  return sides.flatMap((entry) => {
    if (!entry?.date || !entry.time) return [];
    const resolved = resolveStoreTime(entry.date, entry.time, zone);
    if (resolved.ok || resolved.code !== 'TIME_AMBIGUOUS') return [];
    const words = twiceWords({
      field: entry.side === 'start' ? 'schedule.start' : 'schedule.end',
      code: 'TIME_AMBIGUOUS',
      date: entry.date,
      time: entry.time,
      choices: [
        { fold: 'first', at: resolved.first.at, abbr: resolved.first.abbr },
        { fold: 'second', at: resolved.second.at, abbr: resolved.second.abbr },
      ],
    });
    return [{ side: entry.side, legend: words.legend, choices: words.choices }];
  });
}
