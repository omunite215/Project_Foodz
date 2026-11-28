import { describe, expect, it } from 'vitest';
import {
  dateTimeWords,
  effectWords,
  flagSentence,
  historySentence,
  lastSeenWords,
  previewChangeWords,
  raceWords,
  spanWords,
  statusWords,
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
