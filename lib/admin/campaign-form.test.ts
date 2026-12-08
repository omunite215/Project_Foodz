import { describe, expect, it } from 'vitest';
import {
  type BuilderValues,
  buildSave,
  buttonHref,
  changePlacement,
  counterOf,
  EMPTY_VALUES,
  formFieldOf,
  movedWords,
  NEW_ID,
  notesInputOf,
  othersSavedWords,
  primaryOf,
  repeatedTimes,
  sameValues,
  wentLiveWords,
  withStartOf,
} from './campaign-form';

const KEY = '0196a1b2-0000-7000-8000-0000000000aa';
const ID = '0196a1b2-0000-7000-8000-000000000103';
const OTHER = '0196a1b2-0000-7000-8000-000000000104';
const DISH = '0196a1b2-0000-7000-8000-000000000201';
const dishes = [{ id: DISH, slug: 'pad-thai' }];

const bar: BuilderValues = {
  ...EMPTY_VALUES,
  placement: 'ANNOUNCEMENT_BAR',
  title: 'Thai Friday flash',
  subtitle: '20% off Thai dishes until 9 pm with code THAI20',
  startDate: '2026-12-04',
  startTime: '18:00',
  endDate: '2026-12-04',
  endTime: '21:00',
};

const context = (over: Partial<Parameters<typeof buildSave>[2]> = {}) => ({
  campaignId: null,
  version: null,
  idempotencyKey: KEY,
  save: 'new' as const,
  dishes,
  seen: null,
  ...over,
});

describe('the builder save', () => {
  it('schedules a bar at a Boston date and time', () => {
    const result = buildSave(bar, 'schedule', context());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.input.schedule).toEqual({
      start: { kind: 'at', date: '2026-12-04', time: '18:00' },
      end: { date: '2026-12-04', time: '21:00' },
    });
    expect(result.input.content.picture).toBeNull();
    expect(result.input.content.dishIds).toEqual([]);
  });

  it('names every problem before asking the server, in the form order', () => {
    const result = buildSave({ ...bar, title: '', endDate: '' }, 'schedule', context());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.fields).toMatchObject({
      end: 'Enter an end date.',
      title: 'Enter a title.',
    });
    expect(result.problems.list.map((item) => item.field)).toEqual(['title', 'end']);
  });

  it('refuses a bar subtitle over 100 characters', () => {
    const result = buildSave({ ...bar, subtitle: 'x'.repeat(101) }, 'schedule', context());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.fields.subtitle).toBe('Keep the subtitle to 100 characters.');
  });

  it('asks for a description or "decorative" once a picture is set', () => {
    const home: BuilderValues = {
      ...bar,
      placement: 'HOME_CAROUSEL',
      picture: { kind: 'url', url: 'https://images.example/a.webp' },
    };
    const result = buildSave(home, 'schedule', context());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.fields.pictureAlt).toBe(
      'Describe the picture, or mark it as decorative.',
    );
    expect(buildSave({ ...home, pictureDecorative: true }, 'schedule', context()).ok).toBe(true);
  });

  it('checks the button link with the shared rule', () => {
    const home: BuilderValues = {
      ...bar,
      placement: 'HOME_CAROUSEL',
      buttonOn: true,
      linkKind: 'path',
      linkPath: 'https://evil.example',
    };
    const result = buildSave(home, 'schedule', context());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.fields.button).toBe(
      'Links must be a page on this site, starting with /. For example /menu?cuisine=thai.',
    );
    expect(buttonHref({ ...home, linkKind: 'dish', linkDish: DISH }, dishes)).toBe(
      '/menu/pad-thai',
    );
    expect(buttonHref({ ...home, linkKind: 'tab', linkTab: 'THAI' }, dishes)).toBe(
      '/menu?cuisine=thai',
    );
  });

  it('keeps a live start and sends the order as neighbours', () => {
    const result = buildSave(
      { ...bar, startKind: 'keep', order: [OTHER, ID] },
      'save',
      context({ campaignId: ID, version: 6, save: 'save-live', seen: [OTHER, ID] }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.input).toMatchObject({ campaignId: ID, expectedVersion: 6, mode: 'save' });
    expect(result.input.schedule?.start).toEqual({ kind: 'keep' });
    expect(result.input.order).toEqual({ aboveId: OTHER, belowId: null, seen: [OTHER] });
  });

  it('saves a draft without a schedule', () => {
    const result = buildSave(
      { ...bar, startDate: '', startTime: '', endDate: '', endTime: '' },
      'draft',
      context(),
    );
    expect(result.ok ? result.input.schedule : 'refused').toBeNull();
  });

  it('places a new campaign in the order by its stand-in id', () => {
    const result = buildSave({ ...bar, order: [NEW_ID, OTHER] }, 'schedule', context());
    expect(result.ok && result.input.order).toEqual({
      aboveId: null,
      belowId: OTHER,
      seen: [OTHER],
    });
  });
});

