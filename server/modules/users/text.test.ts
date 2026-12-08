import { describe, expect, it } from 'vitest';
import {
  accountEmail,
  banScreenOf,
  dateTimeWords,
  effectWords,
  flagSentence,
  historySentence,
  lastSeenWords,
  previewChangeWords,
  raceWords,
  spanWords,
  statusWords,
  utcInstant,
} from './text';

const ZONE = 'America/New_York';
const NOW = new Date('2026-11-21T01:45:00Z'); // Fri, Nov 20, 2026, 8:45 pm

describe('dates (B9)', () => {
  it('writes and speaks an instant in store time', () => {
    expect(dateTimeWords(NOW, ZONE)).toEqual({
      words: 'Fri, Nov 20, 2026, 8:45 pm',
      spoken: 'Friday, November 20, 2026, 8:45 pm',
    });
  });

  it('writes spans without seconds', () => {
    expect(spanWords(30_000)).toBe('1 min');
    expect(spanWords(12 * 60_000)).toBe('12 min');
    expect(spanWords(5 * 3_600_000)).toBe('5 h');
    expect(spanWords(7 * 86_400_000)).toBe('7 days');
  });

  it('says how recently an account was seen (U22)', () => {
    const ago = (ms: number) => new Date(NOW.getTime() - ms);
    expect(lastSeenWords(ago(4 * 60_000), NOW, ZONE)).toEqual({
      words: 'Active now',
      activeNow: true,
    });
    expect(lastSeenWords(ago(2 * 3_600_000), NOW, ZONE).words).toBe('Today');
    expect(lastSeenWords(ago(24 * 3_600_000), NOW, ZONE).words).toBe('Yesterday');
    expect(lastSeenWords(ago(3 * 86_400_000), NOW, ZONE).words).toBe('3 days ago');
    expect(lastSeenWords(new Date('2026-11-02T15:00:00Z'), NOW, ZONE).words).toBe('Nov 2');
    expect(lastSeenWords(new Date('2025-11-02T15:00:00Z'), NOW, ZONE).words).toBe('Nov 2, 2025');
    expect(lastSeenWords(null, NOW, ZONE).words).toBe('Never');
  });
});

/** The status chip's screen-reader words for a ban ending `minutes` from NOW. */
const spoken = (minutes: number) =>
  statusWords(
    'banned',
    { endsAt: new Date(NOW.getTime() + minutes * 60_000), orderNumber: null },
    NOW,
    ZONE,
  ).spoken;

describe('statuses (A86.3, A93.5)', () => {
  it('uses the countdown only within a day of the end', () => {
    expect(statusWords('banned', { endsAt: null, orderNumber: null }, NOW, ZONE).words).toBe(
      'Banned',
    );
    expect(
      statusWords(
        'banned',
        { endsAt: new Date('2026-11-28T01:45:00Z'), orderNumber: null },
        NOW,
        ZONE,
      ),
    ).toEqual({ words: 'Banned until Nov 27', spoken: 'Banned until November 27' });
    expect(
      statusWords(
        'banned',
        { endsAt: new Date(NOW.getTime() + 12 * 60_000), orderNumber: null },
        NOW,
        ZONE,
      ),
    ).toEqual({ words: 'Banned · ends in 12 min', spoken: 'Banned, ends in 12 minutes' });
    expect(statusWords('pending', { endsAt: null, orderNumber: '1073' }, NOW, ZONE).words).toBe(
      'Ban starts after order 1073',
    );
  });

  it('reads one unit as one (QA N5)', () => {
    expect(spoken(60)).toBe('Banned, ends in 1 hour');
    expect(spoken(300)).toBe('Banned, ends in 5 hours');
    expect(spoken(1)).toBe('Banned, ends in 1 minute');
  });
});

describe('flags as sentences (design 2.8)', () => {
  it('names the banned account, or not when SUPPORT looks at a staff one', () => {
    const bannedAt = new Date('2026-11-12T20:10:00Z');
    expect(
      flagSentence('shared-phone', { name: 'Sam Rivera', bannedAt, hiddenStaff: false }, ZONE),
    ).toBe('Same phone as a banned account: Sam Rivera · banned Nov 12.');
    expect(
      flagSentence('shared-card', { name: 'Sam Rivera', bannedAt, hiddenStaff: false }, ZONE),
    ).toBe(
      "Card also used by a banned account: Sam Rivera · banned Nov 12. Only the card's fingerprint is compared.",
    );
    expect(
      flagSentence('shared-phone', { name: 'Noor Rahman', bannedAt, hiddenStaff: true }, ZONE),
    ).toBe('Same phone as a banned account: a banned staff account.');
  });
});

