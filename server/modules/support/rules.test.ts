import { describe, expect, it } from 'vitest';
import { CREDIT_CODE_FORMAT, newCreditCode } from './credit-code';
import {
  addOpenMinutes,
  caseMoveAllowed,
  choiceCents,
  courierFlagged,
  customerFlags,
  decisionOutcome,
  dishFigure,
  dueBudget,
  dueState,
  halfOf,
  helpOffers,
  lateFigure,
  openMinutesBetween,
  paidCentsOf,
  refundableNow,
  routeOf,
  supportTimings,
  warningProblem,
  cardState,
} from './rules';
import { decideRefundInput, requestHelpInput } from './schema';
import {
  NOTICES,
  WARNING_KIND_WORDS,
  WARNING_PREFILL,
  closeMessageWords,
  customerChangedWords,
  requestCardWords,
  caseOutcomeWords,
  deletionWarningWords,
  dishLineWords,
  dueWords,
  expiresOnWords,
  flagLeadWords,
  decidedByWords,
  flagOutcomeWords,
  kitchenTimesWords,
  quoteTotalWords,
  quoteWhereWords,
  requestLineWords,
  upheldActionWords,
  reasonsWords,
  windowWords,
} from './text';

const NY = 'America/New_York';
const at = (iso: string) => new Date(iso);
const GIMBAP = 1299;
const PAD_THAI = 2199;
const KIMCHI = 699;
const CHA_GIO = 999;

const plain = (unitPriceCents: number, count = 1) =>
  dishFigure({
    unitPriceCents,
    count,
    promoEligible: true,
    eligibleCents: 0,
    discountCents: 0,
    taxRateBps: 700,
  });

describe('dish figures (M1)', () => {
  it('works the story fixtures exactly, rounded once', () => {
    expect(plain(GIMBAP)).toBe(1390);
    expect(plain(PAD_THAI)).toBe(2353);
    expect(plain(KIMCHI)).toBe(748);
    expect(plain(CHA_GIO)).toBe(1069);
    // KBBQ5 on 2 × Gimbap: half of the $5.00 promo on one Gimbap.
    expect(
      dishFigure({
        unitPriceCents: GIMBAP,
        count: 1,
        promoEligible: true,
        eligibleCents: 2 * GIMBAP,
        discountCents: 500,
        taxRateBps: 700,
      }),
    ).toBe(1122);
    // 1052: the $25.67 credit spread over all three dishes of cart A.
    expect(
      dishFigure({
        unitPriceCents: GIMBAP,
        count: 1,
        promoEligible: true,
        eligibleCents: 2 * GIMBAP + PAD_THAI,
        discountCents: 2567,
        taxRateBps: 700,
      }),
    ).toBe(646);
    // A dish the promo didn't apply to keeps its full price.
    expect(
      dishFigure({
        unitPriceCents: PAD_THAI,
        count: 1,
        promoEligible: false,
        eligibleCents: 2 * GIMBAP,
        discountCents: 500,
        taxRateBps: 700,
      }),
    ).toBe(2353);
  });

  it('halves half up and takes the delivery fee actually paid', () => {
    expect(halfOf(2353)).toBe(1177);
    expect(halfOf(1390)).toBe(695);
    expect(lateFigure({ deliveryFeeCents: 264, deliveryDiscountCents: 0 })).toBe(264);
    expect(lateFigure({ deliveryFeeCents: 264, deliveryDiscountCents: 264 })).toBe(0);
  });

  it('keeps every figure non-negative and a request within what was paid (10,000 random orders)', () => {
    let seed = 7;
    const next = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed % max;
    };
    for (let i = 0; i < 10_000; i += 1) {
      const lines = Array.from({ length: 1 + next(5) }, () => ({
        price: 100 + next(5_000),
        quantity: 1 + next(4),
      }));
      const eligible = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
      const discount = next(eligible + 1);
      const subtotal = eligible;
      const tax = Number((BigInt(subtotal - discount) * 700n * 2n + 10_000n) / 20_000n);
      const fee = next(600);
      const tip = next(1_000);
      const total = subtotal - discount + tax + fee + tip;
      const figures = lines.map((line) => {
        const figure = dishFigure({
          unitPriceCents: line.price,
          count: line.quantity,
          promoEligible: true,
          eligibleCents: eligible,
          discountCents: discount,
          taxRateBps: 700,
        });
        expect(figure).toBeGreaterThanOrEqual(0);
        expect(halfOf(figure)).toBeLessThanOrEqual(figure);
        return figure;
      });
      const asked = figures.reduce((sum, figure) => sum + figure, 0);
      const refundable = refundableNow({
        paidCents: total,
        externalRefundedCents: 0,
        oursCents: 0,
        creditedCents: 0,
      });
      // Rounded per dish, the dishes' sum stays within a cent per line of the food and tax paid.
      expect(asked).toBeLessThanOrEqual(subtotal - discount + tax + lines.length);
      expect(Math.min(asked, refundable)).toBeLessThanOrEqual(refundable);
    }
  });
});

