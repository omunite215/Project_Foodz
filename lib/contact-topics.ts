/*
 * The contact form's seven topics (F14 U3, design 7.4-7.5). The code is what the address
 * (`/contact?topic=`) and the database carry; the label is what the form and the inbox show.
 */

export const CONTACT_TOPICS = [
  'order',
  'allergies',
  'catering',
  'account',
  'delivering',
  'feedback',
  'other',
] as const;

export type ContactTopic = (typeof CONTACT_TOPICS)[number];

export const TOPIC_LABELS: Record<ContactTopic, string> = {
  order: 'An order',
  allergies: 'Allergies and ingredients',
  catering: 'Catering and large orders',
  account: 'My account or my data',
  delivering: 'Delivering with Foodz',
  feedback: 'Feedback',
  other: 'Something else',
};

/** Shorter words for the inbox's topic links and rows. */
export const TOPIC_SHORT: Record<ContactTopic, string> = {
  order: 'Order',
  allergies: 'Allergies',
  catering: 'Catering',
  account: 'Account',
  delivering: 'Delivering',
  feedback: 'Feedback',
  other: 'Other',
};

export const isContactTopic = (value: unknown): value is ContactTopic =>
  typeof value === 'string' && (CONTACT_TOPICS as readonly string[]).includes(value);

/** `?topic=` on the first render: a known code, or none (anything else is ignored quietly). */
export function topicFromSearch(value: string | string[] | undefined): ContactTopic | null {
  const first = Array.isArray(value) ? value[0] : value;
  return isContactTopic(first) ? first : null;
}

/** Allergy questions are urgent: answered first, on a shorter clock (C2.1). */
export const isUrgentTopic = (topic: ContactTopic) => topic === 'allergies';

/** Only an order question carries an order number (S2.4). */
export const takesOrderNumber = (topic: ContactTopic | null) => topic === 'order';
