import { describe, expect, it } from 'vitest';
import {
  callLine,
  counterWords,
  countName,
  creditLeftoverWords,
  creditSourceWords,
  creditSpoken,
  foodProblems,
  helpRows,
  helpWord,
  limitWords,
  messageFailureWords,
  nextCount,
  pastCreditWords,
  PHOTO_WORDS,
  reportProblem,
  summaryHeading,
  uploadingButtonWords,
} from './help-text';

const facts = {
  offers: [] as never[],
  lateWords: null,
  courierFirstName: 'Luis',
  promisedWords: '7:50 pm',
  phoneDisplay: '(617) 555-0142',
  kitchenOpen: true,
  closesWords: '11 pm',
  opensWords: null,
};

describe('help rows (design 1.4)', () => {
  it('draws only what fits, in order, with the call row last', () => {
    const rows = helpRows({
      ...facts,
      offers: ['courier', 'food', 'never-arrived', 'late', 'call'],
      lateWords: 'Delivered at 8:12 pm, 38 minutes after the latest time we promised (7:34 pm).',
    });
    expect(rows.map((row) => row.title)).toEqual([
      "Something's wrong with my food",
      'My order was late',
      'My order never arrived',
      'Report a problem with the courier',
      'Call Foodz Kitchen',
    ]);
    expect(rows[3]?.line).toBe("Luis won't see your name.");
    expect(rows[4]?.line).toBe('(617) 555-0142 · open until 11 pm');
  });

  it('offers asking to cancel and "it\'s late" while the order is coming', () => {
    const rows = helpRows({ ...facts, offers: ['cancel', 'late-now', 'call'] });
    expect(rows.map((row) => row.line).slice(0, 2)).toEqual([
      "The kitchen has started. We'll check and answer within 5 minutes.",
      'We promised it by 7:50 pm.',
    ]);
  });

  it('says when the kitchen opens while it is closed', () => {
    expect(callLine({ ...facts, kitchenOpen: false, opensWords: '11 am' })).toBe(
      '(617) 555-0142 · opens at 11 am',
    );
  });
});

const dish = (problem: 'other' | 'cold' | null, ticked = true) => ({
  ticked,
  problem,
  count: 1,
  gotInstead: '',
});
const day = () => 'Nov 21';

describe('the food form (design 1.5 to 1.10)', () => {
  const dishes = [
    { orderItemId: 'a', title: 'Gimbap' },
    { orderItemId: 'b', title: 'Pad Thai' },
    { orderItemId: 'c', title: 'Kimchi' },
  ];
  const ids = {
    checkbox: (id: string) => `tick-${id}`,
    problem: (id: string) => `problem-${id}`,
    note: 'note',
  };

  it('asks for at least one dish, pointing at the first checkbox', () => {
    expect(foodProblems({ dishes: {}, note: '' }, dishes, ids)).toEqual([
      { fieldId: 'tick-a', message: 'Tick at least one dish.' },
    ]);
  });

  it('asks for each problem, then one note naming every "something else" dish', () => {
    const problems = foodProblems(
      { dishes: { a: dish(null), b: dish('other'), c: dish('other') }, note: '  ' },
      dishes,
      ids,
    );
    expect(problems.map((problem) => problem.message)).toEqual([
      'Choose what was wrong with Gimbap.',
      'Tell us what was wrong with Pad Thai and Kimchi.',
    ]);
    expect(summaryHeading(problems.length)).toBe('Check 2 things before you send:');
  });

  it('needs no note in the demo', () => {
    expect(foodProblems({ dishes: { b: dish('other') }, note: '' }, dishes, ids, true)).toEqual([]);
  });

  it('names the count after the problem and moves it like an APG spinbutton', () => {
    expect(countName('Gimbap', 'missing')).toBe('Number of Gimbap missing');
    expect(countName('Gimbap', 'damaged')).toBe('Number of Gimbap damaged or spilled');
    expect(countName('Gimbap', null)).toBe('Number of Gimbap with a problem');
    expect(nextCount('ArrowUp', 2, 2)).toBe(2);
    expect(nextCount('ArrowDown', 1, 2)).toBe(1);
    expect(nextCount('ArrowDown', 2, 3)).toBe(1);
    expect(nextCount('Home', 3, 3)).toBe(1);
    expect(nextCount('End', 1, 3)).toBe(3);
    expect(nextCount('Tab', 1, 3)).toBeNull();
  });

  it('counts characters from 90% of the limit', () => {
    expect(counterWords(899, 1000)).toBeNull();
    expect(counterWords(912, 1000)).toBe('912/1,000');
    expect(counterWords(412, 500)).toBe('412/500');
  });

  it('words the send button while photos upload', () => {
    expect(uploadingButtonWords(2, 2)).toBe('Uploading 1 of 2 photos…');
    expect(uploadingButtonWords(1, 2)).toBe('Uploading 2 of 2 photos…');
    expect(uploadingButtonWords(1, 1)).toBe('Uploading 1 of 1 photo…');
  });
});