describe('what the ban did (A89)', () => {
  const base = { detail: {}, live: {}, masked: false } as const;
  it('words every effect pending, done and failed', () => {
    expect(
      effectWords({ ...base, kind: 'sessions', state: 'done', detail: { count: 2 } })?.words,
    ).toBe('Signed out of 2 devices');
    expect(
      effectWords({
        ...base,
        kind: 'order-cancel',
        state: 'done',
        live: { orderNumber: '1070', refundCents: 5397 },
      })?.words,
    ).toBe('Order 1070 cancelled · $53.97 refund sent to Stripe');
    expect(
      effectWords({
        ...base,
        kind: 'order-cancel',
        state: 'done',
        live: { orderNumber: '1070', refundCents: 5397, refunded: true },
      })?.words,
    ).toBe('Order 1070 cancelled · $53.97 refunded');
    expect(
      effectWords({
        ...base,
        kind: 'order-cancel',
        state: 'done',
        live: { orderNumber: '1070', refundFailed: { caseId: 'c', caseNumber: 512 } },
      }),
    ).toEqual({
      state: 'failed',
      words: "Refund for order 1070 failed. It's in the support queue.",
    });
    expect(
      effectWords({
        ...base,
        kind: 'order-bring-back',
        state: 'done',
        live: { orderNumber: '1071', courierFirst: 'Omar' },
      })?.words,
    ).toBe('Order 1071 cancelled · Omar is bringing the food back');
    expect(
      effectWords({
        ...base,
        kind: 'offer-withdrawn',
        state: 'done',
        live: { orderNumber: '1074', nextCourierFirst: 'Luis' },
      })?.words,
    ).toBe('Offer for order 1074 withdrawn · offered to Luis');
    expect(
      effectWords({ ...base, kind: 'cases-released', state: 'done', live: { caseNumbers: [501] } })
        ?.words,
    ).toBe('Case 501 back to unassigned');
    expect(effectWords({ ...base, kind: 'email', state: 'pending' })?.words).toBe(
      'Sending the email…',
    );
    expect(effectWords({ ...base, kind: 'realtime', state: 'done' })).toBeNull();
  });

  it('drops names and amounts for demo staff', () => {
    expect(
      effectWords({
        kind: 'order-cancel',
        state: 'done',
        detail: {},
        live: { orderNumber: '1070', refundCents: 5397 },
        masked: true,
      })?.words,
    ).toBe('Order cancelled · refund sent');
  });
});

describe('history and races (A87.6, A99.4)', () => {
  const at = NOW;
  const base = {
    actorName: 'Morgan Diaz',
    actorRole: 'support',
    at,
    data: {},
    oldEndsAt: null,
    newEndsAt: null,
    oldText: null,
    newText: null,
    note: null,
    firstName: 'Mila',
    masked: false,
  };
  it('writes each entry as design 2.9 does', () => {
    expect(
      historySentence(
        { ...base, kind: 'banned', newText: 'Breaking our Terms', note: 'Case 506' },
        ZONE,
      ),
    ).toEqual({
      sentence: 'Banned by Morgan Diaz (Support)',
      details: ['Reason Mila sees: Breaking our Terms', 'Note for staff: Case 506', 'No end date'],
    });
    expect(
      historySentence({ ...base, kind: 'ban-undone', data: { minutes: 3, wasActive: true } }, ZONE)
        .sentence,
    ).toBe('Undone by Morgan Diaz (Support) 3 minutes later');
    expect(
      historySentence(
        { ...base, kind: 'ban-expired', actorName: 'Foodz', actorRole: 'system' },
        ZONE,
      ).sentence,
    ).toBe('Ended on its own at 8:45 pm');
    expect(
      historySentence(
        {
          ...base,
          kind: 'ban-ends-changed',
          actorName: 'Foodz Admin',
          actorRole: 'admin',
          newEndsAt: new Date('2026-11-28T01:45:00Z'),
        },
        ZONE,
      ).sentence,
    ).toBe(
      'End date changed from no end date to Fri, Nov 27, 2026, 8:45 pm by Foodz Admin (Admin)',
    );
    expect(
      historySentence(
        { ...base, kind: 'role-changed', data: { from: 'customer', to: 'support' } },
        ZONE,
      ).sentence,
    ).toBe('Role changed from Customer to Support by Morgan Diaz (Support)');
    expect(
      historySentence({ ...base, kind: 'banned', newText: 'x', masked: true }, ZONE).details[0],
    ).toBe('Hidden for demo staff');
  });

  it('tells a stale dialog what happened', () => {
    const event = {
      kind: 'banned',
      actorName: 'Morgan Diaz',
      actorRole: 'support',
      actorKind: 'staff',
      at: NOW.toISOString(),
      data: {},
    };
    expect(raceWords(event, 'Mila', ZONE)).toBe('Morgan Diaz banned Mila a moment ago.');
    expect(raceWords({ ...event, kind: 'ban-expired' }, 'Theo', ZONE)).toBe(
      "Theo's ban ended on its own at 8:45 pm.",
    );
    expect(
      raceWords(
        { ...event, kind: 'ban-started', data: { how: 'delivered' } },
        'Grace',
        ZONE,
        '1073',
      ),
    ).toBe("Grace's ban started when order 1073 was delivered.");
    expect(previewChangeWords({ kind: 'new-order', number: '1076' }, 'Mila', null)).toBe(
      'Something changed: Mila placed order 1076 a moment ago.',
    );
  });
});

