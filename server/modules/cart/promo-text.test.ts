import { describe, expect, it } from 'vitest';
import { creditPromoMessage, PROMO_UNAVAILABLE, promoMessage, takenOffMessage } from './promo-text';

const BOSTON = { timeZone: 'America/New_York' };

describe('refusal sentences (S4 table)', () => {
  it('words R1 to R9 as the story does, never saying "invalid"', () => {
    const cases: [string, Parameters<typeof promoMessage>[1], string][] = [
      [
        'NOPE',
        { code: 'notFound', rule: 'R1' },
        "We couldn't find the code NOPE. Check the spelling, or try another code.",
      ],
      [
        'NEXTWEEK',
        // Seeded on Friday 20 November 2026, starting 7 days later (evening in Boston).
        { code: 'notStarted', rule: 'R2', startsAt: '2026-11-27T23:00:00.000Z' },
        'NEXTWEEK starts on Friday, November 27. You can use it from then.',
      ],
      [
        'SUMMER25',
        { code: 'ended', rule: 'R3', endedAt: '2026-10-21T23:00:00.000Z' },
        "SUMMER25 ended on October 21, so it can't be used any more.",
      ],
      ['FIRST100', { code: 'usedUp', rule: 'R4' }, 'Sorry, FIRST100 has run out.'],
      [
        'WELCOME10',
        { code: 'signInRequired', rule: 'R5', perCustomer: 1 },
        "Sign in to use WELCOME10. It's one per customer, so we need to know it's you.",
      ],
      [
        'WELCOME10',
        { code: 'alreadyUsed', rule: 'R6', perCustomer: 1 },
        "You've already used WELCOME10. It's one per customer.",
      ],
      [
        'WELCOME10',
        { code: 'onHold', rule: 'R7', orderNumber: '1042' },
        "WELCOME10 is on hold for your unpaid order 1042. It frees up if you cancel that order, or if it isn't paid within 15 minutes.",
      ],
      [
        'KBBQ5',
        { code: 'notForTheseDishes', rule: 'R8', cuisines: ['KOREAN'] },
        'KBBQ5 is for Korean dishes. Add a Korean dish to use it.',
      ],
      [
        'WELCOME10',
        {
          code: 'minimumNotReached',
          rule: 'R9',
          minSubtotalCents: 1500,
          eligibleCents: 699,
          shortfallCents: 801,
          cuisines: [],
        },
        'WELCOME10 needs a subtotal of $15.00. Add $8.01 more to use it.',
      ],
      [
        'KBBQ5',
        {
          code: 'minimumNotReached',
          rule: 'R9',
          minSubtotalCents: 2500,
          eligibleCents: 699,
          shortfallCents: 1801,
          cuisines: ['KOREAN'],
        },
        'KBBQ5 needs $25.00 of Korean dishes. You have $6.99, so add $18.01 more.',
      ],
    ];
    for (const [code, reason, sentence] of cases) {
      const text = promoMessage(code, reason, BOSTON);
      expect(text).toBe(sentence);
      expect(text.toLowerCase()).not.toContain('invalid');
    }
  });

  it('names several cuisines in plain words', () => {
    expect(
      promoMessage(
        'ASIA5',
        { code: 'notForTheseDishes', rule: 'R8', cuisines: ['THAI', 'VIETNAMESE'] },
        BOSTON,
      ),
    ).toBe('ASIA5 is for Thai and Vietnamese dishes. Add a Thai or Vietnamese dish to use it.');
    expect(promoMessage('TWICE', { code: 'alreadyUsed', rule: 'R6', perCustomer: 2 }, BOSTON)).toBe(
      "You've already used TWICE 2 times. It's 2 per customer.",
    );
  });

  it('passes the limiter’s own wait through, and says when the checker is down', () => {
    expect(
      promoMessage(
        'KBBQ5',
        { code: 'rateLimited', rule: null },
        {
          ...BOSTON,
          rateLimitMessage: 'Too many codes tried. You can try again in 10 minutes.',
        },
      ),
    ).toBe('Too many codes tried. You can try again in 10 minutes.');
    expect(promoMessage('KBBQ5', { code: 'unavailable', rule: null }, BOSTON)).toBe(
      PROMO_UNAVAILABLE,
    );
  });
});

describe("a store credit's refusals (F10 S5.6)", () => {
  const tz = 'America/New_York';
  it('words an expired, used or held credit without its code', () => {
    // Ends at the start of Nov 20 in Boston, so the last day it worked was Nov 19.
    expect(
      creditPromoMessage(
        { code: 'ended', rule: 'R3', endedAt: '2026-11-20T05:00:00.000Z' },
        { cents: 500, usedOnOrder: null },
        tz,
      ),
    ).toBe("Your $5.00 store credit expired on Nov 19, so it can't be used.");
    expect(
      creditPromoMessage({ code: 'usedUp', rule: 'R4' }, { cents: 2567, usedOnOrder: '1052' }, tz),
    ).toBe("You've already used this store credit on order 1052.");
    expect(
      creditPromoMessage(
        { code: 'alreadyUsed', rule: 'R6', perCustomer: 1 },
        { cents: 2567, usedOnOrder: null },
        tz,
      ),
    ).toBe("You've already used this store credit.");
    expect(
      creditPromoMessage(
        { code: 'onHold', rule: 'R7', orderNumber: '1061' },
        { cents: 2567, usedOnOrder: null },
        tz,
      ),
    ).toBe(
      "Your $25.67 store credit is on hold for your unpaid order 1061. It frees up if that order isn't paid within 15 minutes.",
    );
    expect(
      creditPromoMessage({ code: 'notFound', rule: 'R1' }, { cents: 500, usedOnOrder: null }, tz),
    ).toBeNull();
  });
});

