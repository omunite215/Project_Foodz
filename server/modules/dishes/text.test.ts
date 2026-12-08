import { describe, expect, it } from 'vitest';
import { maskName } from '@/server/modules/promotions/words';
import {
  actorWords,
  addressFreeWords,
  dishCountWords,
  fieldsWords,
  fixWords,
  flavorCartsWords,
  headerLine,
  hiddenNotice,
  hiddenWords,
  historyWords,
  IMPACT_WORDS,
  inCampaignWords,
  MENU_FULL_WORDS,
  missingWords,
  newCreditFlag,
  oldSoldOutFlag,
  orderSoldOutWords,
  openCartsWords,
  orderedWords,
  orderSavedNotice,
  otherTabWords,
  photoMadeWords,
  photoNumberOf,
  positionWords,
  priceCheckWords,
  priceMovedWords,
  problemWords,
  putBackNotice,
  savedDetails,
  savedNotice,
  soldOutWords,
  staleOrderWords,
  staleVersionWords,
  stateRefusalWords,
  stateSpoken,
  STATE_WORDS,
  undoLabel,
  undoneNotice,
  undoRefusalWords,
  unpaidMovedWords,
  wasOrderedWords,
} from './text';

const ZONE = 'America/New_York';
// Friday 2026-12-11, 5:20 pm in New York.
const NOW = new Date('2026-12-11T22:20:00Z');
const TODAY_610PM = new Date('2026-12-11T23:10:00Z'); // later today; only its clock matters
const TODAY_512PM = new Date('2026-12-11T22:12:00Z');
const MON_DEC_7 = new Date('2026-12-07T19:00:00Z');
const SAT_OCT_31 = new Date('2026-10-31T16:00:00Z');

const refused = (field: string, why: string) =>
  problemWords({ field, code: 'FIELD_NOT_ALLOWED', why });

describe('people', () => {
  it('names the kitchen with its role, office staff alone, the seed and the system', () => {
    expect(actorWords({ kind: 'staff', name: 'Alex Kim', role: 'kitchen' })).toBe(
      'Alex Kim (Kitchen)',
    );
    expect(actorWords({ kind: 'staff', name: 'Taylor Brooks', role: 'content_editor' })).toBe(
      'Taylor Brooks',
    );
    expect(actorWords({ kind: 'seed', name: null, role: 'seed' })).toBe('the seed');
    expect(actorWords({ kind: 'system', name: null, role: 'system' })).toBe('Foodz (automatic)');
  });

  it('keeps a masked name masked', () => {
    expect(actorWords({ kind: 'staff', name: maskName('Alex Kim'), role: 'kitchen' })).toBe(
      'A••• (Kitchen)',
    );
  });
});

