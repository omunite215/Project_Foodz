import { plural } from '@/lib/format';
import { clockChangesBetween, hoursBetween } from '@/lib/store-time';
import {
  PICTURE_LINK_WORDS,
  SITE_LINK_WORDS,
  dishNotFoundWords,
  parseSiteLink,
} from '@/lib/site-links';
import {
  clockZoneWords,
  dateTimeWords,
  dayWords,
  durationWords,
  fullDateTimeWords,
  relativeWords,
  ordinal,
  sameStoreDay,
  toMinute,
  whenWords,
  windowWords,
} from '@/server/modules/promotions/words';
import type { ScheduleProblem } from './rules';
import type {
  CampaignPlacement,
  CampaignStatus,
  ChangedField,
  HiddenReason,
  HistoryKind,
  PromotionProblemCode,
  ShowingLine,
} from './schema';

/*
 * Every word the staff screens take from the server for campaigns (design 1–4, contract §6).
 * Staff are named, never "he" or "she"; times are the store's; the zone abbreviation shows only on
 * a day the clocks change.
 */

// ------------------------------------------------------------------ placements and statuses

export const PLACEMENT_WORDS: Record<
  CampaignPlacement,
  {
    name: string;
    short: string;
    limit: string;
    orderTitle: string;
    orderLead: string;
    where: string;
  }
> = {
  ANNOUNCEMENT_BAR: {
    name: 'Announcement bar',
    short: 'Bar',
    limit: 'One at a time',
    orderTitle: 'Order in the announcement bar',
    orderLead: 'These campaigns overlap with this one. The first shows in the bar.',
    where: 'in the bar',
  },
  HOME_CAROUSEL: {
    name: 'Home carousel',
    short: 'Home',
    limit: 'Up to 5 slides',
    orderTitle: 'Order on Home',
    orderLead: 'Home shows the first 5, in this order.',
    where: 'on Home',
  },
  MENU_TOP: {
    name: 'Top of the menu',
    short: 'Top of the menu',
    limit: 'One at a time',
    orderTitle: 'Order at the top of the menu',
    orderLead: 'The first shows above the menu tabs.',
    where: 'at the top of the menu',
  },
};

export const STATUS_NAMES: Record<CampaignStatus, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  live: 'Live',
  paused: 'Paused',
  ended: 'Ended',
};

export const FIELD_LABELS: Record<ChangedField | 'placement', string> = {
  title: 'Title',
  subtitle: 'Subtitle',
  code: 'Code',
  dishes: 'Dishes',
  picture: 'Picture',
  button: 'Button',
  schedule: 'Schedule',
  order: 'Order',
  placement: 'Placement',
};

export const fieldsWords = (fields: readonly ChangedField[]) =>
  fields.map((field) => FIELD_LABELS[field]).join(', ');

export interface StatusFactsForWords {
  status: CampaignStatus;
  startsAt: Date | null;
  endsAt: Date | null;
  effectiveEndsAt: Date | null;
  pausedBy: string | null;
  pausedAt: Date | null;
  endedEarly: { by: string; at: Date } | null;
}

/**
 * The builder header's status words (design 2.2): a live campaign also gives its end, "ends in 30
 * days · Sun, Jan 3, 2027, 5:30 pm"; every other status keeps the list's words.
 */
export function headerStatusWords(
  facts: {
    status: StatusFactsForWords['status'];
    words: string;
    spoken: string;
    endsAt: Date | null;
  },
  now: Date,
  zone: string,
): { words: string; spoken: string } {
  if (facts.status !== 'live' || !facts.endsAt) return { words: facts.words, spoken: facts.spoken };
  const at = dateTimeWords(facts.endsAt, zone, now);
  return { words: `${facts.words} · ${at}`, spoken: `${facts.spoken}, ${at}` };
}