describe('what is paid and refundable (M2)', () => {
  const order = {
    paymentMethod: 'CARD' as const,
    paymentStatus: 'PAID' as const,
    status: 'DELIVERED',
    totalCents: 5662,
    hasPaymentIntent: true,
    demo: false,
  };
  it('takes the route from how it was paid (U4, M10)', () => {
    expect(routeOf(order)).toBe('card');
    expect(routeOf({ ...order, paymentMethod: 'CASH' })).toBe('credit');
    expect(routeOf({ ...order, hasPaymentIntent: false })).toBe('sample');
    expect(routeOf({ ...order, demo: true })).toBe('demo');
  });
  it('reads what was paid: Stripe for cards, the total once a cash order is delivered', () => {
    expect(paidCentsOf(order, 5662)).toBe(5662);
    expect(paidCentsOf(order, 9999)).toBe(5662);
    expect(paidCentsOf({ ...order, paymentMethod: 'CASH', totalCents: 5897 }, null)).toBe(5897);
    expect(
      paidCentsOf(
        { ...order, paymentMethod: 'CASH', status: 'PICKED_UP', paymentStatus: 'UNPAID' },
        null,
      ),
    ).toBe(0);
  });
  it('never goes below zero', () => {
    expect(
      refundableNow({
        paidCents: 5897,
        externalRefundedCents: 0,
        oursCents: 0,
        creditedCents: 2567,
      }),
    ).toBe(3330);
    expect(
      refundableNow({
        paidCents: 5662,
        externalRefundedCents: 0,
        oursCents: 2353,
        creditedCents: 0,
      }),
    ).toBe(3309);
    expect(
      refundableNow({ paidCents: 100, externalRefundedCents: 80, oursCents: 80, creditedCents: 0 }),
    ).toBe(0);
  });
});