describe('a job starting the campaign while the builder is open (design 2.13)', () => {
  // As opened while scheduled, and as the campaign reads once the job started it.
  const opened: BuilderValues = { ...bar, startKind: 'at' };
  const started: BuilderValues = { ...bar, startKind: 'keep' };

  it('moves the start on both sides, so an untouched form stays saved', () => {
    expect(sameValues(withStartOf(opened, started), withStartOf(opened, started))).toBe(true);
    expect(withStartOf(opened, started).startKind).toBe('keep');
  });

  it('keeps what she typed, which still counts as a change', () => {
    const hers = { ...opened, subtitle: 'Supper for two, Fridays.' };
    const next = withStartOf(hers, started);
    expect(next.subtitle).toBe('Supper for two, Fridays.');
    expect(sameValues(next, withStartOf(opened, started))).toBe(false);
  });

  it('drops a start she had changed: once it has started, the start can no longer move', () => {
    const moved = { ...opened, startTime: '19:00' };
    expect(sameValues(withStartOf(moved, started), withStartOf(opened, started))).toBe(true);
  });
});

describe('the builder words', () => {
  it('says when a job started it, in store time by the server clock (design 2.13)', () => {
    const zone = 'America/New_York';
    const flash = 'Thai Friday flash';
    const tail = 'Saving now changes the site at once.';
    // Today: the time alone.
    expect(
      wentLiveWords(
        flash,
        new Date('2026-12-04T23:00:00Z'),
        zone,
        new Date('2026-12-04T23:00:02Z'),
      ),
    ).toBe(`${flash} went live at 6:00 pm. ${tail}`);
    // Just after Boston's midnight, still today there (UTC is a day on).
    expect(
      wentLiveWords(
        flash,
        new Date('2026-12-05T05:10:00Z'),
        zone,
        new Date('2026-12-05T05:11:00Z'),
      ),
    ).toBe(`${flash} went live at 12:10 am. ${tail}`);
    // Another day: with its day.
    expect(
      wentLiveWords(
        flash,
        new Date('2026-12-03T22:30:00Z'),
        zone,
        new Date('2026-12-04T23:00:00Z'),
      ),
    ).toBe(`${flash} went live on Thu, Dec 3 at 5:30 pm. ${tail}`);
    // On a clock-change day the zone is added.
    expect(
      wentLiveWords(
        flash,
        new Date('2027-11-07T06:30:00Z'),
        zone,
        new Date('2027-11-07T06:31:00Z'),
      ),
    ).toBe(`${flash} went live at 1:30 am EST. ${tail}`);
  });

  it('names who saved, when and what while the builder is open (staff acceptance S7)', () => {
    expect(othersSavedWords('Taylor Brooks saved changes at 5:42 pm (Subtitle, Dishes).')).toBe(
      'Taylor Brooks saved changes at 5:42 pm (Subtitle, Dishes). Your save will ask you to review them.',
    );
    // Before the read comes (or when it fails), the save still asks.
    expect(othersSavedWords(null)).toBe(
      'Someone saved changes to this campaign. Your save will ask you to review them.',
    );
  });

  it("drops what the new placement doesn't use, and says so", () => {
    const home: BuilderValues = {
      ...bar,
      placement: 'HOME_CAROUSEL',
      picture: { kind: 'url', url: 'https://images.example/a.webp' },
      buttonOn: true,
    };
    const moved = changePlacement(home, 'ANNOUNCEMENT_BAR');
    expect(moved.note).toBe(
      'The picture and button were removed: the announcement bar has neither.',
    );
    expect(moved.values.picture).toBeNull();
    expect(changePlacement({ ...bar, couponId: ID }, 'MENU_TOP').note).toBe(
      'The code was removed: the top of the menu shows no code.',
    );
    expect(changePlacement({ ...EMPTY_VALUES }, 'MENU_TOP').note).toBeNull();
  });

  it('words the primary button by the start', () => {
    expect(primaryOf('new', bar).label).toBe('Save and schedule');
    expect(primaryOf('new', { ...bar, startKind: 'now' })).toMatchObject({
      mode: 'live-now',
      label: 'Save and go live now',
    });
    expect(primaryOf('save-live', { ...bar, startKind: 'keep' }).label).toBe('Save changes (live)');
    expect(primaryOf('save', bar).label).toBe('Save changes');
  });

  it('maps the server fields to the form', () => {
    expect(formFieldOf('schedule.start')).toBe('start');
    expect(formFieldOf('content.dishIds')).toBe('dishes');
    expect(formFieldOf('button')).toBe('button');
    expect(formFieldOf('content.button.label')).toBe('buttonLabel');
    expect(formFieldOf('content.picture.alt')).toBe('pictureAlt');
  });

  it('counts, moves and asks for notes', () => {
    expect(counterOf('Korean BBQ weekend', 60)).toEqual({ words: '18/60', over: false });
    expect(counterOf('x'.repeat(61), 60).over).toBe(true);
    expect(movedWords('Thai Friday flash', 1, 2)).toBe('Thai Friday flash is now 1st of 2.');
    expect(movedWords('Noodle night', 12, 12)).toBe('Noodle night is now 12th of 12.');
    expect(notesInputOf(EMPTY_VALUES, null, dishes)).toBeNull();
    expect(notesInputOf(bar, ID, dishes)).toMatchObject({
      campaignId: ID,
      placement: 'ANNOUNCEMENT_BAR',
      schedule: { start: { kind: 'at', date: '2026-12-04', time: '18:00' } },
    });
  });
});