/** The words beside the status chip, and the chip and words spoken as one phrase (design 1.4). */
export function statusWords(
  facts: StatusFactsForWords,
  now: Date,
  zone: string,
): { words: string; spoken: string } {
  const name = STATUS_NAMES[facts.status];
  switch (facts.status) {
    case 'live': {
      const end = facts.effectiveEndsAt ?? facts.endsAt;
      if (!end) return { words: 'Live', spoken: name };
      const left = relativeWords(end.getTime() - now.getTime());
      return { words: `ends ${left.words}`, spoken: `${name}, ends ${left.spoken}` };
    }
    case 'scheduled': {
      if (!facts.startsAt) return { words: 'Scheduled', spoken: name };
      const left = relativeWords(facts.startsAt.getTime() - now.getTime());
      const at = dateTimeWords(facts.startsAt, zone, now);
      return {
        words: `starts ${left.words} · ${at}`,
        spoken: `${name}, starts ${left.spoken}, ${at}`,
      };
    }
    case 'paused': {
      const by = facts.pausedBy ?? 'staff';
      const at = facts.pausedAt ? clockZoneWords(facts.pausedAt, zone) : null;
      const words = at ? `by ${by} · ${at}` : `by ${by}`;
      return { words, spoken: at ? `Paused by ${by} at ${at}` : `Paused by ${by}` };
    }
    case 'draft': {
      const words =
        facts.startsAt && facts.endsAt
          ? `${dayWords(facts.startsAt, zone, now)} to ${dayWords(facts.endsAt, zone, now)}`
          : 'No schedule';
      return { words, spoken: `${name}, ${words}` };
    }
    default: {
      if (facts.endedEarly) {
        const words = `early · by ${facts.endedEarly.by} · ${clockZoneWords(facts.endedEarly.at, zone)}`;
        return {
          words,
          spoken: `Ended early by ${facts.endedEarly.by} at ${clockZoneWords(facts.endedEarly.at, zone)}`,
        };
      }
      const words = facts.endsAt ? dateTimeWords(facts.endsAt, zone, now) : 'Ended';
      return { words, spoken: `${name}, ${words}` };
    }
  }
}

// ------------------------------------------------------------------ the showing line (A103.4, A108.3)

export interface CodeFactsForWords {
  code: string;
  startsAt: Date;
  endsAt: Date | null;
  usageLimit: number | null;
  usedCount: number;
}

/** "FIRST100 has run out (100 of 100 used)." and the rest of design 1.4's hidden reasons. */
export function hiddenWords(
  reason: HiddenReason,
  code: CodeFactsForWords | null,
  now: Date,
  zone: string,
): string {
  const name = code?.code ?? 'Its code';
  switch (reason) {
    case 'code-off':
      return `${name} is switched off.`;
    case 'code-not-started':
      return code
        ? `${name} hasn't started yet (starts ${dateTimeWords(code.startsAt, zone, now)}).`
        : `${name} hasn't started yet.`;
    case 'code-ended':
      return code?.endsAt
        ? `${name} ended ${dateTimeWords(code.endsAt, zone, now)}.`
        : `${name} has ended.`;
    case 'code-used-up':
      return `${name} has run out (${code?.usedCount ?? 0} of ${code?.usageLimit ?? 0} used).`;
    default:
      return 'None of its dishes can be ordered right now.';
  }
}

export const SHOWN_LINE: ShowingLine = {
  kind: 'shown',
  reason: null,
  words: 'On the site',
  spoken: 'On the site',
};

export function hiddenLine(
  reason: HiddenReason,
  code: CodeFactsForWords | null,
  now: Date,
  zone: string,
): ShowingLine {
  const words = hiddenWords(reason, code, now, zone);
  return { kind: 'hidden', reason, words, spoken: `Hidden: ${words}` };
}

export function outrankedLine(
  reason: 'first-wins' | 'home-full',
  byTitle: string | null,
  untilAt: Date,
  now: Date,
  zone: string,
): ShowingLine {
  const words =
    reason === 'home-full'
      ? 'Home already has 5 slides that come first.'
      : `${byTitle ?? 'Another campaign'} comes first until ${whenOrClock(untilAt, now, zone)}.`;
  return { kind: 'outranked', reason, words, spoken: `Not showing: ${words}` };
}

const whenOrClock = (at: Date, now: Date, zone: string) =>
  sameStoreDay(at, now, zone) ? clockZoneWords(at, zone) : dateTimeWords(at, zone, now);
/** "at 5:12 pm" today; "on Mon, Dec 7, 2:54 am" another day (staff acceptance N6). */
const atWhen = (at: Date, now: Date, zone: string) =>
  `${sameStoreDay(at, now, zone) ? 'at' : 'on'} ${whenOrClock(at, now, zone)}`;

export const PART_HIDDEN_WORDS = {
  button: "Button hidden: its link isn't a page on this site. Edit the campaign to fix it.",
  picture: "Picture hidden: its address isn't https.",
  pictureUpload: "Picture hidden: its upload isn't ready. Upload it again.",
} as const;