describe('states', () => {
  it('words each state', () => {
    expect(STATE_WORDS).toEqual({
      on: 'On the menu',
      hidden: 'Hidden',
      draft: 'Draft · never on the menu',
    });
  });

  it('words a sold-out mark from today', () => {
    const facts = {
      since: TODAY_610PM,
      byName: 'Alex Kim',
      byRole: 'kitchen',
      beforeToday: false,
      days: 0,
    };
    expect(soldOutWords(facts, ZONE, NOW)).toEqual({
      words: 'Sold out since 6:10 pm · Alex Kim (Kitchen)',
      spoken: 'Sold out since 6:10 pm, by Alex Kim, Kitchen.',
    });
  });

  it('words a sold-out mark from before today, with its days', () => {
    const facts = {
      since: MON_DEC_7,
      byName: 'Alex Kim',
      byRole: 'kitchen',
      beforeToday: true,
      days: 4,
    };
    expect(soldOutWords(facts, ZONE, NOW).words).toBe(
      'Sold out since Mon, Dec 7 (4 days) · Alex Kim (Kitchen)',
    );
  });

  it('masks the kitchen for the demo admin', () => {
    const facts = {
      since: TODAY_610PM,
      byName: 'A•••',
      byRole: 'kitchen',
      beforeToday: false,
      days: 0,
    };
    expect(soldOutWords(facts, ZONE, NOW).words).toBe('Sold out since 6:10 pm · A••• (Kitchen)');
  });

  it('words a mark with no time or no one', () => {
    expect(
      soldOutWords(
        { since: null, byName: null, byRole: null, beforeToday: true, days: 0 },
        ZONE,
        NOW,
      ),
    ).toEqual({ words: 'Sold out', spoken: 'Sold out.' });
  });

  it('words the hidden line, masked or not', () => {
    expect(
      hiddenWords({ since: SAT_OCT_31, byName: 'Foodz Admin', reason: 'Out of season' }, ZONE, NOW),
    ).toBe('Hidden since Sat, Oct 31 · Foodz Admin · Out of season');
    expect(hiddenWords({ since: SAT_OCT_31, byName: 'F•••', reason: null }, ZONE, NOW)).toBe(
      'Hidden since Sat, Oct 31 · F•••',
    );
  });

  it('speaks each state as one phrase', () => {
    const soldOut = {
      since: TODAY_610PM,
      byName: 'Alex Kim',
      byRole: 'kitchen',
      beforeToday: false,
      days: 0,
    };
    expect(stateSpoken('on', soldOut, null, ZONE, NOW)).toBe(
      'On the menu. Sold out since 6:10 pm, by Alex Kim, Kitchen.',
    );
    expect(
      stateSpoken(
        'hidden',
        null,
        { since: SAT_OCT_31, byName: 'Foodz Admin', reason: 'Out of season' },
        ZONE,
        NOW,
      ),
    ).toBe('Hidden since Saturday, October 31, by Foodz Admin. Reason: Out of season.');
    expect(stateSpoken('draft', null, null, ZONE, NOW)).toBe('Draft, never on the menu.');
  });
});

describe('flags', () => {
  it('words a new photo without a credit', () => {
    expect(newCreditFlag(2, 'Japchae')).toEqual({
      kind: 'creditMissingNew',
      short: 'Credit missing',
      words: 'Credit missing: photo 2 needs a credit before Japchae goes on the menu.',
    });
  });

  it('words an old sold-out mark', () => {
    expect(oldSoldOutFlag(MON_DEC_7, 4, ZONE, NOW)).toEqual({
      kind: 'oldSoldOut',
      short: 'Sold out 4 days',
      words: 'Sold out since Mon, Dec 7 (4 days)',
    });
    expect(oldSoldOutFlag(null, 0, ZONE, NOW).short).toBe('Sold out since before today');
  });
});

describe('the list and the editor', () => {
  it('words places, counts and orders', () => {
    expect(positionWords(3, 'KOREAN')).toBe('3rd in Korean');
    expect(dishCountWords(0)).toBe('No dishes');
    expect(dishCountWords(1)).toBe('1 dish');
    expect(dishCountWords(24)).toBe('24 dishes');
    expect(orderedWords(0)).toBe('Never ordered');
    expect(orderedWords(1284)).toBe('Ordered 1,284 times');
  });

  it('words the header line of a dish on the menu and of a seeded one', () => {
    expect(
      headerLine(
        {
          slug: 'japchae',
          onMenu: true,
          version: 4,
          createdBy: 'the seed',
          editedBy: 'Taylor Brooks',
          editedAt: TODAY_512PM,
        },
        ZONE,
        NOW,
      ),
    ).toBe('/menu/japchae · v4 · edited by Taylor Brooks at 5:12 pm');
    expect(
      headerLine(
        {
          slug: 'kimchi',
          onMenu: false,
          version: 1,
          createdBy: 'the seed',
          editedBy: 'the seed',
          editedAt: MON_DEC_7,
        },
        ZONE,
        NOW,
      ),
    ).toBe('v1 · created by the seed');
  });

  it('words a free address and a sold-out dish in the menu order', () => {
    expect(addressFreeWords('japchae')).toBe('/menu/japchae is free.');
    expect(orderSoldOutWords(TODAY_512PM, false, ZONE, NOW)).toBe(
      'Sold out today · customers see it last',
    );
    expect(orderSoldOutWords(MON_DEC_7, true, ZONE, NOW)).toBe(
      'Sold out since Mon, Dec 7 · customers see it last',
    );
    expect(orderSoldOutWords(null, true, ZONE, NOW)).toBe(
      'Sold out since before today · customers see it last',
    );
  });

  it('points to the matches in another tab', () => {
    expect(otherTabWords('on', 'mango', { tab: 'hidden', count: 1 })).toBe(
      'No dish on the menu matches "mango". 1 hidden dish does.',
    );
    expect(otherTabWords('drafts', 'kim', { tab: 'on', count: 2 })).toBe(
      'No draft matches "kim". 2 dishes on the menu do.',
    );
  });

  it('words how a photo was made', () => {
    expect(
      photoMadeWords('cutout', 'Taylor Brooks', new Date('2026-12-11T21:48:00Z'), ZONE, NOW),
    ).toBe('Cut-out · added by Taylor Brooks · 4:48 pm');
    expect(photoMadeWords('circle', 'T•••', new Date('2026-12-11T21:48:00Z'), ZONE, NOW)).toBe(
      'Cropped to a circle · added by T••• · 4:48 pm',
    );
    expect(photoMadeWords('seeded', null, MON_DEC_7, ZONE, NOW)).toBe(
      'From the original design file',
    );
    // The seed's credited photos are cut-outs of openly licensed originals.
    expect(photoMadeWords('seeded', null, MON_DEC_7, ZONE, NOW, { credited: true })).toBe(
      'Cut-out · added by the seed',
    );
  });
});