describe('emails (design 8, X7.3)', () => {
  const contact = '(617) 555-0142';
  const base = { timeZone: ZONE, phoneDisplay: contact };

  it('tells a customer what the ban did to each order, with the credit and the contact line', () => {
    const mail = accountEmail({
      ...base,
      kind: 'banned',
      since: NOW,
      until: new Date('2026-11-28T01:45:00Z'),
      reason: 'Repeated misuse of refunds or promotions.',
      courier: null,
      creditCents: 800,
      orders: [
        { number: '1070', outcome: 'refunded', refundCents: 5397, cardLabel: 'Visa •••• 4242' },
        { number: '1071', outcome: 'not-charged' },
        { number: '1072', outcome: 'finishing' },
      ],
    });
    expect(mail.subject).toBe('Your Foodz account is suspended');
    expect(mail.paragraphs).toEqual([
      'Since Fri, Nov 20, 2026, 8:45 pm.',
      'Until Fri, Nov 27, 2026, 8:45 pm.',
      'Reason: Repeated misuse of refunds or promotions.',
      'We cancelled order 1070 and refunded $53.97 to Visa •••• 4242. It can take 5 to 10 business days to reach your account.',
      "We cancelled order 1071. You haven't been charged.",
      'Order 1072 is on its way and will be delivered as usual.',
      "Your $8.00 store credit stays on your account, but you can't use it while your account is suspended.",
      `If you think this is a mistake, reply to this email or call ${contact}.`,
    ]);
    expect(mail.action).toBeNull();
  });

  it('leaves the reason out without one and says when there is no end', () => {
    const mail = accountEmail({
      ...base,
      kind: 'banned',
      since: NOW,
      until: null,
      reason: null,
      courier: null,
      creditCents: 0,
      orders: [],
    });
    expect(mail.paragraphs).toEqual([
      'Since Fri, Nov 20, 2026, 8:45 pm.',
      "There's no end date.",
      `If you think this is a mistake, reply to this email or call ${contact}.`,
    ]);
  });

  it('gives a courier the deliveries line and his balance at the ban (P76.2)', () => {
    const holding = accountEmail({
      ...base,
      kind: 'banned',
      since: NOW,
      until: null,
      reason: null,
      courier: { holdingCents: 3640, balanceCents: 0 },
      creditCents: 0,
      orders: [],
    });
    expect(holding.paragraphs).toContain(
      'This stops deliveries and ordering food with this account.',
    );
    expect(holding.paragraphs).toContain(
      'You hold $36.40 in cash for Foodz. Please hand it in at the counter.',
    );
    const owed = accountEmail({
      ...base,
      kind: 'banned',
      since: NOW,
      until: null,
      reason: null,
      courier: { holdingCents: 0, balanceCents: 6705 },
      creditCents: 0,
      orders: [],
    });
    expect(owed.paragraphs).toContain("Foodz owes you $67.05. We'll pay it as usual.");
  });

  it('writes the active-again, apology and change emails', () => {
    const back = accountEmail({ ...base, kind: 'active-again', courier: false });
    expect(back.subject).toBe('Your Foodz account is active again');
    expect(back.paragraphs[0]).toBe('Sign in to order.');
    expect(back.paragraphs[1]).toMatch(/^Some things don't come back/);
    // N3: a courier whose partner account F6 suspended can't deliver yet; the email says so.
    expect(
      accountEmail({ ...base, kind: 'active-again', courier: true, partnerSuspended: true })
        .paragraphs[0],
    ).toBe("Sign in to order. Your partner account is still suspended, so you can't deliver yet.");
    expect(accountEmail({ ...base, kind: 'active-again', courier: true }).paragraphs[0]).toBe(
      'You can deliver again once you go online.',
    );
    const sorry = accountEmail({ ...base, kind: 'undone', courier: false });
    expect(sorry.subject).toBe('Sorry, your Foodz account is active again');
    expect(sorry.paragraphs[0]).toBe(
      "Sorry, your Foodz account was suspended by mistake. It's active again.",
    );
    const moved = accountEmail({
      ...base,
      kind: 'changed',
      until: new Date('2026-11-28T01:45:00Z'),
      reason: 'Abusive messages to staff or couriers.',
      reasonChanged: true,
    });
    expect(moved.subject).toBe('Your Foodz account suspension has changed');
    expect(moved.paragraphs).toEqual([
      'Your Foodz account suspension now ends on Fri, Nov 27, 2026, 8:45 pm.',
      'Reason: Abusive messages to staff or couriers.',
    ]);
    expect(
      accountEmail({ ...base, kind: 'changed', until: null, reason: null, reasonChanged: false })
        .paragraphs,
    ).toEqual(['Your Foodz account suspension now has no end date.']);
  });

  it('writes the sign-out and role emails with their links', () => {
    const out = accountEmail({ ...base, kind: 'signed-out-everywhere' });
    expect(out.subject).toBe("You've been signed out of Foodz");
    expect(out.action).toEqual({ label: 'Reset your password', path: '/forgot-password' });
    expect(accountEmail({ ...base, kind: 'staff-access-granted' }).subject).toBe(
      'Your Foodz account now has staff access',
    );
    expect(accountEmail({ ...base, kind: 'staff-access-removed' }).paragraphs).toEqual([
      'Sign in again to use Foodz as a customer.',
    ]);
  });

  it('never carries a staff name, a note or the word ban', () => {
    const all = [
      accountEmail({
        ...base,
        kind: 'banned',
        since: NOW,
        until: null,
        reason: null,
        courier: { holdingCents: 100, balanceCents: 0 },
        creditCents: 100,
        orders: [{ number: '1071', outcome: 'not-charged' }],
      }),
      accountEmail({ ...base, kind: 'active-again', courier: true }),
      accountEmail({ ...base, kind: 'undone', courier: false }),
      accountEmail({ ...base, kind: 'staff-role-changed' }),
    ];
    for (const mail of all) {
      const text = [mail.subject, ...mail.paragraphs].join(' ');
      expect(text).not.toMatch(/\bban(ned)?\b/i);
      expect(text).not.toMatch(/Morgan|Diaz|note/i);
    }
  });

  it('tells staff whose role changed to sign in again, without the role or the admin (Q12)', () => {
    const mail = accountEmail({ ...base, kind: 'staff-role-changed' });
    expect(mail.subject).toBe('Your Foodz staff role has changed');
    expect(mail.paragraphs).toEqual([
      'Your staff role on Foodz has changed, so you were signed out on every device.',
      'Sign in again to use your staff tools. Your two-factor sign-in stays as it is.',
    ]);
    expect(mail.action).toEqual({ label: 'Sign in', path: '/sign-in' });
  });
});

// The server's own zone must not move them: this machine may run on Boston time.
function withZone(zone: string, run: () => void) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    run();
  } finally {
    process.env.TZ = before;
  }
}

describe("times from a database function's JSON (review S2)", () => {
  it('reads a zone-less timestamp as UTC', () => {
    withZone('America/New_York', () => {
      expect(utcInstant('2026-11-28T21:22:31.123').toISOString()).toBe('2026-11-28T21:22:31.123Z');
      expect(utcInstant('2026-11-28T21:22:31.123Z').toISOString()).toBe('2026-11-28T21:22:31.123Z');
      expect(utcInstant('2026-11-28T16:22:31.123-05:00').toISOString()).toBe(
        '2026-11-28T21:22:31.123Z',
      );
    });
  });

  it('shows the ban screen at the time staff see, on a server in any zone', () => {
    withZone('America/New_York', () => {
      const screen = banScreenOf(
        {
          since: '2026-11-28T21:22:31.123',
          until: '2026-12-05T21:22:31.123',
          reason: null,
          role: 'customer',
        },
        ZONE,
      );
      expect(screen.sinceWords).toBe('Sat, Nov 28, 2026, 4:22 pm');
      expect(screen.untilWords).toBe('Sat, Dec 5, 2026, 4:22 pm');
      expect(screen.since).toBe('2026-11-28T21:22:31.123Z');
    });
  });
});