// ------------------------------------------------------------------ on the site now (§6.2)

export function shownMetaWords(
  facts: {
    code: string | null;
    effectiveEndsAt: Date;
    dishes: { title: string; available: boolean }[];
  },
  placement: CampaignPlacement,
  now: Date,
  zone: string,
): string {
  if (placement === 'MENU_TOP') {
    const available = facts.dishes.filter((dish) => dish.available);
    const soldOut = facts.dishes.filter((dish) => !dish.available);
    const base = plural(available.length, 'dish', 'dishes');
    if (soldOut.length === 0) return base;
    const names = soldOut.map((dish) => dish.title).join(', ');
    return `${base} (${names} ${soldOut.length === 1 ? 'is' : 'are'} sold out today and not shown)`;
  }
  const until = `until ${whenOrClock(facts.effectiveEndsAt, now, zone)}`;
  return facts.code ? `${facts.code} · ${until}` : until;
}

export const comesSecondWords = (title: string, untilAt: Date, now: Date, zone: string) =>
  `${title} comes second until ${whenOrClock(untilAt, now, zone)}.`;

/** The timeline list's line: "comes second until 9:00 pm". */
export const comesSecondShortWords = (untilAt: Date, now: Date, zone: string) =>
  `comes second until ${whenOrClock(untilAt, now, zone)}`;

export const hiddenCardWords = (title: string, sentence: string) =>
  `${title} · Hidden: ${sentence}`;

export function nextWords(
  title: string,
  startsAt: Date,
  endsAt: Date,
  position: number,
  placement: CampaignPlacement,
  now: Date,
  zone: string,
): string {
  const start = whenWords(startsAt, zone, now);
  const end = sameStoreDay(startsAt, endsAt, zone)
    ? clockZoneWords(endsAt, zone)
    : dateTimeWords(endsAt, zone, now);
  return `Next: ${title} · ${start} to ${end}, ${positionWords(position, placement)}`;
}

export function positionWords(position: number, placement: CampaignPlacement): string {
  const where = PLACEMENT_WORDS[placement].where;
  return position === 1 ? `first ${where}` : `${ordinal(position)} ${where}`;
}

export const atWords = (now: Date, zone: string) =>
  `What a visitor gets at ${clockZoneWords(now, zone)}.`;
export const NOTHING_WORDS = 'Nothing shows here now.';
export const slideCountWords = (count: number) => plural(count, 'slide');

// ------------------------------------------------------------------ the list (§6.1)

const TAB_CAPTIONS: Record<string, string> = {
  live: 'Live campaigns',
  scheduled: 'Scheduled campaigns',
  paused: 'Paused campaigns',
  drafts: 'Drafts',
  ended: 'Ended campaigns',
};
const SORT_CAPTIONS: Record<string, string> = {
  'start-asc': 'starting soonest first',
  'start-desc': 'starting latest first',
  'end-asc': 'ending soonest first',
  'end-desc': 'ending latest first',
  'edited-desc': 'last edited first',
  'edited-asc': 'edited longest ago first',
};

export const countWords = (total: number) =>
  total === 0 ? 'No campaigns' : plural(total, 'campaign');

export function captionWords(tab: string, sort: string, dir: string, total: number): string {
  const tabWords = TAB_CAPTIONS[tab] ?? 'Campaigns';
  const sortWords = SORT_CAPTIONS[`${sort}-${dir}`] ?? '';
  return `${tabWords}${sortWords ? `, ${sortWords}` : ''}, ${countWords(total)}`;
}

/** "Taylor Brooks" / "the seed"; the demo admin's own name stays. */
export const editorWords = (name: string | null) => name ?? 'the seed';

// ------------------------------------------------------------------ the schedule (design 2.9)

export const SCHEDULE_WORDS: Record<string, string> = {
  'missing-start': 'Enter a start date.',
  'missing-end': 'Enter an end date.',
  'start-past': 'That time has passed. Choose a later start, or Now.',
  'end-too-soon': 'Choose an end at least 15 minutes after the start.',
  'end-too-far': 'Choose an end within a year of the start.',
  'end-past': 'Choose an end later than now. To take it down now, use End now.',
  mode: 'Choose when it starts: a date and time, or Now.',
};