describe('problems', () => {
  it('reads the photo a field names', () => {
    expect(photoNumberOf('photos.1.credit.license')).toBe(2);
    expect(photoNumberOf('photos.0')).toBe(1);
    expect(photoNumberOf('title')).toBeNull();
  });

  it('words a name taken by each kind of dish', () => {
    expect(
      problemWords({
        field: 'title',
        code: 'NAME_TAKEN',
        holder: { title: 'Phở Bò', state: 'on', cuisine: 'VIETNAMESE' },
      }),
    ).toBe('Phở Bò is already on the menu (Vietnamese).');
    expect(
      problemWords({
        field: 'title',
        code: 'NAME_TAKEN',
        holder: { title: 'Mango Sticky Rice', state: 'hidden', cuisine: 'THAI' },
      }),
    ).toBe('Mango Sticky Rice is already a dish (hidden). Put it back instead?');
    expect(
      problemWords({
        field: 'title',
        code: 'NAME_TAKEN',
        holder: { title: 'Copy of Kimchi', state: 'draft', cuisine: 'KOREAN' },
      }),
    ).toBe('Copy of Kimchi is already a draft. Open it instead?');
    expect(
      problemWords({
        field: 'title',
        code: 'NAME_TAKEN',
        title: 'Japchae',
        justCreatedBy: 'Taylor Brooks',
      }),
    ).toBe('Japchae was just created by Taylor Brooks.');
  });

  it("words the database's own text refusals: lengths and hidden characters", () => {
    expect(refused('title', 'length')).toBe('Use 2 to 50 characters.');
    expect(refused('description', 'length')).toBe('Use 20 to 500 characters.');
    expect(refused('flavors.3', 'length')).toBe('Each extra flavor needs 2 to 40 characters.');
    expect(refused('photos.1.credit.author', 'characters')).toBe(
      'Remove the hidden formatting characters.',
    );
    expect(refused('photos.0', 'length')).toBe("You can't change that here.");
  });

  it('words addresses taken, used before and malformed', () => {
    expect(
      problemWords({
        field: 'slug',
        code: 'SLUG_TAKEN',
        slug: 'kimchi',
        suggestion: 'kimchi-2',
        holder: { title: 'Kimchi', state: 'on', cuisine: 'KOREAN' },
      }),
    ).toBe("/menu/kimchi is Kimchi's address. Try kimchi-2, or change the name.");
    expect(
      problemWords({
        field: 'slug',
        code: 'SLUG_TAKEN',
        slug: 'mango-sticky-rice',
        holder: { title: 'Mango Sticky Rice', state: 'hidden', cuisine: 'THAI' },
      }),
    ).toBe('/menu/mango-sticky-rice belongs to Mango Sticky Rice (hidden).');
    expect(
      problemWords({
        field: 'slug',
        code: 'SLUG_WAS_USED',
        slug: 'basil-pork-and-fried-eggs',
        holder: { title: 'Pad Kra Pao', state: 'on', cuisine: 'THAI' },
      }),
    ).toBe(
      "/menu/basil-pork-and-fried-eggs used to be Pad Kra Pao's address and still leads there. Choose another.",
    );
    expect(problemWords({ field: 'slug', code: 'SLUG_INVALID', why: 'length' })).toBe(
      'Use 2 to 60 characters.',
    );
    expect(problemWords({ field: 'slug', code: 'SLUG_INVALID', why: 'pattern' })).toBe(
      'Addresses use lowercase letters, numbers and hyphens, like pad-thai.',
    );
  });

  it('words photo and credit problems by photo', () => {
    expect(problemWords({ field: 'photos.1', code: 'PHOTO_NOT_READY' })).toBe(
      'Photo 2 is still being checked.',
    );
    expect(problemWords({ field: 'photos.1.alt', code: 'PHOTO_DESCRIPTION_REQUIRED' })).toMatch(
      /^Describe photo 2 for people who can't see it/,
    );
    expect(problemWords({ field: 'photos.1.credit', code: 'PHOTO_CREDIT_REQUIRED' })).toBe(
      'Photo 2 needs a credit.',
    );
    expect(
      problemWords({
        field: 'photos.0.credit.originalUrl',
        code: 'PHOTO_CREDIT_REQUIRED',
        why: 'original',
      }),
    ).toBe('Add the link to the original photo.');
    expect(
      problemWords({
        field: 'photos.0.credit.license',
        code: 'LICENSE_NOT_ALLOWED',
        why: 'CC_BY_NC',
      }),
    ).toBe(
      "CC BY-NC and CC BY-ND photos can't be used: Foodz is a business, and a cut-out changes the photo.",
    );
    expect(
      problemWords({
        field: 'photos.0.credit.license',
        code: 'LICENSE_NOT_ALLOWED',
        why: 'CC_BY_SA',
      }),
    ).toBe(
      "CC BY-SA photos can't be used here: we'd have to share our cut-out under the same license.",
    );
    expect(
      problemWords({
        field: 'photos.0.credit.license',
        code: 'LICENSE_NOT_ALLOWED',
        why: 'UNKNOWN',
      }),
    ).toBe('We can only use photos we own or whose license allows this. Find another photo.');
    expect(
      problemWords({
        field: 'photos.0.credit.license',
        code: 'LICENSE_NOT_ALLOWED',
        why: 'missing',
      }),
    ).toBe('Choose the license.');
    expect(
      problemWords({ field: 'photos.0.credit', code: 'FIELD_NOT_ALLOWED', why: 'seeded' }),
    ).toBe('From the original design file. Its source is unknown, so replace it before launch.');
    expect(
      problemWords({ field: 'photos.0.credit', code: 'FIELD_NOT_ALLOWED', why: 'seeded-credited' }),
    ).toBe("This photo came with its credit, so the credit can't be changed here.");
  });

  it('words the other problems', () => {
    expect(
      problemWords({ field: 'flavors.2', code: 'FLAVOR_DUPLICATE', flavor: 'Sesame oil' }),
    ).toBe('Sesame oil is already on the list.');
    expect(problemWords({ field: 'isSpecial', code: 'TOO_MANY_SPECIALS' })).toBe(
      '6 dishes are already specials. Take one off first.',
    );
    expect(problemWords({ field: 'priceCents', code: 'FIELD_NOT_ALLOWED', why: 'price' })).toBe(
      'Change the price with Change price.',
    );
    expect(fixWords(3, null)).toBe('Fix 3 things to save');
    expect(fixWords(2, 'Japchae')).toBe('Fix 2 things to put Japchae on the menu');
  });

  it('words what put on still needs', () => {
    expect(missingWords({ field: 'description', why: 'description' })).toBe('Add a description.');
    expect(missingWords({ field: 'photos.1.credit', why: 'credit', position: 2 })).toBe(
      'Photo 2 needs a credit.',
    );
    expect(missingWords({ field: 'photos.1.alt', why: 'alt', position: 2 })).toBe(
      'Describe photo 2.',
    );
    expect(missingWords({ field: 'isSpecial', why: 'specials' })).toBe(
      '6 dishes are already specials. Take one off first.',
    );
  });
});