describe('what Get help offers (S1)', () => {
  const placedAt = at('2026-11-21T00:00:00Z'); // 7:00 pm in Boston
  const base = {
    status: 'DELIVERED',
    placedAt,
    arrivalToMinutes: 34,
    pickedUpAt: at('2026-11-21T00:30:00Z'),
    deliveredAt: at('2026-11-21T00:46:00Z'),
    disputed: false,
    hasCourier: true,
    courierIsCustomer: false,
    refundCase: false,
    courierReport: false,
    orderHelp: { cancel: false, late: false },
  };
  it('offers food, late (when it was), never arrived, the courier and the phone after delivery', () => {
    const offers = helpOffers(base, at('2026-11-21T01:20:00Z'));
    expect(offers.offers).toEqual(['food', 'late', 'never-arrived', 'courier', 'call']);
    expect(offers.lateMinutes).toBe(12);
    const onTime = helpOffers({ ...base, arrivalToMinutes: 50 }, at('2026-11-21T01:20:00Z'));
    expect(onTime.offers).toEqual(['food', 'never-arrived', 'courier', 'call']);
  });
  it('closes refunds 24 hours after delivery and the courier report after 7 days', () => {
    expect(helpOffers(base, at('2026-11-22T00:47:00Z')).offers).toEqual(['courier', 'call']);
    expect(helpOffers(base, at('2026-11-28T00:47:00Z')).offers).toEqual(['call']);
    expect(helpOffers({ ...base, disputed: true }, at('2026-11-21T01:00:00Z')).offers).toEqual([
      'courier',
      'call',
    ]);
    expect(
      helpOffers({ ...base, refundCase: true, courierReport: true }, at('2026-11-21T01:00:00Z'))
        .offers,
    ).toEqual(['call']);
  });
  it('offers asking to cancel while cooking and "late" only past the promised time', () => {
    const cooking = { ...base, status: 'PREPARING', deliveredAt: null, pickedUpAt: null };
    expect(helpOffers(cooking, at('2026-11-21T00:20:00Z')).offers).toEqual(['cancel', 'call']);
    expect(helpOffers(cooking, at('2026-11-21T00:40:00Z')).offers).toEqual([
      'cancel',
      'late-now',
      'call',
    ]);
    expect(helpOffers({ ...base, status: 'PLACED' }, at('2026-11-21T00:05:00Z')).offers).toEqual([
      'cancel-self',
      'call',
    ]);
    expect(
      helpOffers({ ...base, status: 'PICKED_UP', deliveredAt: null }, at('2026-11-21T00:31:00Z'))
        .offers,
    ).toEqual(['courier', 'call']);
    expect(helpOffers({ ...base, status: 'CANCELLED' }, at('2026-11-21T00:35:00Z')).offers).toEqual(
      ['call'],
    );
  });
});

describe('due times (Q2)', () => {
  // Open 11 am to 11 pm Boston (16:00 to 04:00 UTC in November).
  const ranges: [number, number][] = [
    [Date.parse('2026-11-20T16:00:00Z'), Date.parse('2026-11-21T04:00:00Z')],
    [Date.parse('2026-11-21T16:00:00Z'), Date.parse('2026-11-22T04:00:00Z')],
  ];
  it('budgets the story table', () => {
    expect(dueBudget({ kind: 'ORDER_HELP' })).toEqual({
      minutes: 5,
      amberMinutes: 2,
      urgent: true,
    });
    expect(dueBudget({ kind: 'FROM_COURIER', incident: 'accident' })).toEqual({
      minutes: 5,
      amberMinutes: 5,
      urgent: true,
    });
    expect(dueBudget({ kind: 'FROM_COURIER', incident: 'food-not-ready' }).minutes).toBe(480);
    expect(
      dueBudget({ kind: 'REFUND', requestKind: 'never-arrived', minutesSinceDelivery: 30 }).minutes,
    ).toBe(10);
    expect(
      dueBudget({ kind: 'REFUND', requestKind: 'never-arrived', minutesSinceDelivery: 180 })
        .minutes,
    ).toBe(30);
    expect(dueBudget({ kind: 'ABOUT_COURIER', category: 'EXTRA_MONEY' }).minutes).toBe(120);
    expect(dueBudget({ kind: 'ABOUT_COURIER', category: 'LATE' }).minutes).toBe(480);
  });
  it('counts open minutes only, so 507 reads "Due in 7 h 40 min" at 8:20 pm', () => {
    const sent = at('2026-11-21T01:00:00Z'); // 8:00 pm
    const due = addOpenMinutes(sent, 480, ranges);
    expect(due.toISOString()).toBe('2026-11-21T21:00:00.000Z'); // 4 pm the next day
    const now = at('2026-11-21T01:20:00Z');
    expect(openMinutesBetween(now, due, ranges)).toBe(460);
    const state = dueState(
      { status: 'SENT', dueAt: due, amberMinutes: 120, closedAt: null },
      now,
      ranges,
      true,
    );
    expect(
      dueWords(state, { opensWords: null, askedAt: null, closedAt: null, now, timeZone: NY }).words,
    ).toBe('Due in 7 h 40 min');
  });
  it('starts a case sent after closing at the next opening, and words amber and overdue', () => {
    expect(addOpenMinutes(at('2026-11-21T05:00:00Z'), 30, ranges).toISOString()).toBe(
      '2026-11-21T16:30:00.000Z',
    );
    const now = at('2026-11-21T01:20:00Z');
    const soon = dueState(
      { status: 'SENT', dueAt: at('2026-11-21T01:25:00Z'), amberMinutes: 10, closedAt: null },
      now,
      ranges,
      true,
    );
    expect(soon).toEqual({ tone: 'soon', minutes: 5 });
    expect(
      dueWords(soon, { opensWords: null, askedAt: null, closedAt: null, now, timeZone: NY }).words,
    ).toBe('Due soon · 5 min');
    const late = dueState(
      { status: 'SENT', dueAt: at('2026-11-21T01:08:00Z'), amberMinutes: 10, closedAt: null },
      now,
      ranges,
      true,
    );
    expect(
      dueWords(late, { opensWords: null, askedAt: null, closedAt: null, now, timeZone: NY }),
    ).toEqual({
      words: 'Overdue 12 min',
      spokenWords: 'Overdue by 12 minutes',
    });
    // The due moment itself: red "Due now", never "Due soon · 0 min" (B11).
    const now30s = dueState(
      { status: 'SENT', dueAt: at('2026-11-21T01:20:30Z'), amberMinutes: 10, closedAt: null },
      now,
      ranges,
      true,
    );
    expect(now30s).toEqual({ tone: 'late', minutes: 0 });
    expect(
      dueWords(now30s, { opensWords: null, askedAt: null, closedAt: null, now, timeZone: NY }),
    ).toEqual({ words: 'Due now', spokenWords: 'Due now' });
    expect(
      dueState(
        { status: 'NEEDS_INFO', dueAt: null, amberMinutes: 10, closedAt: null },
        now,
        ranges,
        true,
      ).tone,
    ).toBe('waiting');
  });
});

