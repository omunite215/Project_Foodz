import { describe, expect, it } from 'vitest';
import {
  type Candidate,
  changedFields,
  type ContentSnapshot,
  effectiveEnd,
  outrankedSpans,
  placementAt,
  placementProblems,
  priorityBetween,
  rankOrder,
  respaced,
  scheduleProblems,
  spanHiddenReason,
  statusOf,
  undoOpen,
} from './rules';

const ZONE = 'America/New_York';
const at = (iso: string) => new Date(iso);

describe('statusOf', () => {
  const base = {
    publishedAt: at('2026-12-01T00:00:00Z'),
    startsAt: at('2026-12-04T23:00:00Z'),
    endsAt: at('2026-12-05T02:00:00Z'),
    pausedAt: null,
    endedEarlyAt: null,
  };

  it('reads each status at its boundaries', () => {
    expect(statusOf({ ...base, publishedAt: null }, at('2026-12-04T23:30:00Z'))).toBe('draft');
    expect(statusOf(base, at('2026-12-04T22:59:59.999Z'))).toBe('scheduled');
    expect(statusOf(base, at('2026-12-04T23:00:00Z'))).toBe('live');
    expect(statusOf(base, at('2026-12-05T01:59:59.999Z'))).toBe('live');
    expect(statusOf(base, at('2026-12-05T02:00:00Z'))).toBe('ended');
  });

  it('puts an early end over a pause, and a pause over the schedule', () => {
    const paused = { ...base, pausedAt: at('2026-12-04T23:10:00Z') };
    expect(statusOf(paused, at('2026-12-04T23:30:00Z'))).toBe('paused');
    expect(statusOf(paused, at('2026-12-04T20:00:00Z'))).toBe('paused');
    expect(statusOf(paused, at('2026-12-05T02:00:00Z'))).toBe('ended');
    expect(
      statusOf({ ...paused, endedEarlyAt: at('2026-12-04T23:20:00Z') }, at('2026-12-04T23:30:00Z')),
    ).toBe('ended');
  });
});

describe('placementProblems', () => {
  const content = { subtitle: null, couponId: null, dishIds: [], picture: null, button: null };

  it('refuses what the bar and the top of the menu do not use', () => {
    expect(
      placementProblems('ANNOUNCEMENT_BAR', {
        ...content,
        dishIds: ['d'],
        picture: { kind: 'url' },
        button: { label: 'Go' },
      }).map((p) => p.field),
    ).toEqual(['dishes', 'picture', 'button']);
    expect(
      placementProblems('MENU_TOP', { ...content, couponId: 'c', dishIds: ['d'] }).map(
        (p) => p.field,
      ),
    ).toEqual(['code']);
    expect(placementProblems('HOME_CAROUSEL', { ...content, couponId: 'c', button: {} })).toEqual(
      [],
    );
  });
});