describe('refusals', () => {
  it('words the limits', () => {
    expect(MENU_FULL_WORDS.menu).toBe('The menu holds up to 100 dishes. Hide one first.');
    expect(MENU_FULL_WORDS.all).toBe(
      "Foodz keeps up to 300 dishes. Delete a draft you don't need first.",
    );
  });

  it('asks about a large change', () => {
    expect(priceCheckWords(2199, 219, -90)).toBe("That's 90% less than $21.99. Is $2.19 right?");
    expect(priceCheckWords(999, 2199, 120)).toBe("That's 120% more than $9.99. Is $21.99 right?");
  });

  it('words a price that moved, masked or not', () => {
    const at = new Date('2026-12-11T21:03:00Z');
    expect(priceMovedWords('Foodz Admin', 1349, at, ZONE, NOW)).toBe(
      'Foodz Admin changed the price to $13.49 at 4:03 pm. Check it, then try again.',
    );
    expect(priceMovedWords('F•••', 1349, at, ZONE, NOW)).toBe(
      'F••• changed the price to $13.49 at 4:03 pm. Check it, then try again.',
    );
  });

  it('words unpaid orders that moved', () => {
    expect(unpaidMovedWords(['1103'], [], 'Bulgogi')).toBe(
      'Order 1103 was paid while you were deciding. It reaches the board as usual. Check the list, then try again.',
    );
    expect(unpaidMovedWords([], ['1105', '1106'], 'Bulgogi')).toBe(
      'Orders 1105 and 1106 are now waiting for card payment with Bulgogi. Check the list, then try again.',
    );
  });

  it('words stale saves and orders', () => {
    expect(
      staleVersionWords(
        {
          byName: 'Taylor Brooks',
          title: 'Kimchi',
          at: new Date('2026-12-11T22:42:00Z'),
          fields: ['photos', 'description'],
        },
        ZONE,
        new Date('2026-12-11T22:50:00Z'),
      ),
    ).toBe(
      'Taylor Brooks changed Kimchi at 5:42 pm (Description, Photos). Review the change, then save again.',
    );
    expect(
      staleOrderWords('Taylor Brooks', 'KOREAN', new Date('2026-12-11T21:41:00Z'), ZONE, NOW),
    ).toBe('Taylor Brooks changed the Korean order at 4:41 pm. Review it, then save again.');
  });

  it('words a delete that is refused', () => {
    expect(wasOrderedWords('Bulgogi', 1)).toBe(
      "Bulgogi has been ordered 1 time, so it's kept for receipts and ratings. Hide it instead.",
    );
    expect(inCampaignWords('Bulgogi', [{ title: 'Korean BBQ weekend', statusWords: 'Live' }])).toBe(
      'Korean BBQ weekend (live) features Bulgogi. Take it out there first.',
    );
    expect(
      inCampaignWords('Bulgogi', [
        { title: 'Korean BBQ weekend', statusWords: 'Live' },
        { title: 'Lunar New Year feast', statusWords: 'Scheduled' },
      ]),
    ).toBe(
      'Korean BBQ weekend (live) and 1 other campaign feature Bulgogi. Take it out there first.',
    );
  });

  it('words a state refusal by action', () => {
    expect(stateRefusalWords('Kimchi', 'put-on', 'on')).toBe('Kimchi is already on the menu.');
    expect(stateRefusalWords('Bulgogi', 'hide', 'hidden')).toBe('Bulgogi is already hidden.');
    expect(stateRefusalWords('Bulgogi', 'put-on', 'hidden')).toBe(
      'Bulgogi is hidden. Put it back instead.',
    );
    expect(stateRefusalWords('Japchae', 'put-back', 'draft')).toBe(
      'Japchae is a draft. Put it on the menu instead.',
    );
  });

  it('words an undo that can no longer apply', () => {
    expect(undoRefusalWords('hidden', 'Bulgogi', null)).toBe(
      "Bulgogi was put back meanwhile, so this can't be undone.",
    );
    expect(undoRefusalWords('moved', '', 'KOREAN')).toBe(
      "The Korean order changed since, so this can't be undone.",
    );
  });
});

