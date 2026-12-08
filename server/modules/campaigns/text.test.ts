import { describe, expect, it } from 'vitest';
import { scheduleProblems } from './rules';
import {
  BAR_NOTE_WORDS,
  REFUSALS,
  codeWarningsFor,
  duplicateTitle,
  headerStatusWords,
  hiddenLine,
  historyWords,
  nextWords,
  outrankedLine,
  pausedNotice,
  problemWords,
  raceWords,
  savedNotice,
  scheduleProblemWords,
  shownMetaWords,
  statusWords,
  summaryWords,
  twiceWords,
  versionLineWords,
} from './text';

const ZONE = 'America/New_York';
const at = (iso: string) => new Date(iso);
// T in the story: Fri, Dec 4, 2026, 5:30 pm in Boston.
const T = at('2026-12-04T22:30:00Z');

describe('status words', () => {
  const facts = {
    status: 'live' as const,
    startsAt: at('2026-12-03T22:30:00Z'),
    endsAt: at('2027-01-03T22:30:00Z'),
    effectiveEndsAt: at('2027-01-03T22:30:00Z'),
    pausedBy: null,
    pausedAt: null,
    endedEarly: null,
  };

  it('says when a live campaign ends, spoken with its status', () => {
    expect(statusWords(facts, T, ZONE)).toEqual({
      words: 'ends in 30 days',
      spoken: 'Live, ends in 30 days',
    });
  });

  it('says when a scheduled campaign starts, who paused one and who ended one early', () => {
    expect(
      statusWords({ ...facts, status: 'scheduled', startsAt: at('2026-12-04T23:00:00Z') }, T, ZONE)
        .words,
    ).toBe('starts in 30 min · Fri, Dec 4, 6:00 pm');
    expect(
      statusWords({ ...facts, status: 'scheduled', startsAt: at('2026-12-04T23:00:00Z') }, T, ZONE)
        .spoken,
    ).toBe('Scheduled, starts in 30 minutes, Fri, Dec 4, 6:00 pm');
    expect(statusWords({ ...facts, effectiveEndsAt: at('2026-12-04T22:47:00Z') }, T, ZONE)).toEqual(
      { words: 'ends in 17 min', spoken: 'Live, ends in 17 minutes' },
    );
    expect(
      statusWords(
        {
          ...facts,
          status: 'paused',
          pausedBy: 'Taylor Brooks',
          pausedAt: at('2026-12-04T21:12:00Z'),
        },
        T,
        ZONE,
      ),
    ).toEqual({
      words: 'by Taylor Brooks · 4:12 pm',
      spoken: 'Paused by Taylor Brooks at 4:12 pm',
    });
    expect(
      statusWords(
        {
          ...facts,
          status: 'ended',
          endedEarly: { by: 'Taylor Brooks', at: at('2026-12-04T22:41:00Z') },
        },
        T,
        ZONE,
      ).words,
    ).toBe('early · by Taylor Brooks · 5:41 pm');
    expect(
      statusWords({ ...facts, status: 'draft', startsAt: null, endsAt: null }, T, ZONE).words,
    ).toBe('No schedule');
  });
});

describe('showing lines', () => {
  it('names the hidden reasons as design 1.4 has them', () => {
    const code = {
      code: 'FIRST100',
      startsAt: at('2026-11-01T00:00:00Z'),
      endsAt: null,
      usageLimit: 100,
      usedCount: 100,
    };
    expect(hiddenLine('code-used-up', code, T, ZONE)).toEqual({
      kind: 'hidden',
      reason: 'code-used-up',
      words: 'FIRST100 has run out (100 of 100 used).',
      spoken: 'Hidden: FIRST100 has run out (100 of 100 used).',
    });
    expect(hiddenLine('code-off', { ...code, code: 'THAI20' }, T, ZONE).words).toBe(
      'THAI20 is switched off.',
    );
    expect(hiddenLine('no-dish', null, T, ZONE).words).toBe(
      'None of its dishes can be ordered right now.',
    );
  });

  it('names who comes first and until when', () => {
    expect(
      outrankedLine('first-wins', 'Thai Friday flash', at('2026-12-05T02:00:00Z'), T, ZONE),
    ).toEqual({
      kind: 'outranked',
      reason: 'first-wins',
      words: 'Thai Friday flash comes first until 9:00 pm.',
      spoken: 'Not showing: Thai Friday flash comes first until 9:00 pm.',
    });
    expect(outrankedLine('home-full', null, T, T, ZONE).words).toBe(
      'Home already has 5 slides that come first.',
    );
  });

  it('writes the cards’ meta and next lines', () => {
    expect(
      shownMetaWords(
        { code: 'FREEDELIVERY', effectiveEndsAt: at('2027-01-03T22:30:00Z'), dishes: [] },
        'ANNOUNCEMENT_BAR',
        T,
        ZONE,
      ),
    ).toBe('FREEDELIVERY · until Sun, Jan 3, 2027, 5:30 pm');
    expect(
      shownMetaWords(
        {
          code: null,
          effectiveEndsAt: T,
          dishes: [
            { title: 'Gimbap', available: true },
            { title: 'Kimchi', available: false },
            { title: 'Korean BBQ', available: true },
          ],
        },
        'MENU_TOP',
        T,
        ZONE,
      ),
    ).toBe('2 dishes (Kimchi is sold out today and not shown)');
    expect(
      nextWords(
        'Thai Friday flash',
        at('2026-12-04T23:00:00Z'),
        at('2026-12-05T02:00:00Z'),
        1,
        'ANNOUNCEMENT_BAR',
        T,
        ZONE,
      ),
    ).toBe('Next: Thai Friday flash · today 6:00 pm to 9:00 pm, first in the bar');
  });
});