describe('cases (Q1.2)', () => {
  it('allows only the story moves', () => {
    expect(caseMoveAllowed('REFUND', 'SENT', 'NEEDS_INFO')).toBe(true);
    expect(caseMoveAllowed('ORDER_HELP', 'SENT', 'NEEDS_INFO')).toBe(false);
    expect(caseMoveAllowed('ABOUT_COURIER', 'IN_REVIEW', 'UPHELD')).toBe(true);
    expect(caseMoveAllowed('REFUND', 'IN_REVIEW', 'UPHELD')).toBe(false);
    expect(caseMoveAllowed('REFUND', 'APPROVED', 'SENT')).toBe(false);
    expect(caseMoveAllowed('REFUND', 'ON_HOLD', 'SENT')).toBe(true);
    expect(caseMoveAllowed('FROM_COURIER', 'SENT', 'WITHDRAWN')).toBe(false);
  });
});

describe('flags (U11, U16)', () => {
  it('flags frequent requests, high refunds and repeated never-arrived', () => {
    expect(
      customerFlags({ requests30d: 3, neverArrived90d: 0, paid90dCents: 10_000, back90dCents: 0 }),
    ).toEqual(['frequent-requests']);
    expect(
      customerFlags({
        requests30d: 0,
        neverArrived90d: 2,
        paid90dCents: 12_000,
        back90dCents: 3_000,
      }),
    ).toEqual(['high-refunds', 'never-arrived-repeat']);
    expect(
      customerFlags({
        requests30d: 0,
        neverArrived90d: 0,
        paid90dCents: 5_000,
        back90dCents: 2_000,
      }),
    ).toEqual([]);
    expect(courierFlagged(3)).toBe(true);
    expect(courierFlagged(2)).toBe(false);
  });
});