describe('notices', () => {
  it('words a save', () => {
    expect(savedNotice('draft', 'Japchae')).toBe('Saved as a draft.');
    expect(savedNotice('on', 'Japchae')).toBe("Changes saved. They're on the site now.");
    expect(savedNotice('hidden', 'Mango Sticky Rice')).toBe(
      'Changes saved. Customers see them when Mango Sticky Rice is put back.',
    );
    expect(savedNotice('put-on', 'Japchae')).toBe('Japchae is on the menu.');
    expect(orderSavedNotice('KOREAN')).toBe(
      'Korean order saved. Customers see it at the next page load.',
    );
  });

  it('words a hide with the orders it cancelled', () => {
    expect(hiddenNotice('Bulgogi', { cancelled: [], paidMeanwhile: [], pending: [] })).toBe(
      "Bulgogi is hidden. It's off the menu.",
    );
    expect(
      hiddenNotice('Bulgogi', { cancelled: ['1103', '1104'], paidMeanwhile: [], pending: [] }),
    ).toBe("Bulgogi is hidden. It's off the menu, and orders 1103 and 1104 are cancelled.");
    expect(
      hiddenNotice('Bulgogi', { cancelled: ['1103'], paidMeanwhile: ['1104'], pending: ['1105'] }),
    ).toBe(
      "Bulgogi is hidden. It's off the menu, and order 1103 is cancelled. Order 1104 was paid meanwhile, so it reaches the board as usual. We couldn't reach the payment service for order 1105. We'll keep trying to cancel it.",
    );
  });

  it('words a put back, sold out or not', () => {
    expect(putBackNotice('Mango Sticky Rice', null, ZONE, NOW)).toBe(
      'Mango Sticky Rice is back on the menu.',
    );
    expect(
      putBackNotice(
        'Mango Sticky Rice',
        { byName: 'Alex Kim', since: new Date('2026-10-30T20:00:00Z') },
        ZONE,
        NOW,
      ),
    ).toBe(
      'Mango Sticky Rice is back, still sold out: Alex Kim marked it on Fri, Oct 30. Turn it back on from the order board.',
    );
  });
});