describe('scheduleProblems', () => {
  const now = at('2026-12-04T22:00:00Z');
  const end = { date: '2026-12-04', time: '21:00' };

  const whys = (
    input: Parameters<typeof scheduleProblems>[0],
    mode: 'schedule' | 'draft' = 'schedule',
  ) =>
    scheduleProblems(input, mode, null, now, ZONE).problems.map((p) =>
      'why' in p ? p.why : p.code,
    );

  it('turns a store wall clock into instants', () => {
    const outcome = scheduleProblems(
      { start: { kind: 'at', date: '2026-12-04', time: '18:00' }, end },
      'schedule',
      null,
      now,
      ZONE,
    );
    expect(outcome.problems).toEqual([]);
    expect(outcome.startsAt).toEqual(at('2026-12-04T23:00:00Z'));
    expect(outcome.endsAt).toEqual(at('2026-12-05T02:00:00Z'));
  });

  it('refuses a start in the past, an end too soon, too far or passed', () => {
    expect(whys({ start: { kind: 'at', date: '2026-12-04', time: '16:00' }, end })).toEqual([
      'start-past',
    ]);
    expect(
      whys({
        start: { kind: 'at', date: '2026-12-04', time: '18:00' },
        end: { date: '2026-12-04', time: '18:10' },
      }),
    ).toEqual(['end-too-soon']);
    expect(
      whys({
        start: { kind: 'at', date: '2026-12-04', time: '18:00' },
        end: { date: '2027-12-06', time: '18:00' },
      }),
    ).toEqual(['end-too-far']);
    expect(
      whys({
        start: { kind: 'at', date: '2026-12-04', time: '18:00' },
        end: { date: '2026-12-04', time: '16:30' },
      }),
    ).toEqual(['end-too-soon', 'end-past']);
    // A draft isn't fenced in time, only in shape.
    expect(
      whys({ start: { kind: 'at', date: '2026-12-04', time: '16:00' }, end }, 'draft'),
    ).toEqual([]);
    expect(whys(null)).toEqual(['missing-start', 'missing-end']);
  });

  it('answers the gap and the repeated hour instead of guessing', () => {
    const gap = scheduleProblems(
      {
        start: { kind: 'at', date: '2027-03-14', time: '02:30' },
        end: { date: '2027-03-14', time: '09:00' },
      },
      'schedule',
      null,
      now,
      ZONE,
    );
    expect(gap.problems).toEqual([
      expect.objectContaining({
        code: 'TIME_DOES_NOT_EXIST',
        field: 'schedule.start',
        firstValid: '03:00',
      }),
    ]);
    const twice = scheduleProblems(
      {
        start: { kind: 'at', date: '2027-11-06', time: '21:00' },
        end: { date: '2027-11-07', time: '01:30' },
      },
      'schedule',
      null,
      now,
      ZONE,
    );
    expect(twice.problems).toEqual([
      expect.objectContaining({ code: 'TIME_AMBIGUOUS', field: 'schedule.end' }),
    ]);
    const chosen = scheduleProblems(
      {
        start: { kind: 'at', date: '2027-11-06', time: '21:00' },
        end: { date: '2027-11-07', time: '01:30', fold: 'second' },
      },
      'schedule',
      null,
      now,
      ZONE,
    );
    expect(chosen.problems).toEqual([]);
    expect(chosen.endsAt).toEqual(at('2027-11-07T06:30:00Z'));
  });

  it('keeps a live campaign’s start and refuses moving it', () => {
    const stored = {
      publishedAt: at('2026-12-01T00:00:00Z'),
      firstLiveAt: at('2026-12-04T21:00:00Z'),
      startsAt: at('2026-12-04T21:00:00Z'),
      endsAt: at('2026-12-05T02:00:00Z'),
    };
    expect(
      scheduleProblems({ start: { kind: 'keep' }, end }, 'save', stored, now, ZONE),
    ).toMatchObject({
      alreadyLive: false,
      problems: [],
    });
    expect(
      scheduleProblems(
        { start: { kind: 'at', date: '2026-12-04', time: '18:30' }, end },
        'save',
        stored,
        now,
        ZONE,
      ).alreadyLive,
    ).toBe(true);
  });
});

// The story's fixtures: the Thai flash over the free-delivery bar, FIRST100 used up, Kimchi sold
// out at the top of the menu, a sixth Home slide.
const candidate = (over: Partial<Candidate> & { id: string }): Candidate => ({
  title: over.id,
  placement: 'ANNOUNCEMENT_BAR',
  status: 'live',
  startsAt: at('2026-12-01T00:00:00Z'),
  endsAt: at('2027-01-03T22:30:00Z'),
  priority: 1024,
  coupon: null,
  orderableDishes: 1,
  ...over,
});

const flash = candidate({
  id: 'flash',
  startsAt: at('2026-12-04T23:00:00Z'),
  endsAt: at('2026-12-05T02:00:00Z'),
  priority: 2048,
  coupon: {
    code: 'THAI20',
    isActive: true,
    startsAt: at('2026-12-04T23:00:00Z'),
    endsAt: at('2026-12-05T02:00:00Z'),
    usageLimit: 200,
    usedCount: 0,
  },
});
const freeDelivery = candidate({ id: 'free-delivery' });