describe('limits and reports', () => {
  it('carries the real wait', () => {
    expect(limitWords('requests', 3 * 3600, '(617) 555-0142')).toBe(
      "You've sent a lot of requests today. Try again in 3 hours, or call us on (617) 555-0142.",
    );
    expect(limitWords('messages', 40 * 60, '(617) 555-0142')).toBe(
      "You've sent a lot of messages. Try again in 40 minutes.",
    );
  });

  it('asks for at least 10 characters about the courier', () => {
    expect(reportProblem('')).toBe('Tell us what happened.');
    expect(reportProblem('rude')).toBe('Tell us a little more, at least 10 characters.');
    expect(reportProblem('He rode on the sidewalk')).toBeNull();
  });
});

describe('the Orders list word and credits (design 1.15, 1.19)', () => {
  it('words the help chip', () => {
    expect(helpWord({ word: 'refunded', cents: 2353 })).toBe('Refunded $23.53');
    expect(helpWord({ word: 'credit', cents: 2567 })).toBe('Credit $25.67');
    expect(helpWord({ word: 'moreInfo', cents: null })).toBe('More info needed');
    expect(helpWord(null)).toBeNull();
  });

  const credit = {
    id: 'c1',
    cents: 2567,
    sourceOrderNumber: '1042',
    parent: null,
    expiresAt: '2027-11-21T00:00:00Z',
    expiresOnWords: 'Nov 20, 2027',
    hold: null,
  };

  it('words a credit row and its spoken form', () => {
    expect(creditSourceWords(credit)).toBe('From order 1042 · expires Nov 20, 2027');
    expect(creditSourceWords({ ...credit, parent: { cents: 800 } })).toBe(
      'Left from your $8.00 credit · expires Nov 20, 2027',
    );
    expect(creditSpoken(credit)).toBe('$25.67, from order 1042, expires Nov 20, 2027, available');
    expect(creditSpoken({ ...credit, hold: { orderNumber: '1061', freesAt: null } })).toContain(
      'on hold for order 1061',
    );
  });

  it('words past credits', () => {
    const past = {
      id: 'p',
      cents: 500,
      orderNumber: '1052',
      at: '2026-11-21T12:00:00Z',
      removedReasonWords: null,
    };
    expect(pastCreditWords({ ...past, state: 'used' }, day)).toBe('Used on order 1052');
    expect(pastCreditWords({ ...past, state: 'expired' }, day)).toBe('Expired Nov 21');
    expect(
      pastCreditWords({ ...past, state: 'removed', removedReasonWords: 'Given by mistake' }, day),
    ).toBe('Removed by Foodz on Nov 21: Given by mistake');
  });
});

describe('photos (S9.2)', () => {
  it('counts the photos attached, not the next one', () => {
    expect(PHOTO_WORDS.addLabel(0, 3)).toBe('Add photos, 0 of 3');
    expect(PHOTO_WORDS.addLabel(1, 3)).toBe('Add photos, 1 of 3');
    expect(PHOTO_WORDS.addLabel(3, 3)).toBe('Add photos, 3 of 3');
  });
});

describe('store credit at the cart and checkout (S5.4)', () => {
  it('says what is left of a credit bigger than the food', () => {
    expect(creditLeftoverWords(800, 101)).toBe(
      'Your $8.00 credit covers the $6.99 of food. The $1.01 left goes back into your store credit when this order is delivered.',
    );
  });
});

describe("a message that couldn't be sent (frontend gate S1)", () => {
  it("uses the card's own words when the request changed, never the server's", () => {
    expect(
      messageFailureWords({
        code: 'CASE_CHANGED',
        message: 'Morgan Diaz decided this case at 6:52 pm.',
      }),
    ).toBe("Your request changed a moment ago, so this wasn't sent. Check it and try again.");
    expect(messageFailureWords({ code: 'TIMEOUT', message: 'x' })).toMatch(/Check your connection/);
    expect(
      messageFailureWords({
        code: 'INVALID_INPUT',
        message: 'x',
        fieldErrors: { text: ['Too long.'] },
      }),
    ).toBe('Too long.');
  });
});