describe('undo', () => {
  it('labels each step', () => {
    expect(undoLabel('hidden', 'Bulgogi')).toBe('Undo hiding Bulgogi');
    expect(undoLabel('price', 'Gimbap')).toBe('Undo the price change for Gimbap');
    expect(undoLabel('put-on', 'Japchae')).toBe('Undo putting Japchae on the menu');
    expect(undoLabel('moved', '')).toBe('Undo save');
    expect(undoLabel('photo-removed', 'Japchae')).toBe('Undo removing the photo');
  });

  it('words each undo', () => {
    const base = { cuisine: 'KOREAN' as const };
    expect(undoneNotice('put-on', { ...base, title: 'Japchae', result: 'draft' })).toBe(
      'Japchae is back to a draft.',
    );
    expect(undoneNotice('put-on', { ...base, title: 'Japchae', result: 'hidden' })).toBe(
      "Japchae was ordered or saved in the meantime, so it's hidden rather than a draft.",
    );
    expect(
      undoneNotice('put-back', { ...base, title: 'Mango Sticky Rice', result: 'hidden' }),
    ).toBe('Mango Sticky Rice is hidden again.');
    expect(
      undoneNotice('hidden', {
        ...base,
        title: 'Bulgogi',
        result: 'on',
        cancelled: ['1103', '1104'],
      }),
    ).toBe('Bulgogi is back on the menu. Orders 1103 and 1104 stay cancelled.');
    expect(
      undoneNotice('price', { ...base, title: 'Gimbap', result: 'on', priceCents: 1299 }),
    ).toBe('Gimbap is $12.99 again.');
    expect(undoneNotice('moved', { ...base, title: '', result: null })).toBe(
      'The Korean order is back as it was.',
    );
    expect(undoneNotice('sold-out', { ...base, title: 'Kimchi', result: 'on' })).toBe(
      'Kimchi can be ordered again.',
    );
    expect(undoneNotice('back-on', { ...base, title: 'Kimchi', result: 'on' })).toBe(
      'Kimchi is sold out again.',
    );
  });
});

