import { TOPIC_LABELS, type ContactTopic } from '@/lib/contact-topics';
import { dueState, type DueTone } from '@/server/modules/support/rules';
import type { DueView } from '@/server/modules/support/schema';
import { clockWords, dayWords, dueWords } from '@/server/modules/support/text';
import { type MessageOutcome, type MessageStatus, outcomeOf } from './rules';

/*
 * Every word F14's inbox takes from the server (contract §1.2, §1.8, design 3.2). Pure. The
 * history's sentences carry names and codes only: never a sender's words or address.
 */

const OUTCOME_WORDS: Record<MessageOutcome, string> = {
  answered: 'Answered',
  'no-answer': 'No answer',
  'no-answer-needed': 'No answer needed',
  case: 'Handled in a support case',
  duplicate: 'Duplicate',
};

export const CLOSE_CHOICES: {
  value: 'answered' | 'no-answer-needed';
  label: string;
  hint: string;
}[] = [
  { value: 'answered', label: 'Answered', hint: 'We replied, or answered another way.' },
  {
    value: 'no-answer-needed',
    label: 'No answer needed',
    hint: 'Thanks, feedback or a message that asks nothing.',
  },
];

export function statusWords(status: MessageStatus, outcome: MessageOutcome | null): string {
  switch (status) {
    case 'NEW':
      return 'New';
    case 'OPEN':
      return 'Open';
    case 'WAITING':
      return 'Waiting for the sender';
    case 'SPAM':
      return 'Spam';
    case 'CLOSED':
    default:
      return outcome ? `Closed · ${OUTCOME_WORDS[outcome]}` : 'Closed';
  }
}

export const topicWords = (topic: ContactTopic) => TOPIC_LABELS[topic];

/** "Message 2008" to staff. */
export const messageTitle = (number: number) => `Message ${number}`;

/** The list's one-line preview: the message's first 140 characters, line breaks as spaces. */
export function previewOf(message: string): string {
  const flat = message.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > 140 ? `${chars.slice(0, 139).join('')}…` : flat;
}

export interface MessageDueFacts {
  status: MessageStatus;
  dueAt: Date | null;
  amberMinutes: number;
  urgent: boolean;
  closedAt: Date | null;
  spamAt: Date | null;
}

export interface ClockFacts {
  now: Date;
  timeZone: string;
  isOpen: boolean;
  ranges: [number, number][];
  opensWords: string | null;
}

/** The due timer in F10's words (design 0.3.1), so the inbox reuses F10's DueBlock. */
export function messageDue(facts: MessageDueFacts, clock: ClockFacts): DueView {
  const { now, timeZone } = clock;
  if (facts.status === 'SPAM') {
    const words = facts.spamAt ? `Spam since ${dayWords(facts.spamAt, timeZone)}` : 'Spam';
    return { tone: 'closed', words, spokenWords: words, at: null };
  }
  if (facts.status === 'CLOSED') {
    const at = facts.closedAt;
    const words = at ? `Closed ${dayWords(at, timeZone)}, ${clockWords(at, timeZone)}` : 'Closed';
    return { tone: 'closed', words, spokenWords: words, at: at?.toISOString() ?? null };
  }
  if (!facts.dueAt) {
    return { tone: 'closed', words: 'No due time', spokenWords: 'No due time', at: null };
  }
  const state: { tone: DueTone; minutes: number } = dueState(
    {
      status: 'SENT',
      dueAt: facts.dueAt,
      amberMinutes: facts.amberMinutes,
      closedAt: null,
      urgent: facts.urgent,
    },
    now,
    clock.ranges,
    clock.isOpen,
  );
  const words = dueWords(state, {
    opensWords: clock.opensWords,
    askedAt: null,
    closedAt: null,
    now,
    timeZone,
  });
  return { tone: state.tone, ...words, at: facts.dueAt.toISOString() };
}

// ------------------------------------------------------------------ history (A183.1)

export interface EventFacts {
  kind: string;
  actorKind: string;
  actorName: string | null;
  data: Record<string, unknown>;
}

const who = (event: EventFacts) =>
  event.actorKind === 'staff' ? (event.actorName ?? 'A staff member') : 'Foodz';

/** One history line per event, in A183.1's words. */
const closedWords = (outcome: MessageOutcome | null) =>
  outcome ? OUTCOME_WORDS[outcome] : 'Closed';

export function historyWords(event: EventFacts): string {
  const by = who(event);
  const data = event.data;
  switch (event.kind) {
    case 'received':
      return data.turnstile === 'seeded'
        ? 'Received · added by the seed'
        : 'Received · security check passed';
    case 'taken':
      return `Taken by ${by}`;
    case 'taken-over':
      return `Taken over by ${by}${typeof data.fromName === 'string' ? ` from ${data.fromName}` : ''}`;
    case 'assigned':
      return `Assigned to ${typeof data.toName === 'string' ? data.toName : 'a staff member'} by ${by}`;
    case 'released':
      return `Released by ${by}`;
    case 'reply-queued':
      return data.retry
        ? `Reply sent again by ${by}`
        : `Reply written by ${by}${data.then === 'close' ? ' · send and close' : ''}`;
    case 'reply-sent':
      return 'Reply emailed';
    case 'reply-undone':
      return `Reply undone by ${by}`;
    case 'reply-failed':
      return "Reply couldn't be sent · retried for 15 minutes";
    case 'closed':
      return data.byReply
        ? 'Closed · Answered (sent with the reply)'
        : `Closed by ${by} · ${closedWords(outcomeOf(data.outcome))}`;
    case 'reopened':
      return `Reopened by ${by}`;
    case 'spam':
      return `Marked as spam by ${by}`;
    case 'not-spam':
      return `Marked as not spam by ${by}`;
    default:
      return 'Changed';
  }
}

/** STALE_VERSION's words, from the latest event (§0). */
export function staleWords(details: { step?: unknown; by?: unknown }): string {
  const by = typeof details.by === 'string' && details.by ? details.by : 'Someone';
  switch (details.step) {
    case 'reply-queued':
    case 'reply-sent':
      return `${by} sent a reply a moment ago. Read it before you send yours.`;
    case 'closed':
      return `${by} closed this message a moment ago.`;
    case 'taken':
    case 'taken-over':
    case 'assigned':
      return `${by} took this message a moment ago.`;
    case 'spam':
      return `${by} marked this message as spam a moment ago.`;
    default:
      return 'This message changed a moment ago. Check the latest before you carry on.';
  }
}
