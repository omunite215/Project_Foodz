import { z } from 'zod';
import { parsePhone } from '@/lib/phone';
import { type ContactTopic, isContactTopic, isUrgentTopic } from '@/lib/contact-topics';
import { cleanText, codePoints } from '@/server/modules/promotions/text-input';

/*
 * The contact form's field rules and the inbox's text rules (F14 contract §3.1, C3.1). Pure:
 * the service runs them after Turnstile, the replay check and the limits, so a refusal here
 * gives its limit points back. Every refusal is worded as design 7.6 says, all fields at once.
 */

export const CONTACT_RULES = {
  nameMin: 2,
  nameMax: 80,
  emailMax: 254,
  messageMin: 20,
  messageMax: 2000,
  replyMin: 10,
  replyMax: 2000,
  noteMax: 500,
  maxReplies: 20,
  /** The greeting's first name is at most this many code points (S5.1). */
  firstNameMax: 40,
} as const;

export const FIELD_WORDS = {
  topic: 'Choose what your message is about.',
  nameMissing: 'Enter your name.',
  nameShort: 'Your name needs at least 2 characters.',
  nameLong: 'Your name can be up to 80 characters.',
  email: 'Enter an email address like name@example.com, so we can reply.',
  phone: 'Enter a phone number we can call, like (617) 555-0142, or leave it empty.',
  orderRef: 'Order numbers are 3 to 10 letters and digits, like 1042 or S5001.',
  messageShort: 'Tell us a bit more: at least 20 characters.',
  messageLong: (over: number) =>
    `Messages can be up to 2,000 characters. Remove ${over.toLocaleString('en-US')} to send.`,
} as const;

const CONTROL_BUT_BREAKS = /[\p{Cc}]/gu;
const FORMAT = /\p{Cf}/gu;
const keepJoiners = (char: string) => (char === '‌' || char === '‍' ? char : '');

/**
 * Bodies (the message, replies, notes, hide messages and report notes): NFC, CR LF and CR become
 * LF, every other control character but LF and TAB becomes a space, invisible format characters
 * are removed except the two joiners, at most 2 blank lines in a row, trimmed at both ends.
 * Spaces inside lines stay as typed.
 */
export function cleanBody(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_BUT_BREAKS, (char) => (char === '\n' || char === '\t' ? char : ' '))
    .replace(FORMAT, keepJoiners)
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

/** "Olivia" from "Olivia Park": the first word, at most 40 code points, as typed. */
export function firstNameOf(name: string): string {
  const first = cleanText(name).split(' ')[0] ?? '';
  return Array.from(first).slice(0, CONTACT_RULES.firstNameMax).join('');
}