const entry = (
  kind: Parameters<typeof historyWords>[0]['kind'],
  changes = {},
  by = 'Foodz Admin',
) => historyWords({ kind, changes, by, source: null });

describe('history', () => {
  it('words creation, duplication and the seed', () => {
    expect(entry('seeded', {}, 'the seed').words).toBe('Created by the seed');
    expect(entry('created', {}, 'Taylor Brooks').words).toBe('Created by Taylor Brooks');
    expect(entry('duplicated', { fromTitle: 'Kimchi' }, 'Robin Ellis').words).toBe(
      'Duplicated from Kimchi by Robin Ellis',
    );
  });

  it('words a save with its fields and detail lines', () => {
    const result = entry(
      'saved',
      {
        description: ['Old text that was long enough.', 'New text that is long enough.'],
        flavors: [['Sesame oil'], ['Garlic']],
        tags: [[], ['VEGETARIAN']],
        cuisine: ['KOREAN', 'THAI'],
        prepMinutes: [20, 35],
        isSpecial: [false, true],
      },
      'Taylor Brooks',
    );
    expect(result.words).toBe(
      'Description, Category, Prep time, Extra flavors, Tags, Special · Taylor Brooks',
    );
    expect(result.details).toEqual([
      'Category Korean → Thai',
      'Prep time 20 → 35 min',
      'Extra flavors: added Garlic, removed Sesame oil',
      'Tags: added Vegetarian',
      'Special: on',
    ]);
    expect(fieldsWords(['title', 'description'])).toBe('Name, Description');
  });

  it('words prices, states and moves', () => {
    expect(entry('price-changed', { from: 1299, to: 1399 }).words).toBe(
      'Price $12.99 → $13.99 · Foodz Admin',
    );
    expect(entry('put-on', { first: true }, 'Taylor Brooks').words).toBe(
      'Put on the menu · Taylor Brooks',
    );
    expect(
      entry('hidden', {
        reason: 'Beef supplier, back in spring',
        cancelledOrders: [
          { id: 'a', number: '1103' },
          { id: 'b', number: '1104' },
        ],
      }),
    ).toEqual({
      words: 'Hidden: Beef supplier, back in spring · Foodz Admin',
      details: ['Cancelled unpaid orders 1103 and 1104'],
    });
    expect(entry('put-back', { keptSoldOut: true }).words).toBe(
      'Put back · Foodz Admin · still sold out',
    );
    expect(entry('moved', { cuisine: 'KOREAN', position: 2, of: 12 }, 'Taylor Brooks').words).toBe(
      'Moved to 2nd in Korean · Taylor Brooks',
    );
    expect(
      entry('address-changed', { from: 'basil-pork-and-fried-eggs', to: 'pad-kra-pao' }).words,
    ).toBe('Address /menu/basil-pork-and-fried-eggs → /menu/pad-kra-pao · Foodz Admin');
    expect(entry('photo-added', { position: 1 }).words).toBe('Photo added (cover) · Foodz Admin');
  });

  it('words the kitchen switch with its source', () => {
    expect(
      historyWords({ kind: 'sold-out', changes: {}, by: 'Alex Kim (Kitchen)', source: 'board' })
        .words,
    ).toBe('Sold out · Alex Kim (Kitchen)');
    expect(
      historyWords({ kind: 'back-on', changes: {}, by: 'Foodz Admin', source: 'menu-admin' }).words,
    ).toBe('Back on the menu · Foodz Admin (from the menu admin)');
  });

  it('words an undo as the reversed step', () => {
    expect(
      historyWords({
        kind: 'undone',
        changes: { step: 'price', result: 'on' },
        by: 'Foodz Admin',
        source: null,
        of: { kind: 'price-changed', changes: { from: 1299, to: 1399 } },
      }).words,
    ).toBe('Price $13.99 → $12.99 · Foodz Admin (undo)');
    expect(
      historyWords({
        kind: 'undone',
        changes: { step: 'put-on', result: 'draft' },
        by: 'T•••',
        source: null,
        of: { kind: 'put-on', changes: { first: true } },
      }).words,
    ).toBe('Back to a draft · T••• (undo)');
  });

  it('words saved prices and addresses in the details, in the form’s order', () => {
    expect(savedDetails({ priceCents: [1299, 1399], slug: ['a-b', 'c-d'] })).toEqual([
      'Address /menu/a-b → /menu/c-d',
      'Price $12.99 → $13.99',
    ]);
  });
});