describe('schedule words', () => {
  it('explains a time that does not exist and one that happens twice', () => {
    const gap = scheduleProblems(
      {
        start: { kind: 'at', date: '2027-03-14', time: '02:30' },
        end: { date: '2027-03-14', time: '09:00' },
      },
      'schedule',
      null,
      T,
      ZONE,
    ).problems[0];
    if (!gap) throw new Error('expected a problem');
    expect(scheduleProblemWords(gap)).toBe(
      "2:30 am doesn't exist on Sun, Mar 14, 2027: clocks go forward from 2:00 am to 3:00 am. Choose 3:00 am or later.",
    );
    const twice = scheduleProblems(
      {
        start: { kind: 'at', date: '2027-11-06', time: '21:00' },
        end: { date: '2027-11-07', time: '01:30' },
      },
      'schedule',
      null,
      T,
      ZONE,
    ).problems[0];
    if (!twice || twice.code !== 'TIME_AMBIGUOUS') throw new Error('expected ambiguous');
    expect(scheduleProblemWords(twice)).toBe('Choose which 1:30 am.');
    expect(twiceWords(twice)).toEqual({
      legend: '1:30 am happens twice on Sun, Nov 7, 2027, when clocks go back. Which one?',
      choices: [
        { fold: 'first', words: 'The first 1:30 am (EDT)' },
        { fold: 'second', words: 'The second 1:30 am (EST)' },
      ],
    });
  });

  it('summarises a window with its real length and a clock change', () => {
    expect(summaryWords(at('2026-12-04T23:00:00Z'), at('2026-12-05T02:00:00Z'), ZONE)).toBe(
      'Fri, Dec 4, 2026, 6:00 pm → 9:00 pm · runs 3 hours',
    );
    expect(summaryWords(at('2027-02-05T16:00:00Z'), at('2027-02-08T02:00:00Z'), ZONE)).toBe(
      'Fri, Feb 5, 2027, 11:00 am → Sun, Feb 7, 9:00 pm · runs 2 days and 10 hours',
    );
    expect(summaryWords(at('2027-03-14T02:00:00Z'), at('2027-03-15T01:00:00Z'), ZONE)).toBe(
      'Sat, Mar 13, 2027, 9:00 pm → Sun, Mar 14, 9:00 pm EDT · runs 23 hours (clocks go forward on Sun, Mar 14)',
    );
    expect(summaryWords(null, null, ZONE)).toBe("No schedule yet. A draft doesn't need one.");
  });

  it('counts at the minute the fields show, so a start made "Now" keeps whole hours', () => {
    expect(summaryWords(at('2026-12-01T16:40:41Z'), at('2026-12-01T19:40:00Z'), ZONE)).toBe(
      'Tue, Dec 1, 2026, 11:40 am → 2:40 pm · runs 3 hours',
    );
  });
});

describe('code warnings (design 2.5)', () => {
  const thai20 = (extra: Partial<{ startsAt: Date; endsAt: Date | null }> = {}) => ({
    code: 'THAI20',
    startsAt: at('2026-12-01T16:40:41Z'),
    endsAt: at('2026-12-01T19:40:00Z'),
    isActive: true,
    ...extra,
  });
  const now = at('2026-12-01T19:20:00Z');

  it('warns only on a real mismatch, at minute precision', () => {
    // Both started "Now" a few seconds apart and end at 2:40 pm.
    expect(
      codeWarningsFor(thai20(), at('2026-12-01T16:40:23Z'), at('2026-12-01T19:40:00Z'), now, ZONE),
    ).toEqual([]);
    expect(
      codeWarningsFor(
        thai20({ endsAt: at('2026-12-01T19:40:59Z') }),
        at('2026-12-01T16:40:23Z'),
        at('2026-12-01T19:40:00Z'),
        now,
        ZONE,
      ),
    ).toEqual([]);
  });

  it('still names a code that outlives the campaign or ends before it', () => {
    expect(
      codeWarningsFor(
        thai20({ endsAt: at('2026-12-01T20:40:00Z') }),
        at('2026-12-01T16:40:23Z'),
        at('2026-12-01T19:40:00Z'),
        now,
        ZONE,
      ),
    ).toEqual(['THAI20 keeps working after this campaign ends, until Tue, Dec 1, 3:40 pm.']);
    expect(
      codeWarningsFor(
        thai20({ endsAt: at('2026-12-01T19:39:00Z') }),
        at('2026-12-01T16:40:23Z'),
        at('2026-12-01T19:40:00Z'),
        now,
        ZONE,
      ),
    ).toEqual(['THAI20 ends Tue, Dec 1, before this campaign. The banner disappears then.']);
  });
});