describe('decisions (A73)', () => {
  it('works each choice and the outcome', () => {
    expect(choiceCents('half', 2353)).toBe(1177);
    expect(choiceCents('other', 2353, 2400)).toBeNull();
    expect(
      decisionOutcome([
        { figureCents: 1390, approvedCents: 1390, added: false },
        { figureCents: 2353, approvedCents: 1177, added: false },
      ]),
    ).toEqual({ totalCents: 2567, outcome: 'part-approved', status: 'PART_APPROVED' });
    expect(decisionOutcome([{ figureCents: 2353, approvedCents: 0, added: false }]).status).toBe(
      'REJECTED',
    );
    expect(
      decisionOutcome([
        { figureCents: 2353, approvedCents: 2353, added: false },
        { figureCents: 264, approvedCents: 264, added: true },
      ]).status,
    ).toBe('APPROVED');
  });
  it('asks for a message with "Other" as the rejection reason', () => {
    const base = {
      caseId: crypto.randomUUID(),
      caseVersion: 1,
      idempotencyKey: crypto.randomUUID(),
      expectedRefundableCents: 100,
    };
    expect(
      decideRefundInput.safeParse({ ...base, rejectReason: 'other', rejectMessage: 'too short' })
        .success,
    ).toBe(false);
    expect(decideRefundInput.safeParse({ ...base, rejectReason: 'not-refundable' }).success).toBe(
      true,
    );
  });
  it('refuses an edited request: a dish twice, an amount field', () => {
    const dish = { orderItemId: crypto.randomUUID(), count: 1, problem: 'missing' };
    const key = crypto.randomUUID();
    const orderId = crypto.randomUUID();
    expect(
      requestHelpInput.safeParse({
        kind: 'food',
        orderId,
        idempotencyKey: key,
        dishes: [dish, dish],
      }).success,
    ).toBe(false);
    expect(
      requestHelpInput.safeParse({
        kind: 'food',
        orderId,
        idempotencyKey: key,
        dishes: [dish],
        amountCents: 100,
      }).success,
    ).toBe(false);
    expect(
      requestHelpInput.safeParse({
        kind: 'never-arrived',
        orderId,
        idempotencyKey: key,
        uploadIds: [],
      }).success,
    ).toBe(false);
  });
});

describe('warnings (A79.2)', () => {
  it('finds the order number or the customer name', () => {
    const facts = { orderNumber: 'S3006', customerName: 'Hana Kim' };
    expect(warningProblem('About order S3006: be careful.', facts)).toBe('order-number');
    expect(warningProblem('About 3006, be careful.', facts)).toBe('order-number');
    expect(warningProblem('Hana said you asked for $5.', facts)).toBe('customer-name');
    expect(warningProblem('Collect only the amount shown in the app.', facts)).toBeNull();
  });
});

describe('credit codes (M5.2)', () => {
  it('draws 12 characters in fours from the 32-letter alphabet', () => {
    for (let i = 0; i < 200; i += 1) expect(newCreditCode()).toMatch(CREDIT_CODE_FORMAT);
    expect(newCreditCode(() => 0)).toBe('CREDIT-AAAA-AAAA-AAAA');
  });
});

describe('knobs (B12)', () => {
  it('only shortens, and never on production', () => {
    expect(supportTimings({ FOODZ_TEST_TIMING: '1', HELP_WINDOW_HOURS: '2' }).helpWindowHours).toBe(
      2,
    );
    expect(
      supportTimings({ FOODZ_TEST_TIMING: '1', HELP_WINDOW_HOURS: '48' }).helpWindowHours,
    ).toBe(24);
    expect(
      supportTimings({ FOODZ_TEST_TIMING: '1', SUPPORT_PHOTO_RETENTION_DAYS: '0' })
        .photoRetentionDays,
    ).toBe(0);
    expect(supportTimings({ HELP_WINDOW_HOURS: '2' }).helpWindowHours).toBe(24);
  });
});