/** "#s5001" → "S5001": upper-cased, spaces and one leading # removed. Null when blank. */
export function normaliseOrderRef(raw: string): string | null {
  const value = cleanText(raw).toUpperCase().replace(/\s+/g, '').replace(/^#/, '');
  return value || null;
}

const ORDER_REF = /^[A-Z0-9]{3,10}$/;
const EMAIL = z.email();

export interface ContactFields {
  topic: ContactTopic;
  name: string;
  /** The guest's address, lower-cased; null for a signed-in sender (the account's is used). */
  email: string | null;
  phone: string | null;
  phoneE164: string | null;
  orderRef: string | null;
  message: string;
}

export type FieldCheck =
  | { ok: true; values: ContactFields }
  | { ok: false; fieldErrors: Record<string, string[]> };

/** S2.1-S2.5: every field at once. A signed-in sender's email is never read (C3.2). */
export function checkContactFields(
  raw: {
    topic: string;
    name: string;
    email?: string | null;
    phone?: string | null;
    orderRef?: string | null;
    message: string;
  },
  { signedIn }: { signedIn: boolean },
): FieldCheck {
  const errors: Record<string, string[]> = {};
  const fail = (field: string, words: string) => {
    errors[field] = [words];
  };

  const topic = isContactTopic(raw.topic) ? raw.topic : null;
  if (!topic) fail('topic', FIELD_WORDS.topic);

  const name = cleanText(raw.name);
  const nameLength = codePoints(name);
  if (nameLength === 0) fail('name', FIELD_WORDS.nameMissing);
  else if (nameLength < CONTACT_RULES.nameMin) fail('name', FIELD_WORDS.nameShort);
  else if (nameLength > CONTACT_RULES.nameMax) fail('name', FIELD_WORDS.nameLong);

  let email: string | null = null;
  if (!signedIn) {
    email = (raw.email ?? '').trim().toLowerCase();
    if (
      !email ||
      email.length > CONTACT_RULES.emailMax ||
      /[\s\p{Cc}]/u.test(email) ||
      !EMAIL.safeParse(email).success
    ) {
      fail('email', FIELD_WORDS.email);
    }
  }

  const phoneText = cleanText(raw.phone ?? '');
  let phoneE164: string | null = null;
  if (phoneText) {
    const parsed = parsePhone(phoneText, 'US');
    if (parsed) phoneE164 = parsed.e164;
    else fail('phone', FIELD_WORDS.phone);
  }

  // Another topic's order number is dropped, never stored (S2.4).
  const orderRef = topic === 'order' ? normaliseOrderRef(raw.orderRef ?? '') : null;
  if (orderRef !== null && !ORDER_REF.test(orderRef)) fail('orderRef', FIELD_WORDS.orderRef);

  const message = cleanBody(raw.message);
  const messageLength = codePoints(message);
  if (messageLength < CONTACT_RULES.messageMin) fail('message', FIELD_WORDS.messageShort);
  else if (messageLength > CONTACT_RULES.messageMax) {
    fail('message', FIELD_WORDS.messageLong(messageLength - CONTACT_RULES.messageMax));
  }

  if (Object.keys(errors).length > 0 || !topic) return { ok: false, fieldErrors: errors };
  return {
    ok: true,
    values: {
      topic,
      name,
      email,
      phone: phoneText || null,
      phoneE164,
      orderRef,
      message,
    },
  };
}

// ------------------------------------------------------------------ staff text (A169, A172)

export const REPLY_WORDS = {
  short: 'Write at least 10 characters.',
  long: (over: number) =>
    `Replies can be up to 2,000 characters. Remove ${over.toLocaleString('en-US')} to send.`,
  greetingOnly: 'Add your answer after the greeting.',
  noteMissing: 'Write a note first.',
  noteLong: 'Notes can be up to 500 characters.',
} as const;

const GREETING =
  /^(hi|hello|hey|dear|good (morning|afternoon|evening))\b[\s\p{L}\p{M}'’.-]{0,60}[,!.]?$/iu;

/** Why a reply can't be sent, or null (A169.1): 10-2,000 characters and more than a greeting. */
export function replyProblem(body: string): string | null {
  const length = codePoints(body);
  if (length < CONTACT_RULES.replyMin) return REPLY_WORDS.short;
  if (length > CONTACT_RULES.replyMax) return REPLY_WORDS.long(length - CONTACT_RULES.replyMax);
  if (!body.includes('\n') && GREETING.test(body.trim())) return REPLY_WORDS.greetingOnly;
  const lines = body
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 1 && GREETING.test(lines[0] ?? '')) return REPLY_WORDS.greetingOnly;
  return null;
}

/** Why a note can't be added, or null (A172.1): 1-500 characters. */
export function noteProblem(body: string): string | null {
  const length = codePoints(body);
  if (length === 0) return REPLY_WORDS.noteMissing;
  if (length > CONTACT_RULES.noteMax) return REPLY_WORDS.noteLong;
  return null;
}

// ------------------------------------------------------------------ due clocks (§3.6)

export interface MessageBudget {
  minutes: number;
  amberMinutes: number;
  urgent: boolean;
}

/** Allergy questions: 120 open minutes (amber 30), first in the list; anything else 480 (120). */
export function messageBudget(topic: ContactTopic, scale = 1): MessageBudget {
  const urgent = isUrgentTopic(topic);
  const [minutes, amber] = urgent ? [120, 30] : [480, 120];
  return {
    minutes: Math.max(1, Math.round(minutes * scale)),
    amberMinutes: Math.round(amber * scale),
    urgent,
  };
}

// ------------------------------------------------------------------ statuses (§1.2)

export const MESSAGE_STATUSES = ['NEW', 'OPEN', 'WAITING', 'CLOSED', 'SPAM'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export const MESSAGE_OUTCOMES = [
  'answered',
  'no-answer',
  'no-answer-needed',
  'case',
  'duplicate',
] as const;
export type MessageOutcome = (typeof MESSAGE_OUTCOMES)[number];

/** A stored status as the type (an unknown word reads as OPEN; the CHECK keeps it from happening). */
export const statusOf = (value: string): MessageStatus =>
  MESSAGE_STATUSES.find((known) => known === value) ?? 'OPEN';
export const outcomeOf = (value: unknown): MessageOutcome | null =>
  MESSAGE_OUTCOMES.find((known) => known === value) ?? null;
export type CloseOutcome = Extract<MessageOutcome, 'answered' | 'no-answer-needed'>;

/** Mirrors `contact_move_allowed` in the database. */
export function messageMoveAllowed(from: MessageStatus, to: MessageStatus): boolean {
  if (from === to) return true;
  const moves: Record<MessageStatus, readonly MessageStatus[]> = {
    NEW: ['OPEN', 'WAITING', 'CLOSED', 'SPAM'],
    OPEN: ['WAITING', 'CLOSED', 'SPAM'],
    WAITING: ['OPEN', 'CLOSED', 'SPAM'],
    CLOSED: ['OPEN'],
    SPAM: ['OPEN'],
  };
  return moves[from].includes(to);
}