describe('problems, refusals and notices', () => {
  it('words each problem code for its field', () => {
    expect(
      problemWords('PLACEMENT_FIELD_NOT_ALLOWED', 'picture', { placement: 'ANNOUNCEMENT_BAR' }),
    ).toBe('The announcement bar has no picture. Remove it to save.');
    expect(
      problemWords('DISH_NOT_FOUND', 'button', {
        placement: 'HOME_CAROUSEL',
        href: '/menu/bulgogi-xl',
      }),
    ).toBe("/menu/bulgogi-xl isn't a dish on the menu.");
    expect(
      problemWords('CAMPAIGN_LINK_NOT_SITE_PATH', 'button', {
        placement: 'HOME_CAROUSEL',
        href: '/menu?cuisine=italian',
      }),
    ).toBe("/menu?cuisine=italian isn't a tab on the menu. Choose Korean, Thai or Vietnamese.");
    expect(
      problemWords('CAMPAIGN_LINK_NOT_SITE_PATH', 'button', {
        placement: 'HOME_CAROUSEL',
        href: '/api/auth/sign-out',
      }),
    ).toBe(
      "/api/auth/sign-out isn't a page customers can open. Link to a page on the site, like /menu or /blog.",
    );
    expect(
      problemWords('CAMPAIGN_LINK_NOT_SITE_PATH', 'button', {
        placement: 'HOME_CAROUSEL',
        href: 'https://evil.example',
      }),
    ).toBe('Links must be a page on this site, starting with /. For example /menu?cuisine=thai.');
    expect(problemWords('COUPON_NOT_PUBLIC', 'code', { placement: 'HOME_CAROUSEL' })).toBe(
      "That code can't be used on a campaign. Choose a public code.",
    );
  });

  it('says what changed under a stale form, and the race words', () => {
    expect(
      REFUSALS.stale('Taylor Brooks', at('2026-12-04T22:42:00Z'), ['subtitle', 'dishes'], T, ZONE),
    ).toBe(
      'Taylor Brooks changed this campaign at 5:42 pm (Subtitle, Dishes). Review the change, then save again.',
    );
    expect(REFUSALS.alreadyLive(at('2026-12-04T23:00:00Z'), T, ZONE)).toBe(
      "It went live at 6:00 pm while you were editing. Its start can't change now. Save again to keep your other changes.",
    );
    expect(
      raceWords({ kind: 'paused', actorName: 'Foodz Admin', actorKind: 'staff' }, 'paused'),
    ).toBe('Foodz Admin paused it a moment ago.');
  });

  it('writes the save and pause notices', () => {
    expect(
      savedNotice(
        {
          title: 'Thai Friday flash',
          mode: 'schedule',
          status: 'scheduled',
          startsAt: at('2026-12-04T23:00:00Z'),
          publishedNow: true,
        },
        T,
        ZONE,
      ),
    ).toBe('Thai Friday flash is scheduled for Fri, Dec 4, 6:00 pm.');
    expect(
      savedNotice(
        {
          title: 'Lunar New Year feast',
          mode: 'live-now',
          status: 'live',
          startsAt: T,
          publishedNow: true,
        },
        T,
        ZONE,
      ),
    ).toBe("Lunar New Year feast is live. It's on the site from the next page load.");
    expect(
      pausedNotice('Korean BBQ weekend', false, null, 'KBBQ5', 'content_editor', T, ZONE),
    ).toBe(
      "Korean BBQ weekend is paused. It's off the site. KBBQ5 still works for anyone who has it. Ask an admin to switch the code off.",
    );
    expect(
      pausedNotice('Thai Friday flash', true, at('2026-12-04T23:00:00Z'), null, 'admin', T, ZONE),
    ).toBe("Thai Friday flash is paused. It won't start at 6:00 pm.");
  });
});