const clockOfWall = (time: string) => {
  const [h = 0, m = 0] = time.split(':').map(Number);
  const suffix = h < 12 ? 'am' : 'pm';
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${suffix}`;
};

const wallDayWords = (date: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${date}T12:00:00Z`));

export function scheduleProblemWords(problem: ScheduleProblem): string {
  if (problem.code === 'SCHEDULE_INVALID')
    return SCHEDULE_WORDS[problem.why] ?? SCHEDULE_WORDS.mode ?? '';
  if (problem.code === 'TIME_DOES_NOT_EXIST') {
    return `${clockOfWall(problem.time)} doesn't exist on ${wallDayWords(problem.date)}: clocks go forward from ${clockOfWall(problem.gapFrom)} to ${clockOfWall(problem.gapTo)}. Choose ${clockOfWall(problem.firstValid)} or later.`;
  }
  return `Choose which ${clockOfWall(problem.time)}.`;
}

/** "1:30 am happens twice on Sun, Nov 7, 2027, when clocks go back. Which one?" and the two rows. */
export function twiceWords(problem: Extract<ScheduleProblem, { code: 'TIME_AMBIGUOUS' }>) {
  const clock = clockOfWall(problem.time);
  return {
    legend: `${clock} happens twice on ${wallDayWords(problem.date)}, when clocks go back. Which one?`,
    choices: problem.choices.map((choice) => ({
      fold: choice.fold,
      words: `The ${choice.fold} ${clock} (${choice.abbr})`,
    })),
  };
}

/** "Fri, Dec 4, 2026, 6:00 pm → 9:00 pm · runs 3 hours" (design 2.9). */
export function summaryWords(startsAt: Date | null, endsAt: Date | null, zone: string): string {
  if (!startsAt || !endsAt) return "No schedule yet. A draft doesn't need one.";
  const end = sameStoreDay(startsAt, endsAt, zone)
    ? clockZoneWords(endsAt, zone)
    : fullDateTimeWords(endsAt, zone).replace(/, \d{4},/, ',');
  const runs = `runs ${durationWords(hoursBetween(toMinute(startsAt), toMinute(endsAt)))}`;
  const changes = clockChangesBetween(startsAt, endsAt, zone);
  const change = changes[0];
  const note = change
    ? ` (clocks go ${change.direction === 'forward' ? 'forward' : 'back'} on ${wallDayWords(change.date).replace(/, \d{4}$/, '')})`
    : '';
  return `${fullDateTimeWords(startsAt, zone)} → ${end} · ${runs}${note}`;
}

export const clockChangeLineWords = (direction: 'forward' | 'back', date: string, hours: number) =>
  `Clocks go ${direction} on ${wallDayWords(date).replace(/, \d{4}$/, '')} (runs ${durationWords(hours)})`;

export function startLockedWords(startedAt: Date, now: Date, zone: string): string {
  return sameStoreDay(startedAt, now, zone)
    ? `It started at ${clockZoneWords(startedAt, zone)}.`
    : `It started on ${dayWords(startedAt, zone, now)} at ${clockZoneWords(startedAt, zone)}, so the start can't change.`;
}

// ------------------------------------------------------------------ save problems (design 3.6)

export function problemWords(
  code: PromotionProblemCode,
  field: string,
  facts: { placement: CampaignPlacement; href?: string | null },
): string {
  const placement = PLACEMENT_WORDS[facts.placement].name.toLowerCase();
  switch (code) {
    case 'CAMPAIGN_LINK_NOT_SITE_PATH': {
      const href = facts.href ?? '';
      if (href.startsWith('/menu?')) return SITE_LINK_WORDS['unknown-cuisine'](href);
      const parsed = parseSiteLink(href);
      return !parsed.ok && parsed.problem === 'not-storefront'
        ? SITE_LINK_WORDS['not-storefront'](href)
        : SITE_LINK_WORDS['not-site-path'](href);
    }
    case 'DISH_SLUG_INVALID':
      return SITE_LINK_WORDS['dish-slug-invalid'](facts.href ?? '');
    case 'DISH_NOT_FOUND':
      return field === 'button' && facts.href
        ? dishNotFoundWords(facts.href)
        : 'No longer on the menu. Remove it to save.';
    case 'IMAGE_LINK_INVALID':
      return PICTURE_LINK_WORDS;
    case 'PLACEMENT_FIELD_NOT_ALLOWED': {
      if (field === 'placement') {
        return "The placement can't change after it's been published. Duplicate it to use another placement.";
      }
      if (field === 'subtitle') return 'Keep the subtitle to 100 characters.';
      if (field === 'dishes' && facts.placement === 'MENU_TOP') return 'Choose 1 to 6 dishes.';
      if (field === 'dishes' && facts.placement === 'HOME_CAROUSEL')
        return 'Choose up to 4 dishes.';
      return `The ${placement} has no ${field}. Remove ${field === 'dishes' ? 'them' : 'it'} to save.`;
    }
    case 'COUPON_NOT_PUBLIC':
      return "That code can't be used on a campaign. Choose a public code.";
    case 'CODE_RESERVED':
      return 'CREDIT- is kept for store credit.';
    default:
      return SCHEDULE_WORDS.mode ?? '';
  }
}

