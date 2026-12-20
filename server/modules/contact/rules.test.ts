import { describe, expect, it } from 'vitest';
import { replyEmailParts, replyEmailText, replySubject } from '@/lib/contact-email';
import { isUrgentTopic, takesOrderNumber, topicFromSearch } from '@/lib/contact-topics';
import {
  checkContactFields,
  cleanBody,
  FIELD_WORDS,
  firstNameOf,
  messageBudget,
  normaliseOrderRef,
  noteProblem,
  outcomeOf,
  replyProblem,
  REPLY_WORDS,
  statusOf,
} from './rules';

/* F14's contact rules: the form's fields, bodies, staff text, clocks and the reply email. */

const valid = {
  topic: 'order',
  name: '  Ana   Lima ',
  email: ' Ana@Example.COM ',
  phone: '(617) 555-0142',
  orderRef: ' #s5001 ',
  message: 'My order 1042 arrived without the kimchi side. Could you check it please?',
};

describe('the form fields', () => {
  it('cleans what it keeps', () => {
    const result = checkContactFields(valid, { signedIn: false });
    expect(result).toEqual({
      ok: true,
      values: {
        topic: 'order',
        name: 'Ana Lima',
        email: 'ana@example.com',
        phone: '(617) 555-0142',
        phoneE164: '+16175550142',
        orderRef: 'S5001',
        message: valid.message,
      },
    });
  });

  it('answers every problem at once, in the design words', () => {
    const result = checkContactFields(
      { topic: 'pizza', name: 'A', email: 'nope', phone: '12', orderRef: '', message: 'Hi' },
      { signedIn: false },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors).toEqual({
      topic: [FIELD_WORDS.topic],
      name: [FIELD_WORDS.nameShort],
      email: [FIELD_WORDS.email],
      phone: [FIELD_WORDS.phone],
      message: [FIELD_WORDS.messageShort],
    });
  });

  it("never reads a signed-in sender's email, and drops another topic's order number", () => {
    const result = checkContactFields(
      { ...valid, topic: 'feedback', email: 'not an email' },
      { signedIn: true },
    );
    expect(result.ok && result.values).toMatchObject({ email: null, orderRef: null });
  });

  it('counts the message in code points after cleaning, and says how many to remove', () => {
    const long = checkContactFields({ ...valid, message: 'é'.repeat(2003) }, { signedIn: false });
    expect(!long.ok && long.fieldErrors.message).toEqual([FIELD_WORDS.messageLong(3)]);
    const emoji = checkContactFields(
      { ...valid, message: `${'🍜'.repeat(1990)}  ` },
      { signedIn: false },
    );
    expect(emoji.ok).toBe(true);
  });

  it('refuses an order number that is not 3 to 10 letters and digits', () => {
    for (const orderRef of ['12', 'ABCDEFGHIJK', '10-42']) {
      const result = checkContactFields({ ...valid, orderRef }, { signedIn: false });
      expect(!result.ok && result.fieldErrors.orderRef).toEqual([FIELD_WORDS.orderRef]);
    }
  });
});

describe('bodies and names', () => {
  it('normalises line breaks, controls and blank runs, keeping inner spaces', () => {
    expect(cleanBody('  Hi\r\n\r\n\r\n\r\n\r\nthere\u0007  you\u200b  ')).toBe(
      'Hi\n\n\nthere   you',
    );
  });

  it('reads a first name and an order number the way people type them', () => {
    expect(firstNameOf('  Olivia   Park ')).toBe('Olivia');
    expect(normaliseOrderRef(' # s 5001 ')).toBe('S5001');
    expect(normaliseOrderRef('   ')).toBeNull();
  });
});

describe('staff text', () => {
  it('asks for an answer after a greeting, and keeps replies and notes in size', () => {
    expect(replyProblem('Hi Ana,')).toBe(REPLY_WORDS.short);
    expect(replyProblem('Good morning Ana Lima,')).toBe(REPLY_WORDS.greetingOnly);
    expect(replyProblem('Yes, it comes with an egg.')).toBeNull();
    expect(replyProblem('x'.repeat(2001))).toBe(REPLY_WORDS.long(1));
    expect(noteProblem('')).toBe(REPLY_WORDS.noteMissing);
    expect(noteProblem('x'.repeat(501))).toBe(REPLY_WORDS.noteLong);
  });

  it('reads stored words as their types', () => {
    expect(statusOf('WAITING')).toBe('WAITING');
    expect(statusOf('LOST')).toBe('OPEN');
    expect(outcomeOf('no-answer-needed')).toBe('no-answer-needed');
    expect(outcomeOf(null)).toBeNull();
  });
});

describe('topics and clocks', () => {
  it('reads ?topic= quietly and knows which topics are urgent or take an order', () => {
    expect(topicFromSearch('allergies')).toBe('allergies');
    expect(topicFromSearch(['catering', 'order'])).toBe('catering');
    expect(topicFromSearch('<script>')).toBeNull();
    expect(isUrgentTopic('allergies')).toBe(true);
    expect(isUrgentTopic('order')).toBe(false);
    expect(takesOrderNumber('order')).toBe(true);
    expect(takesOrderNumber(null)).toBe(false);
  });

  it('gives allergies two wall-clock hours and the rest eight open hours', () => {
    expect(messageBudget('allergies', 1)).toMatchObject({ urgent: true, minutes: 120 });
    expect(messageBudget('feedback', 1)).toMatchObject({ urgent: false, minutes: 480 });
  });
});

describe('the reply email', () => {
  const parts = replyEmailParts({
    number: 2042,
    topic: 'allergies',
    receivedAt: '2026-12-18T15:30:00.000Z',
    timeZone: 'America/New_York',
    store: {
      name: 'Foodz Kitchen',
      addressShort: '12 Elm St',
      phoneDisplay: '(617) 555-0100',
      contactEmail: 'hello@foodz.example',
    },
    body: 'Hi Ana,\n\nOur gochujang has no nuts.',
  });

  it('carries the number, the topic and the store, never a link', () => {
    expect(parts.subject).toBe(replySubject(2042));
    expect(parts.context).toBe('You wrote to us on Fri, Dec 18 about allergies and ingredients.');
    expect(parts.signOff).toBe('The Foodz team · Foodz Kitchen, 12 Elm St · (617) 555-0100');
    expect(parts.replyTo).toBe('hello@foodz.example');
    const text = replyEmailText(parts);
    expect(text).toContain('Our gochujang has no nuts.');
    expect(text).not.toMatch(/https?:\/\//);
  });
});