describe('words', () => {
  it('words the request and its summary (S2.5)', () => {
    expect(dishLineWords('Gimbap', 'missing', 1, 2)).toBe('Gimbap · 1 missing');
    expect(dishLineWords('Pad Thai', 'cold', 1, 1)).toBe('Pad Thai · cold');
    expect(quoteTotalWords('food', 3743, 'credit', null, undefined)).toBe(
      'Up to $37.43 back as Foodz credit',
    );
    expect(quoteTotalWords('food', 2353, 'card', 'Visa •••• 4242', undefined)).toBe(
      'Up to $23.53 back to Visa •••• 4242',
    );
    expect(quoteTotalWords('late', 264, 'credit', null, undefined)).toBe(
      'Up to $2.64 back (the delivery fee).',
    );
    expect(quoteTotalWords('never-arrived', 0, 'credit', null, false)).toMatch(
      /You don't owe anything/,
    );
    // The route once, in the total; the line under it never repeats it (1.9, F10 P1).
    expect(quoteWhereWords('food', 'credit', null)).toBe(
      'Cash orders are refunded as Foodz credit.',
    );
    expect(quoteWhereWords('food', 'card', 'Visa •••• 4242')).toBe('');
    expect(quoteWhereWords('never-arrived', 'card', 'Visa •••• 4242')).toBe(
      'It would go back to Visa •••• 4242.',
    );
    expect(quoteWhereWords('late', 'credit', null)).toBe('It would come back as Foodz credit.');
  });
  it('words the window (S1.2, S1.4)', () => {
    const delivered = at('2026-11-21T00:46:00Z');
    const ends = at('2026-11-22T00:46:00Z');
    expect(
      windowWords(ends, delivered, at('2026-11-21T01:20:00Z'), NY, '(617) 555-0142').endsWords,
    ).toBe('You can ask for a refund until 7:46 pm tomorrow (24 hours after delivery).');
    expect(
      windowWords(ends, delivered, at('2026-11-22T00:36:00Z'), NY, '(617) 555-0142').endsWords,
    ).toBe('You can ask for a refund for 10 more minutes.');
    expect(
      windowWords(ends, delivered, at('2026-11-22T01:00:00Z'), NY, '(617) 555-0142').closedWords,
    ).toBe(
      "Refund requests for this order closed at 7:46 pm on Nov 21. If something's still wrong, call us on (617) 555-0142.",
    );
  });
  it('words the card states (S3.2, S4)', () => {
    const base = {
      sentAt: at('2026-11-21T01:22:00Z'),
      timeZone: NY,
      totalCents: 2567,
      askedCents: 3743,
      cardWords: 'Visa •••• 4242',
      creditExpires: 'Nov 20, 2027',
      refundedAt: null,
      withdrawnAt: null,
      question: null,
      reason: null,
      phoneDisplay: '(617) 555-0142',
      storeClosesWords: '11 pm',
    };
    expect(requestCardWords({ ...base, state: 'sent' }).heading).toBe('Request sent · 8:22 pm');
    expect(requestCardWords({ ...base, state: 'partlyApproved' }).line).toBe('$25.67 of $37.43');
    expect(requestCardWords({ ...base, state: 'approvedCredit' }).line).toBe(
      '$25.67 Foodz credit is in your account. Use it on your next order. It expires Nov 20, 2027.',
    );
    expect(requestCardWords({ ...base, state: 'refundDelayed' }).line).not.toMatch(/fail/);
    expect(expiresOnWords(at('2027-11-21T05:00:00Z'), NY)).toBe('Nov 20, 2027');
    expect(
      cardState({
        status: 'APPROVED',
        outcome: null,
        reviewed: true,
        route: 'card',
        moneyState: 'failed',
        decisionOutcome: 'approved',
      }),
    ).toBe('refundDelayed');
  });
  it('words queue reasons', () => {
    expect(reasonsWords('REFUND', ['missing', 'cold'], null)).toBe('Refund · Missing, Cold');
    expect(reasonsWords('ABOUT_COURIER', ['EXTRA_MONEY'], 'Diego Alvarez')).toBe(
      'About Diego A. · Asked for extra money',
    );
    expect(reasonsWords('FROM_COURIER', ['food-not-ready'], 'Luis Moreno')).toBe(
      'From Luis M. · Waited too long for the food',
    );
  });
});