export const FIX_WORDS = (count: number) => `Fix ${plural(count, 'thing')} to save`;

// ------------------------------------------------------------------ refusals (§20)

export const REFUSALS = {
  alreadyLive: (at: Date, now: Date, zone: string) =>
    `It went live ${atWhen(at, now, zone)} while you were editing. Its start can't change now. Save again to keep your other changes.`,
  endedOnSave: (by: string | null, at: Date, now: Date, zone: string, early: boolean) =>
    early
      ? `${by ?? 'Someone'} ended this campaign ${atWhen(at, now, zone)}. Your unsaved changes can't be saved. Duplicate it to run it again.`
      : `This campaign ended ${atWhen(at, now, zone)}. Your unsaved changes can't be saved. Duplicate it to run it again.`,
  endedWhilePaused: 'Its end passed while it was paused. Duplicate it to run it again.',
  undoAfterEnd: (endsAt: Date, now: Date, zone: string) =>
    `It can't go live again: its end passed ${atWhen(endsAt, now, zone)}.`,
  wasLive: 'Campaigns that have been on the site are kept for the record. End it instead.',
  notDraft: 'Only drafts can be deleted. Pause it to keep it off the site.',
  overlapChanged:
    'The campaigns that overlap this one changed while you were editing. Check the order, then save again.',
  undoWindowOver: 'The time to undo is over.',
  notYours: 'Only the person who did this can undo it.',
  stale: (by: string, at: Date, fields: readonly ChangedField[], now: Date, zone: string) =>
    `${by} changed this campaign ${atWhen(at, now, zone)}${fields.length ? ` (${fieldsWords(fields)})` : ''}. Review the change, then save again.`,
  noChanges: 'No changes to save.',
} as const;

/** "Foodz Admin paused it a moment ago." and the other race words for a refused quick action. */
export function raceWords(
  latest: { kind: string; actorName: string | null; actorKind: string } | null,
  status: CampaignStatus,
): string {
  const by = latest?.actorKind === 'system' ? 'Foodz' : (latest?.actorName ?? 'Someone');
  switch (latest?.kind) {
    case 'paused':
      return `${by} paused it a moment ago.`;
    case 'resumed':
      return `${by} resumed it a moment ago.`;
    case 'ended-early':
      return `${by} ended it a moment ago.`;
    case 'ended':
      return 'It ended on schedule a moment ago.';
    case 'started':
      return 'It went live on schedule a moment ago.';
    case 'undone':
      return `${by} undid the last step a moment ago.`;
    default:
      return status === 'ended'
        ? 'It has ended.'
        : `It's ${STATUS_NAMES[status].toLowerCase()} now. Check it, then try again.`;
  }
}

// ------------------------------------------------------------------ notices (design 2.12, 3)

export function savedNotice(
  facts: {
    title: string;
    mode: string;
    status: CampaignStatus;
    startsAt: Date | null;
    publishedNow: boolean;
  },
  now: Date,
  zone: string,
): string {
  if (facts.mode === 'draft' || facts.status === 'draft') return 'Saved as a draft.';
  if (facts.mode === 'live-now')
    return `${facts.title} is live. It's on the site from the next page load.`;
  if (facts.publishedNow && facts.startsAt) {
    return `${facts.title} is scheduled for ${dateTimeWords(facts.startsAt, zone, now)}.`;
  }
  if (facts.status === 'live') return "Changes saved. They're on the site now.";
  return 'Changes saved.';
}