describe('placementAt', () => {
  it('shows the flash first in the bar and the free-delivery bar second until 9 pm', () => {
    const result = placementAt(
      'ANNOUNCEMENT_BAR',
      [flash, freeDelivery],
      at('2026-12-04T23:30:00Z'),
    );
    expect(result.shown.map((c) => c.id)).toEqual(['flash']);
    expect(result.outranked).toEqual([
      {
        id: 'free-delivery',
        reason: 'first-wins',
        byId: 'flash',
        untilAt: at('2026-12-05T02:00:00Z'),
      },
    ]);
    expect(
      placementAt('ANNOUNCEMENT_BAR', [flash, freeDelivery], at('2026-12-05T02:00:00Z')).shown,
    ).toEqual([freeDelivery]);
  });

  it('hides a used-up code and never lets a hidden campaign outrank another', () => {
    const first100 = candidate({
      id: 'first100',
      placement: 'HOME_CAROUSEL',
      priority: 9999,
      coupon: {
        code: 'FIRST100',
        isActive: true,
        startsAt: at('2026-11-01T00:00:00Z'),
        endsAt: null,
        usageLimit: 100,
        usedCount: 100,
      },
    });
    const bbq = candidate({ id: 'bbq', placement: 'HOME_CAROUSEL' });
    const result = placementAt('HOME_CAROUSEL', [first100, bbq], at('2026-12-04T22:30:00Z'));
    expect(result.shown.map((c) => c.id)).toEqual(['bbq']);
    expect(result.hidden).toEqual([{ id: 'first100', reason: 'code-used-up' }]);
  });

  it('skips a top-of-the-menu campaign with nothing orderable', () => {
    const soup = candidate({
      id: 'soup',
      placement: 'MENU_TOP',
      priority: 4096,
      orderableDishes: 0,
    });
    const specials = candidate({ id: 'specials', placement: 'MENU_TOP' });
    const result = placementAt('MENU_TOP', [soup, specials], at('2026-12-04T22:30:00Z'));
    expect(result.shown.map((c) => c.id)).toEqual(['specials']);
    expect(result.hidden).toEqual([{ id: 'soup', reason: 'no-dish' }]);
  });

  it('shows five on Home and outranks the sixth until the soonest end ahead of it', () => {
    const slides = Array.from({ length: 6 }, (_, n) =>
      candidate({
        id: `slide-${n}`,
        placement: 'HOME_CAROUSEL',
        priority: (6 - n) * 1024,
        endsAt: at(`2026-12-${10 + n}T00:00:00Z`),
      }),
    );
    const result = placementAt('HOME_CAROUSEL', slides, at('2026-12-04T22:30:00Z'));
    expect(result.shown).toHaveLength(5);
    expect(result.outranked).toEqual([
      { id: 'slide-5', reason: 'home-full', byId: null, untilAt: at('2026-12-10T00:00:00Z') },
    ]);
  });

  it('orders ties by the sooner end, then the id', () => {
    const a = candidate({ id: 'a', endsAt: at('2026-12-06T00:00:00Z') });
    const b = candidate({ id: 'b', endsAt: at('2026-12-05T00:00:00Z') });
    expect([a, b].toSorted(rankOrder).map((c) => c.id)).toEqual(['b', 'a']);
  });
});

describe('effectiveEnd and outrankedSpans', () => {
  it('counts down to the code’s end when it ends first', () => {
    const bbq = candidate({
      id: 'bbq',
      endsAt: at('2027-01-03T22:30:00Z'),
      coupon: {
        code: 'KBBQ5',
        isActive: true,
        startsAt: at('2026-11-01T00:00:00Z'),
        endsAt: at('2026-12-07T02:00:00Z'),
        usageLimit: null,
        usedCount: 0,
      },
    });
    expect(effectiveEnd(bbq)).toEqual(at('2026-12-07T02:00:00Z'));
  });

  it('names the span when the flash takes the bar from this one', () => {
    expect(
      outrankedSpans(freeDelivery, [flash], {
        from: at('2026-12-04T00:00:00Z'),
        to: at('2026-12-06T00:00:00Z'),
      }),
    ).toEqual([
      {
        from: at('2026-12-04T23:00:00Z'),
        to: at('2026-12-05T02:00:00Z'),
        reason: 'first-wins',
        byId: 'flash',
      },
    ]);
    expect(
      outrankedSpans(flash, [freeDelivery], {
        from: at('2026-12-04T00:00:00Z'),
        to: at('2026-12-06T00:00:00Z'),
      }),
    ).toEqual([]);
  });
});