describe('history words', () => {
  const base = {
    version: 6,
    actorName: 'Taylor Brooks',
    actorKind: 'staff',
    at: T,
    changedFields: ['subtitle', 'dishes'] as ('subtitle' | 'dishes')[],
    restoredFrom: null,
    duplicatedFromTitle: null,
    data: {},
    current: false,
  };

  it('reads saves, early ends and undos as design 4 has them', () => {
    expect(historyWords({ ...base, kind: 'saved' }, T, ZONE).sentence).toBe(
      'v6 · Taylor Brooks · Subtitle, Dishes',
    );
    expect(
      historyWords(
        {
          ...base,
          kind: 'ended-early',
          at: at('2026-12-04T22:41:00Z'),
          data: { plannedEnd: '2027-01-03T22:30:00.000Z' },
        },
        T,
        ZONE,
      ).sentence,
    ).toBe('Ended early by Taylor Brooks at 5:41 pm (planned end Sun, Jan 3, 2027, 5:30 pm)');
    expect(
      historyWords({ ...base, kind: 'undone', data: { step: 'pause' } }, T, ZONE).sentence,
    ).toBe('Live again (undo of the pause) by Taylor Brooks');
    expect(
      historyWords(
        { ...base, kind: 'order-changed', data: { position: 1, placement: 'ANNOUNCEMENT_BAR' } },
        T,
        ZONE,
      ).sentence,
    ).toBe('Order changed: now first in the bar');
    expect(
      historyWords({ ...base, kind: 'seeded', version: 1, actorKind: 'seed' }, T, ZONE).sentence,
    ).toBe('v1 · Created by the seed');
    // The current version says so once (design 4): a first version keeps how it began.
    expect(
      historyWords(
        { ...base, kind: 'seeded', version: 1, actorKind: 'seed', current: true },
        T,
        ZONE,
      ).sentence,
    ).toBe('v1 · Created by the seed · current');
    // A save names who saved it and what changed, current or not (A110.1, staff acceptance S8).
    expect(
      historyWords(
        {
          ...base,
          kind: 'saved',
          version: 6,
          current: true,
          changedFields: ['subtitle', 'dishes'],
        },
        T,
        ZONE,
      ).sentence,
    ).toBe('v6 · Taylor Brooks · Subtitle, Dishes · current');
  });

  it('reads "on" for another day and "at" for a time today (staff acceptance N6)', () => {
    const facts = { actorName: 'Taylor Brooks', actorKind: 'staff', kind: 'created' };
    expect(versionLineWords(3, { ...facts, at: at('2026-12-01T19:54:00Z') }, T, ZONE)).toBe(
      'v3 · created by Taylor Brooks on Tue, Dec 1, 2:54 pm',
    );
    expect(versionLineWords(3, { ...facts, at: at('2026-12-04T22:12:00Z') }, T, ZONE)).toBe(
      'v3 · created by Taylor Brooks at 5:12 pm',
    );
    expect(
      historyWords(
        { ...base, kind: 'ended-early', at: at('2026-12-01T19:54:00Z'), data: {} },
        T,
        ZONE,
      ).sentence,
    ).toBe('Ended early by Taylor Brooks on Tue, Dec 1, 2:54 pm');
  });

  it('cuts a duplicate’s title to 60 characters', () => {
    expect(Array.from(duplicateTitle('x'.repeat(60)))).toHaveLength(60);
  });
});

describe('the builder header (design 2.2)', () => {
  it('gives a live campaign its end as a date and time after the countdown', () => {
    expect(
      headerStatusWords(
        {
          status: 'live',
          words: 'ends in 30 days',
          spoken: 'Live, ends in 30 days',
          endsAt: at('2027-01-03T22:30:00Z'),
        },
        T,
        ZONE,
      ),
    ).toEqual({
      words: 'ends in 30 days · Sun, Jan 3, 2027, 5:30 pm',
      spoken: 'Live, ends in 30 days, Sun, Jan 3, 2027, 5:30 pm',
    });
  });

  it('keeps the list words for every other status, and a live one with no end', () => {
    const paused = {
      status: 'paused' as const,
      words: 'by Taylor · 5:12 pm',
      spoken: 'Paused by Taylor at 5:12 pm',
    };
    expect(headerStatusWords({ ...paused, endsAt: at('2027-01-03T22:30:00Z') }, T, ZONE)).toEqual({
      words: paused.words,
      spoken: paused.spoken,
    });
    expect(
      headerStatusWords({ status: 'live', words: 'Live', spoken: 'Live', endsAt: null }, T, ZONE),
    ).toEqual({ words: 'Live', spoken: 'Live' });
  });
});

describe('the bar preview (design 2.11)', () => {
  it('tells an editor of a live bar what visitors who closed it see, not the placement note', () => {
    expect(BAR_NOTE_WORDS).toBe("Visitors who closed the bar today won't see this one change.");
  });
});