export function codeStillWorksWords(code: string | null, role: string): string {
  if (!code) return '';
  return role === 'admin'
    ? ` ${code} still works for anyone who has it.`
    : ` ${code} still works for anyone who has it. Ask an admin to switch the code off.`;
}

export function pausedNotice(
  title: string,
  wasScheduled: boolean,
  startsAt: Date | null,
  code: string | null,
  role: string,
  now: Date,
  zone: string,
): string {
  const base =
    wasScheduled && startsAt
      ? `${title} is paused. It won't start ${atWhen(startsAt, now, zone)}.`
      : `${title} is paused. It's off the site.`;
  return `${base}${codeStillWorksWords(code, role)}`;
}

export function resumedNotice(
  title: string,
  status: CampaignStatus,
  startsAt: Date | null,
  now: Date,
  zone: string,
) {
  return status === 'scheduled' && startsAt
    ? `${title} is scheduled again. It starts ${atWhen(startsAt, now, zone)}.`
    : `${title} is live again. It's on the site from the next page load.`;
}

export const endedNotice = (title: string, code: string | null, role: string) =>
  `${title} has ended. It's off the site.${codeStillWorksWords(code, role)}`;

export function undoneNotice(
  title: string,
  step: 'pause' | 'end',
  endsAt: Date | null,
  status: CampaignStatus,
  now: Date,
  zone: string,
) {
  if (step === 'end' && endsAt)
    return `${title} is back on until ${dateTimeWords(endsAt, zone, now)}.`;
  return status === 'scheduled' ? `${title} is scheduled again.` : `${title} is live again.`;
}

export const deletedNotice = (title: string) => `${title} is deleted.`;
export const COUPON_LINK_WORDS = 'Switch it off in Coupons';

// ------------------------------------------------------------------ builder notes (§6.5)

export function overlapSentence(
  facts: {
    byTitle: string | null;
    from: Date;
    to: Date;
    reason: 'first-wins' | 'home-full';
    position?: number;
  },
  placement: CampaignPlacement,
  now: Date,
  zone: string,
): string {
  if (facts.reason === 'home-full') {
    const range = sameStoreDay(facts.from, facts.to, zone)
      ? `on ${dayWords(facts.from, zone, now)}`
      : `From ${dayWords(facts.from, zone, now)} to ${dayWords(facts.to, zone, now)}`;
    return `Home shows 5 slides at most. ${range} this would be the 6th, so it won't show then.`;
  }
  return `From ${windowWords(facts.from, facts.to, zone, now)}, ${facts.byTitle ?? 'another campaign'} shows ${PLACEMENT_WORDS[placement].where} instead of this one.`;
}

export const CODE_WARNINGS = {
  startsLater: (code: string, at: Date, now: Date, zone: string) =>
    `${code} starts ${atWhen(at, now, zone)}, after this campaign. The banner stays hidden until then.`,
  endsSooner: (code: string, at: Date, now: Date, zone: string) =>
    `${code} ends ${dayWords(at, zone, now)}, before this campaign. The banner disappears then.`,
  alreadyWorks: (code: string) =>
    `${code} already works. People who know it can use it before the banner shows.`,
  outlives: (code: string, at: Date | null, now: Date, zone: string) =>
    at
      ? `${code} keeps working after this campaign ends, until ${dateTimeWords(at, zone, now)}.`
      : `${code} keeps working after this campaign ends.`,
};

/**
 * The code card's warnings for a schedule (design 2.5), compared at the minute the fields show:
 * a code and a campaign that both started "Now" seconds apart and end at 2:40 pm agree.
 */
export function codeWarningsFor(
  coupon: { code: string; startsAt: Date; endsAt: Date | null; isActive: boolean },
  startsAt: Date,
  endsAt: Date,
  now: Date,
  zone: string,
): string[] {
  const start = toMinute(startsAt).getTime();
  const end = toMinute(endsAt).getTime();
  const codeStart = toMinute(coupon.startsAt).getTime();
  const codeEnd = coupon.endsAt ? toMinute(coupon.endsAt).getTime() : null;
  const warnings: string[] = [];
  if (codeStart > start)
    warnings.push(CODE_WARNINGS.startsLater(coupon.code, coupon.startsAt, now, zone));
  if (coupon.endsAt && codeEnd !== null && codeEnd < end)
    warnings.push(CODE_WARNINGS.endsSooner(coupon.code, coupon.endsAt, now, zone));
  if (coupon.startsAt <= now && startsAt > now && coupon.isActive)
    warnings.push(CODE_WARNINGS.alreadyWorks(coupon.code));
  if (codeEnd === null || codeEnd > end)
    warnings.push(CODE_WARNINGS.outlives(coupon.code, coupon.endsAt, now, zone));
  return warnings;
}