describe('spanHiddenReason', () => {
  // 7:30 am on the flash's day: it starts at 6 pm, its code with it.
  const before = at('2026-12-04T12:30:00Z');
  const scheduled = { ...flash, status: 'scheduled' as const };
  const thai = {
    code: 'THAI20',
    isActive: true,
    startsAt: at('2026-12-04T23:00:00Z'),
    endsAt: at('2026-12-05T02:00:00Z'),
    usageLimit: 200,
    usedCount: 0,
  };

  it('reads a scheduled span at its start: a code that starts with it hides nothing', () => {
    expect(spanHiddenReason(scheduled, before)).toBeNull();
  });

  it('still hides it when the reason holds at its start', () => {
    const lateCode = candidate({
      ...scheduled,
      coupon: { ...thai, startsAt: at('2026-12-05T00:00:00Z') },
    });
    expect(spanHiddenReason(lateCode, before)).toBe('code-not-started');
    const off = candidate({ ...scheduled, coupon: { ...thai, isActive: false } });
    expect(spanHiddenReason(off, before)).toBe('code-off');
  });

  it('reads a running campaign now', () => {
    const usedUp = candidate({
      ...flash,
      coupon: { ...thai, usedCount: 200 },
    });
    expect(spanHiddenReason(usedUp, at('2026-12-04T23:30:00Z'))).toBe('code-used-up');
    expect(spanHiddenReason(flash, at('2026-12-04T23:30:00Z'))).toBeNull();
  });
});

describe('order', () => {
  it('lands between neighbours, at the ends, or asks for a re-spacing', () => {
    expect(priorityBetween(2048, 1024)).toBe(1536);
    expect(priorityBetween(1024, null)).toBe(0);
    expect(priorityBetween(null, 1024)).toBe(2048);
    expect(priorityBetween(1025, 1024)).toBeNull();
  });

  it('re-spaces in today’s order without changing it', () => {
    const rows = [
      { id: 'a', priority: 1, endsAt: at('2026-12-06T00:00:00Z') },
      { id: 'b', priority: 1, endsAt: at('2026-12-05T00:00:00Z') },
      { id: 'c', priority: 5, endsAt: null },
    ];
    expect(Object.fromEntries(respaced(rows))).toEqual({ c: 3072, b: 2048, a: 1024 });
  });
});

describe('changedFields and undoOpen', () => {
  const before: ContentSnapshot = {
    title: 'Korean BBQ weekend',
    subtitle: '$5 off',
    couponId: 'k',
    dishIds: ['1', '2'],
    picture: null,
    button: { label: 'Order now', href: '/menu?cuisine=korean' },
    startsAt: at('2026-12-01T00:00:00Z'),
    endsAt: at('2027-01-03T22:30:00Z'),
    priority: 1024,
  };

  it('names what a save changed', () => {
    expect(changedFields(before, { ...before, dishIds: ['2', '1'] })).toEqual([]);
    expect(
      changedFields(before, { ...before, subtitle: '$7 off', dishIds: ['1'], priority: 2048 }),
    ).toEqual(['subtitle', 'dishes', 'order']);
  });

  it('opens undo for the viewer’s own step inside the window only', () => {
    const event = {
      actorId: 'me',
      undoUntil: at('2026-12-04T23:00:10Z'),
      scheduleVersion: 3,
      undone: false,
    };
    expect(undoOpen(event, 'me', 3, at('2026-12-04T23:00:05Z'))).toBe(true);
    expect(undoOpen(event, 'other', 3, at('2026-12-04T23:00:05Z'))).toBe(false);
    expect(undoOpen(event, 'me', 4, at('2026-12-04T23:00:05Z'))).toBe(false);
    expect(undoOpen(event, 'me', 3, at('2026-12-04T23:00:11Z'))).toBe(false);
  });
});