describe('impact words', () => {
  it('words a price change', () => {
    expect(IMPACT_WORDS.priceSite('Gimbap', 1299, 1399)).toBe(
      'Gimbap goes from $12.99 to $13.99 on the next page load: the menu, its page, Home and campaign banners.',
    );
    expect(IMPACT_WORDS.priceUnpaid('Gimbap', 1299, ['1102'])).toBe(
      '1 order waiting for card payment has Gimbap at $12.99 (order 1102). It keeps that price.',
    );
    expect(IMPACT_WORDS.priceHidden('Bulgogi', 2399)).toBe(
      'Bulgogi is hidden, so customers first see $23.99 when you put it back.',
    );
    expect(IMPACT_WORDS.priceInCampaign("Today's specials", 'subtitle', 1299)).toBe(
      "Today's specials' subtitle says '$12.99'. Update it?",
    );
  });

  it('words a hide, a put back, a put on and a delete', () => {
    expect(IMPACT_WORDS.hideFavorites(2)).toBe(
      '2 customers saved it as a favorite. It comes back to their favorites when you put it back.',
    );
    expect(IMPACT_WORDS.hideButton('bulgogi', 'Korean BBQ weekend', 'Bulgogi')).toBe(
      "A campaign button links to /menu/bulgogi (Korean BBQ weekend). Customers won't see that button while Bulgogi is hidden.",
    );
    expect(IMPACT_WORDS.backFavorites(1)).toBe(
      "1 customer saved it as a favorite. It's back in their favorites.",
    );
    expect(IMPACT_WORDS.backSoldOut('Alex Kim', TODAY_610PM, ZONE, NOW)).toBe(
      "It's still sold out: Alex Kim marked it at 6:10 pm. Customers see it last until the kitchen turns it back on.",
    );
    expect(IMPACT_WORDS.onPosition('KOREAN', 12)).toBe(
      'It goes at the end of the Korean tab, 12th of 12.',
    );
    expect(IMPACT_WORDS.deleteCampaign('Lunar New Year feast', 'Draft')).toBe(
      "It's taken out of Lunar New Year feast (draft).",
    );
    expect(IMPACT_WORDS.deleteNames('copy-of-kimchi', 0)).toBe(
      'Its name and its address /menu/copy-of-kimchi become free to use.',
    );
  });

  it('words a category move and flavor changes', () => {
    expect(IMPACT_WORDS.categoryCode('KBBQ5', '$5', 'KOREAN', 'Bulgogi', 'THAI')).toBe(
      'KBBQ5 gives $5 off Korean dishes. Moving Bulgogi to Thai takes it out of KBBQ5.',
    );
    expect(IMPACT_WORDS.flavorCarts('Sesame oil', 'Kimchi')).toBe(
      "Carts that chose Sesame oil lose it at their next update, with 'Sesame oil isn't offered for Kimchi any more, so we took it off.' Orders already placed keep it.",
    );
  });

  it('counts open carts, or says it cannot', () => {
    expect(openCartsWords(3, 'Gimbap')).toBe(
      '3 open carts hold Gimbap. Counted from carts that checked their total in the last 30 minutes.',
    );
    expect(openCartsWords(null, 'Gimbap')).toBe("We can't count open carts right now.");
    expect(flavorCartsWords(0)).toBe('No cart open in the last 30 minutes chose it.');
    expect(flavorCartsWords(3)).toBe('3 carts open in the last 30 minutes chose it.');
  });
});