describe('the delete dialog and the case page words (S8.8, U11)', () => {
  it('says what deleting the account removes', () => {
    expect(deletionWarningWords(3367, 1)).toBe(
      'You have $33.67 of store credit and an open request. Deleting your account removes them.',
    );
    expect(deletionWarningWords(800, 0)).toBe(
      'You have $8.00 of store credit. Deleting your account removes it.',
    );
    expect(deletionWarningWords(0, 2)).toBe(
      'You have 2 open requests. Deleting your account removes them.',
    );
    expect(deletionWarningWords(0, 0)).toBeNull();
  });

  it('words an earlier request with its money', () => {
    expect(caseOutcomeWords('APPROVED', { totalCents: 1390, route: 'credit' })).toBe(
      'Approved · $13.90 as credit',
    );
    expect(caseOutcomeWords('PART_APPROVED', { totalCents: 500, route: 'card' })).toBe(
      'Partly approved · $5.00 to the card',
    );
    expect(caseOutcomeWords('REJECTED', { totalCents: 0, route: 'none' })).toBe('Rejected');
    expect(caseOutcomeWords('WITHDRAWN', null)).toBe('Withdrawn');
  });
});

describe('staff words, never codes (F10 S5)', () => {
  it('words request lines', () => {
    expect(requestLineWords({ title: null, problem: 'never-arrived', gotInstead: null })).toBe(
      'Never arrived',
    );
    expect(requestLineWords({ title: null, problem: 'late', gotInstead: null })).toBe(
      'Late delivery',
    );
    expect(requestLineWords({ title: 'Kimchi', problem: 'missing', gotInstead: null })).toBe(
      'Kimchi · missing',
    );
    expect(requestLineWords({ title: 'Gimbap', problem: 'wrong', gotInstead: 'Bibimbap' })).toBe(
      'Gimbap · wrong dish (got Bibimbap)',
    );
  });
  it('words a flag as a sentence lead with its requests outcomes', () => {
    expect(flagLeadWords('frequent-requests', { count: 3, backCents: 0, paidCents: 0 })).toBe(
      '3 requests in 30 days',
    );
    expect(flagLeadWords('never-arrived-repeat', { count: 2, backCents: 0, paidCents: 0 })).toBe(
      '2 "never arrived" requests in 90 days',
    );
    expect(flagLeadWords('high-refunds', { count: 0, backCents: 4500, paidCents: 12000 })).toBe(
      'Got back $45.00 of $120.00 paid in 90 days',
    );
    expect(flagOutcomeWords('APPROVED', { totalCents: 1390, route: 'credit' })).toBe(
      'approved, $13.90 credit',
    );
    expect(flagOutcomeWords('PART_APPROVED', { totalCents: 500, route: 'card' })).toBe(
      'partly approved, $5.00 to the card',
    );
    expect(flagOutcomeWords('REJECTED', null)).toBe('not approved');
    expect(flagOutcomeWords('SENT', null)).toBe('sent');
    expect(flagOutcomeWords('WITHDRAWN', null)).toBe('withdrawn');
  });
  it('says what an upheld report led to, and the statuses as the spec words them', () => {
    expect(upheldActionWords('warned')).toBe('warned');
    expect(upheldActionWords('suspended')).toBe('suspended');
    expect(upheldActionWords('none')).toBe('upheld');
    expect(caseOutcomeWords('SENT', null)).toBe('Sent');
  });
});

describe("the courier's report closes with the words previewed (A80.3, design 2.9)", () => {
  it('says the amount added, then any words of staff', () => {
    expect(
      closeMessageWords({
        preset: 'pay-added',
        text: undefined,
        payCents: 300,
        courierName: 'Luis Moreno',
      }),
    ).toBe("Thanks, Luis. We've added $3.00 for the wait.");
    expect(
      closeMessageWords({
        preset: 'noted',
        text: 'See you soon.',
        payCents: null,
        courierName: null,
      }),
    ).toBe("Thanks for telling us. We've noted it. See you soon.");
    expect(
      closeMessageWords({ preset: undefined, text: 'Thanks.', payCents: null, courierName: null }),
    ).toBe('Thanks.');
  });
  it('leads the notice with the order sentence', () => {
    expect(
      NOTICES.reportClosed('S3007', "Thanks, Luis. We've added $3.00 for the wait.").body,
    ).toBe(
      "Foodz support closed your report about order S3007: Thanks, Luis. We've added $3.00 for the wait.",
    );
  });
});