export function codeProblemWords(code: string, status: string): string | null {
  switch (status) {
    case 'off':
      return `${code} is switched off, so the banner won't show. Choose another code or No code.`;
    case 'ended':
      return `${code} has ended, so the banner won't show. Choose another code or No code.`;
    case 'used-up':
      return `${code} has run out, so the banner won't show. Choose another code or No code.`;
    default:
      return null;
  }
}

export const SOLD_OUT_WORDS = "Sold out today. It won't show until it's back.";
export const GONE_WORDS = 'No longer on the menu. Remove it to save.';
/** A featured dish hidden since (F12.5 §18.9, design 7): never blocking. */
export const HIDDEN_DISH_WORDS =
  "Hidden from the menu. The banner leaves it out until it's put back.";
/** A button to an old address of a dish (A124.7). */
export const oldAddressWords = (typed: string, current: string) =>
  `${typed} now leads to ${current}. Use the new address?`;
/** A button to a hidden dish (U20). */
export const hiddenLinkWords = (title: string) =>
  `${title} is hidden, so customers won't see this button until it's put back.`;
export const sharedDishWords = (dish: string, other: string, code: string | null) =>
  `${dish} is also in ${other}, which ends sooner.${code ? ` Its page names ${code}.` : ''}`;
export const slideWords = (position: number, of: number, after: string | null) =>
  `At the start this is slide ${position} of ${of} on Home${after ? `, after ${after}` : ''}.`;
/** The timeline list's line under a paused campaign, which shows nowhere (design 1.9). */
export const TIMELINE_PAUSED_WORDS = 'Paused: not on the site';

/** The bar preview's line while a live bar is edited (2.11); the placement note says the rest. */
export const BAR_NOTE_WORDS = "Visitors who closed the bar today won't see this one change.";
export const unknownPageWords = (path: string) =>
  `We couldn't find a page at ${path}. Check it opens before you save.`;

// ------------------------------------------------------------------ history (design 4)

export interface HistoryFacts {
  kind: HistoryKind;
  version: number | null;
  actorName: string | null;
  actorKind: string;
  at: Date;
  changedFields: ChangedField[];
  restoredFrom: number | null;
  duplicatedFromTitle: string | null;
  data: Record<string, unknown>;
  current: boolean;
}

const actorOf = (facts: HistoryFacts) =>
  facts.actorKind === 'seed'
    ? 'the seed'
    : facts.actorKind === 'system'
      ? 'Foodz'
      : (facts.actorName ?? 'staff');

const isPlacement = (value: unknown): value is CampaignPlacement =>
  value === 'ANNOUNCEMENT_BAR' || value === 'HOME_CAROUSEL' || value === 'MENU_TOP';

const instantOf = (value: unknown) => (typeof value === 'string' && value ? new Date(value) : null);