describe('a time that happens twice (design 2.9, staff acceptance M3)', () => {
  const ZONE = 'America/New_York';
  const night: BuilderValues = {
    ...bar,
    startKind: 'at',
    startDate: '2027-11-06',
    startTime: '20:00',
    endDate: '2027-11-07',
    endTime: '01:30',
  };

  it('asks about the end when the end is the repeated time, in the design’s words', () => {
    expect(repeatedTimes(night, ZONE)).toEqual([
      {
        side: 'end',
        legend: '1:30 am happens twice on Sun, Nov 7, 2027, when clocks go back. Which one?',
        choices: [
          { fold: 'first', words: 'The first 1:30 am (EDT)' },
          { fold: 'second', words: 'The second 1:30 am (EST)' },
        ],
      },
    ]);
  });

  it('keeps asking once a pick is made, so the pick stays shown', () => {
    expect(repeatedTimes({ ...night, endFold: 'second' }, ZONE).map((t) => t.side)).toEqual([
      'end',
    ]);
  });

  it('asks about each side that needs it, and none for an ordinary time or "Now"', () => {
    const both = { ...night, startDate: '2027-11-07', startTime: '01:15' };
    expect(repeatedTimes(both, ZONE).map((t) => t.side)).toEqual(['start', 'end']);
    expect(repeatedTimes({ ...both, startKind: 'now' }, ZONE).map((t) => t.side)).toEqual(['end']);
    expect(repeatedTimes(bar, ZONE)).toEqual([]);
  });
});