describe('F12 sentences at the store clock (§13.2)', () => {
  // T: Fri, Dec 4, 2026, 5:30 pm in Boston.
  const at = { timeZone: 'America/New_York', now: new Date('2026-12-04T22:30:00Z') };

  it('says when a code starts: later today, another day, or a whole day', () => {
    expect(
      promoMessage(
        'THAI20',
        { code: 'notStarted', rule: 'R2', startsAt: '2026-12-04T23:00:00.000Z' },
        at,
      ),
    ).toBe('THAI20 starts at 6:00 pm today. You can use it from then.');
    expect(
      promoMessage(
        'NEXTWEEK',
        { code: 'notStarted', rule: 'R2', startsAt: '2026-12-11T22:30:00.000Z' },
        at,
      ),
    ).toBe('NEXTWEEK starts on Friday, December 11 at 5:30 pm. You can use it from then.');
    expect(
      promoMessage(
        'THAI20',
        { code: 'notStarted', rule: 'R2', startsAt: '2026-12-05T05:00:00.000Z' },
        at,
      ),
    ).toBe('THAI20 starts on Saturday, December 5. You can use it from then.');
  });

  it('says when a code ended: earlier today, another day, or its last whole day', () => {
    const later = { ...at, now: new Date('2026-12-05T03:00:00Z') };
    expect(
      promoMessage(
        'THAI20',
        { code: 'ended', rule: 'R3', endedAt: '2026-12-05T02:00:00.000Z' },
        later,
      ),
    ).toBe("THAI20 ended at 9:00 pm today, so it can't be used any more.");
    expect(
      promoMessage(
        'SUMMER25',
        { code: 'ended', rule: 'R3', endedAt: '2026-11-01T22:00:00.000Z' },
        at,
      ),
    ).toBe("SUMMER25 ended on November 1, so it can't be used any more.");
    const monday = { ...at, now: new Date('2026-12-07T15:00:00Z') };
    expect(
      promoMessage(
        'KBBQ5',
        { code: 'ended', rule: 'R3', endedAt: '2026-12-07T05:00:00.000Z' },
        monday,
      ),
    ).toBe("KBBQ5's last day was Sunday, December 6, so it can't be used any more.");
  });

  it('words a switched-off code, first order only, and the repeated hour', () => {
    expect(promoMessage('PAUSED20', { code: 'switchedOff', rule: 'R1' }, at)).toBe(
      "PAUSED20 isn't available any more, so it can't be used.",
    );
    expect(
      promoMessage(
        'FIRSTBITE',
        { code: 'signInRequired', rule: 'R5', perCustomer: 1, why: 'firstOrder' },
        at,
      ),
    ).toBe("Sign in to use FIRSTBITE. It's for a first order, so we need to know it's you.");
    expect(promoMessage('FIRSTBITE', { code: 'notFirstOrder', rule: 'R10' }, at)).toBe(
      "FIRSTBITE is for a first order, and you've ordered with us before. Try another code.",
    );
    const autumn = { ...at, now: new Date('2027-11-07T05:00:00Z') };
    expect(
      promoMessage(
        'LATE',
        { code: 'notStarted', rule: 'R2', startsAt: '2027-11-07T06:30:00.000Z' },
        autumn,
      ),
    ).toBe('LATE starts at 1:30 am EST today. You can use it from then.');
  });

  it('says a code was taken off, with the new total', () => {
    const later = { ...at, now: new Date('2026-12-05T02:30:00Z') };
    const ended = {
      code: 'ended' as const,
      rule: 'R3' as const,
      endedAt: '2026-12-05T02:00:00.000Z',
    };
    expect(takenOffMessage('THAI20', ended, 5397, later)).toBe(
      "THAI20 ended at 9:00 pm, so it's no longer applied. Your total is now $53.97.",
    );
    expect(
      takenOffMessage('THAI20', ended, 5397, { ...at, now: new Date('2026-12-06T15:00:00Z') }),
    ).toBe(
      "THAI20 ended on Friday, December 4 at 9:00 pm, so it's no longer applied. Your total is now $53.97.",
    );
    const midnight = {
      code: 'ended' as const,
      rule: 'R3' as const,
      endedAt: '2026-12-07T05:00:00.000Z',
    };
    expect(
      takenOffMessage('KBBQ5', midnight, 5397, { ...at, now: new Date('2026-12-07T06:00:00Z') }),
    ).toBe("KBBQ5 ended at midnight, so it's no longer applied. Your total is now $53.97.");
    expect(
      takenOffMessage('KBBQ5', midnight, 5397, { ...at, now: new Date('2026-12-09T15:00:00Z') }),
    ).toBe(
      "KBBQ5's last day was Sunday, December 6, so it's no longer applied. Your total is now $53.97.",
    );
    expect(takenOffMessage('THAI20', { code: 'switchedOff', rule: 'R1' }, 5397, at)).toBe(
      "THAI20 isn't available any more, so we took it off. Your total is now $53.97.",
    );
    expect(takenOffMessage('THAI20', { code: 'usedUp', rule: 'R4' }, 5397, at)).toBe(
      'Sorry, THAI20 has run out, so we took it off. Your total is now $53.97.',
    );
    expect(takenOffMessage('THAI20', { code: 'notFound', rule: 'R1' }, 5397, at)).toBeNull();
  });
});