export function historyWords(
  facts: HistoryFacts,
  now: Date,
  zone: string,
): { sentence: string; details: string[] } {
  const by = actorOf(facts);
  const v = facts.version ? `v${facts.version}` : '';
  // The current version says so once; a first version keeps how it began (design 4).
  const currentMark = facts.current ? ' · current' : '';
  switch (facts.kind) {
    case 'created':
      return { sentence: `${v} · Created by ${by}${currentMark}`, details: [] };
    case 'seeded':
      return { sentence: `${v} · Created by the seed${currentMark}`, details: [] };
    case 'duplicated':
      return {
        sentence: `${v} · Duplicated from ${facts.duplicatedFromTitle ?? 'another campaign'} by ${by}${currentMark}`,
        details: [],
      };
    case 'saved': {
      // Who saved it and what changed, the current one too (A110.1, staff acceptance S8).
      const fields = facts.changedFields.length ? ` · ${fieldsWords(facts.changedFields)}` : '';
      const sentence = `${v} · ${by}${fields}${currentMark}`;
      return {
        sentence,
        details: facts.restoredFrom ? [`Restored from v${facts.restoredFrom}`] : [],
      };
    }
    case 'scheduled': {
      const from = instantOf(facts.data.startsAt);
      const to = instantOf(facts.data.endsAt);
      return {
        sentence:
          from && to
            ? `Scheduled for ${windowWords(from, to, zone, now)} by ${by}`
            : `Scheduled by ${by}`,
        details: [],
      };
    }
    case 'rescheduled': {
      const data = facts.data as { from?: Record<string, unknown>; to?: Record<string, unknown> };
      const parts: string[] = [];
      const pair = (key: 'startsAt' | 'endsAt', label: string) => {
        const a = instantOf(data.from?.[key]);
        const b = instantOf(data.to?.[key]);
        if (a && b && a.getTime() !== b.getTime()) {
          parts.push(`${label} ${whenOrClock(a, now, zone)} → ${whenOrClock(b, now, zone)}`);
        }
      };
      pair('startsAt', 'start');
      pair('endsAt', 'end');
      return {
        sentence: `Rescheduled: ${parts.join(', ') || 'times changed'} by ${by}`,
        details: [],
      };
    }
    case 'went-live-now':
      return {
        sentence: `Went live ${atWhen(facts.at, now, zone)} (now, by ${by})`,
        details: [],
      };
    case 'started':
      return {
        sentence: `Went live ${atWhen(facts.at, now, zone)} (scheduled)`,
        details: [],
      };
    case 'paused':
      return { sentence: `Paused by ${by}`, details: [] };
    case 'resumed':
      return { sentence: `Resumed by ${by}`, details: [] };
    case 'ended-early': {
      const planned = instantOf(facts.data.plannedEnd);
      return {
        sentence: `Ended early by ${by} ${atWhen(facts.at, now, zone)}${planned ? ` (planned end ${dateTimeWords(planned, zone, now)})` : ''}`,
        details: [],
      };
    }
    case 'ended': {
      const end = instantOf(facts.data.endsAt) ?? facts.at;
      return { sentence: `Ended ${atWhen(end, now, zone)} (scheduled)`, details: [] };
    }
    case 'order-changed': {
      const position = typeof facts.data.position === 'number' ? facts.data.position : 1;
      const placement = isPlacement(facts.data.placement) ? facts.data.placement : 'HOME_CAROUSEL';
      return { sentence: `Order changed: now ${positionWords(position, placement)}`, details: [] };
    }
    default: {
      const step = facts.data.step === 'end' ? 'the early end' : 'the pause';
      return { sentence: `Live again (undo of ${step}) by ${by}`, details: [] };
    }
  }
}

export function versionLineWords(
  version: number,
  facts: { actorName: string | null; actorKind: string; kind: string; at: Date },
  now: Date,
  zone: string,
): string {
  if (facts.actorKind === 'seed') return `v${version} · created by the seed`;
  const verb = facts.kind === 'saved' ? 'edited' : 'created';
  return `v${version} · ${verb} by ${facts.actorName ?? 'staff'} ${atWhen(facts.at, now, zone)}`;
}

export function lastChangeWords(
  facts: { actorName: string | null; actorKind: string; at: Date; fields: readonly ChangedField[] },
  now: Date,
  zone: string,
): string {
  const by = facts.actorKind === 'seed' ? 'The seed' : (facts.actorName ?? 'Someone');
  return `${by} saved changes ${atWhen(facts.at, now, zone)}${facts.fields.length ? ` (${fieldsWords(facts.fields)})` : ''}.`;
}

export const RESTORE_NOTE = (version: number) =>
  `Restored from v${version}. Check the preview, then save.`;
export const leftOutDishWords = (title: string) =>
  `${title} was left out: it's no longer on the menu.`;
export const leftOutCodeWords = (code: string) =>
  `${code} was left out: it can't be used on campaigns any more.`;
export const LEFT_OUT_PICTURE_UPLOAD_WORDS =
  'The picture was left out: upload it again for the copy.';
export const LEFT_OUT_PICTURE_LINK_WORDS =
  "The picture was left out: its address can't be used any more.";
export const leftOutCodeEditorWords = (code: string) =>
  `${code} was left out: it isn't on or scheduled, and only an admin can attach it.`;
export const duplicateTitle = (title: string) =>
  Array.from(`Copy of ${title}`).slice(0, 60).join('');

export const READ_ONLY_WORDS = {
  demo: 'Read-only in the demo',
  ended: 'It has ended. Duplicate it to run it again.',
};

export const NO_DIFFERENCES = 'No differences from now.';