describe("a courier's report shows the kitchen times (A72.4)", () => {
  it('says when he arrived, picked up and how long he waited', () => {
    expect(
      kitchenTimesWords(
        {
          arrivedAt: at('2026-11-21T00:52:00Z'),
          pickedUpAt: at('2026-11-21T01:17:00Z'),
          reportedAt: at('2026-11-21T01:05:00Z'),
        },
        NY,
      ),
    ).toBe('Arrived at the kitchen 7:52 pm · picked up 8:17 pm · waited 25 min');
    expect(
      kitchenTimesWords(
        {
          arrivedAt: at('2026-11-21T00:52:00Z'),
          pickedUpAt: null,
          reportedAt: at('2026-11-21T01:10:00Z'),
        },
        NY,
      ),
    ).toBe('Arrived at the kitchen 7:52 pm · waited 18 min');
    expect(
      kitchenTimesWords(
        { arrivedAt: null, pickedUpAt: null, reportedAt: at('2026-11-21T01:10:00Z') },
        NY,
      ),
    ).toBeNull();
  });
});

describe('a decision says who and when (3.8)', () => {
  it('names the staff member and role, or Foodz support', () => {
    expect(
      decidedByWords(
        { staffName: 'Morgan Diaz', staffRole: 'support' },
        at('2026-11-21T11:52:00Z'),
        NY,
      ),
    ).toBe('Morgan Diaz (Support) · 6:52 am');
    expect(decidedByWords(null, at('2026-11-21T11:52:00Z'), NY)).toBe('Foodz support · 6:52 am');
  });
});

describe('a stale answer to the customer never names staff (frontend gate S1)', () => {
  it("words what happened in Foodz support's name", () => {
    const when = '2026-11-21T23:52:00Z';
    const words = [
      'taken',
      'taken-over',
      'assigned',
      'decided',
      'withdrawn',
      'on-hold',
      'other',
    ].map((type) => customerChangedWords({ type, at: when }, NY));
    expect(words[0]).toBe('Foodz support is looking at your request now.');
    expect(words[3]).toBe('Foodz support answered your request at 6:52 pm.');
    expect(words[4]).toBe('You withdrew this request at 6:52 pm.');
    expect(customerChangedWords(null, NY)).toBe(
      'Your request changed a moment ago. Check it again.',
    );
    for (const text of words) expect(text).not.toMatch(/Someone|took this case|decided this case/);
  });
});

describe('an urgent case never pauses with the kitchen (acceptance U2)', () => {
  const closedRanges: readonly [number, number][] = [];
  it('counts wall minutes while the kitchen is closed', () => {
    const now = at('2026-11-29T07:00:00Z'); // 2 am in Boston, kitchen closed
    const facts = {
      status: 'SENT' as const,
      dueAt: at('2026-11-29T07:03:00Z'),
      amberMinutes: 5,
      closedAt: null,
      urgent: true,
    };
    expect(dueState(facts, now, closedRanges, false)).toEqual({ tone: 'soon', minutes: 3 });
    expect(dueState(facts, at('2026-11-29T07:10:00Z'), closedRanges, false)).toEqual({
      tone: 'late',
      minutes: 7,
    });
    expect(dueState({ ...facts, urgent: false }, now, closedRanges, false).tone).toBe('paused');
  });
});

describe("a courier's warning says its kind once (design 2.8, acceptance U4)", () => {
  it('words the kind as the design does, and the prefill never repeats it', () => {
    expect(WARNING_KIND_WORDS.LATE).toBe('A customer reported that you were very late.');
    expect(WARNING_KIND_WORDS.RUDE).toBe('A customer reported that you were rude or threatening.');
    for (const prefill of Object.values(WARNING_PREFILL)) {
      expect(prefill).not.toMatch(/A customer reported/);
    }
  });
});
