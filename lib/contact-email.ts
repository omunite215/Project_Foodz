import { TOPIC_LABELS, type ContactTopic } from './contact-topics';

/*
 * The reply email's parts (F14 contract §9.1, trimmed: no answer link or button; the sender
 * answers by replying to the email). Pure: the composer's preview draws React elements from
 * these, the email layout escapes them. It never takes the sender's words or a staff name.
 */

export interface ReplyEmailFacts {
  number: number;
  topic: ContactTopic;
  /** ISO. */
  receivedAt: string;
  timeZone: string;
  store: { name: string; addressShort: string; phoneDisplay: string; contactEmail: string };
}

export interface ReplyEmailInput extends ReplyEmailFacts {
  /** The staff text, as written. */
  body: string;
}

export interface ReplyEmailParts {
  subject: string;
  heading: string;
  context: string;
  staffText: string;
  signOff: string;
  howToAnswer: string;
  didntWrite: string;
  replyTo: string;
}

const dayWords = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(iso));

export const replySubject = (number: number) => `Re: your message to Foodz (${number})`;

export function replyEmailParts(input: ReplyEmailInput): ReplyEmailParts {
  const topic = TOPIC_LABELS[input.topic].toLowerCase();
  const store = input.store;
  return {
    subject: replySubject(input.number),
    heading: 'Your message to Foodz',
    context: `You wrote to us on ${dayWords(input.receivedAt, input.timeZone)} about ${topic}.`,
    staffText: input.body,
    signOff: [
      `The Foodz team`,
      [store.name, store.addressShort].filter(Boolean).join(', '),
      store.phoneDisplay,
    ]
      .filter(Boolean)
      .join(' · '),
    howToAnswer: 'Reply to this email to answer us.',
    didntWrite:
      "Didn't write to us? Someone may have typed your address by mistake. You can ignore this email.",
    replyTo: store.contactEmail,
  };
}

/** The plain-text part, in the same order as the HTML. */
export function replyEmailText(parts: ReplyEmailParts): string {
  return [
    parts.heading,
    '',
    parts.context,
    '',
    parts.staffText,
    '',
    parts.signOff,
    '',
    parts.howToAnswer,
    parts.didntWrite,
  ].join('\n');
}
