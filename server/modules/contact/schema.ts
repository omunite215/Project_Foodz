import { z } from 'zod';
import type { ContactTopic } from '@/lib/contact-topics';
import type { DueView } from '@/server/modules/support/schema';
import type { CloseOutcome, MessageOutcome, MessageStatus } from './rules';

/*
 * F14's contact inputs (contract §4, zod strict) and the plain DTOs the pages and actions answer.
 * Bodies are capped loosely here (the browser may send more; the rules count code points after
 * cleaning and answer in words).
 */

const SLACK = 4 * 2000 + 400;

// ------------------------------------------------------------------ the form (§5.1)

export const submitContactInput = z
  .object({
    key: z.uuid(),
    topic: z.string().max(40),
    name: z.string().max(80 * 4 + 400),
    email: z.string().max(400).optional(),
    phone: z.string().max(80).optional(),
    orderRef: z.string().max(80).optional(),
    message: z.string().max(SLACK),
    captchaToken: z.string().max(4096).optional(),
    /** The page was rendered for a signed-in sender (S3.3: signed out in another tab since). */
    signedIn: z.boolean(),
  })
  .strict();
export type SubmitContactInput = z.infer<typeof submitContactInput>;

export interface ContactSent {
  reference: number;
  firstName: string;
  email: string;
  topic: ContactTopic;
  demo: boolean;
  replayed: boolean;
}

/** What the page knows of a signed-in sender (design 7.3). Nothing for a guest. */
export interface ContactViewer {
  name: string;
  email: string;
  phone: string | null;
  demo: boolean;
}

// ------------------------------------------------------------------ the inbox (§4)

export const MESSAGE_TABS = ['open', 'mine', 'closed', 'spam'] as const;
export type MessageTab = (typeof MESSAGE_TABS)[number];

export const messagesQueryInput = z
  .object({
    tab: z.enum(MESSAGE_TABS).default('open'),
    topic: z.string().max(40).nullable().default(null),
    q: z.string().max(400).default(''),
    page: z.number().int().min(1).max(1000).default(1),
  })
  .strict();
export type MessagesQuery = z.infer<typeof messagesQueryInput>;
export interface MessagesQueryShape {
  tab: MessageTab;
  topic: ContactTopic | null;
  q: string;
  page: number;
}

export const messageIdInput = z.object({ messageId: z.uuid() }).strict();

const versioned = { messageId: z.uuid(), expectedVersion: z.number().int().min(1) };

export const takeMessageInput = z
  .object({ ...versioned, takeOver: z.boolean().default(false) })
  .strict();
export const releaseMessageInput = z.object(versioned).strict();
export const assignMessageInput = z.object({ ...versioned, staffId: z.uuid() }).strict();
export const replyMessageInput = z
  .object({
    ...versioned,
    key: z.uuid(),
    body: z.string().max(SLACK),
    /** What happens once the reply has gone: stay open, or close as answered. */
    after: z.enum(['keep', 'close']),
  })
  .strict();
export const undoReplyInput = z.object({ replyId: z.uuid() }).strict();
export const retryReplyInput = z.object({ ...versioned, replyId: z.uuid() }).strict();
export const noteInput = z
  .object({ messageId: z.uuid(), key: z.uuid(), body: z.string().max(4 * 500 + 400) })
  .strict();
export const closeMessageInput = z
  .object({ ...versioned, outcome: z.enum(['answered', 'no-answer-needed']) })
  .strict();
export const versionedMessageInput = z.object(versioned).strict();

export interface HolderView {
  id: string | null;
  name: string;
  mine: boolean;
  since: string | null;
}

export interface MessageRow {
  id: string;
  number: number;
  topic: ContactTopic;
  status: MessageStatus;
  statusWords: string;
  senderName: string;
  senderEmail: string;
  preview: string;
  receivedAt: string;
  lastActivityAt: string;
  urgent: boolean;
  due: DueView;
  holder: HolderView | null;
  replyCount: number;
  replyFailed: boolean;
  demo: boolean;
}

export interface MessagesPage {
  query: MessagesQueryShape;
  counts: Record<MessageTab, number>;
  rows: MessageRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  readOnly: boolean;
  serverNow: string;
}

export type ReplyState = 'QUEUED' | 'SENDING' | 'SENT' | 'FAILED' | 'UNDONE';

export type ConversationEntry =
  | {
      kind: 'message';
      id: string;
      at: string;
      name: string;
      body: string;
    }
  | {
      kind: 'reply';
      id: string;
      at: string;
      staffName: string;
      mine: boolean;
      body: string;
      state: Exclude<ReplyState, 'UNDONE'>;
      after: 'keep' | 'close' | 'wait';
      sendAfter: string;
      undoUntil: string | null;
      sentAt: string | null;
    }
  | {
      kind: 'note';
      id: string;
      at: string;
      staffName: string;
      mine: boolean;
      body: string;
    };

export interface HistoryLine {
  id: string;
  at: string;
  words: string;
}

export interface MessageView {
  id: string;
  number: number;
  version: number;
  topic: ContactTopic;
  status: MessageStatus;
  statusWords: string;
  outcome: MessageOutcome | null;
  urgent: boolean;
  due: DueView;
  receivedAt: string;
  sender: {
    name: string;
    email: string;
    phone: string | null;
    orderRef: string | null;
    signedIn: boolean;
    demo: boolean;
  };
  holder: HolderView | null;
  replyCount: number;
  conversation: ConversationEntry[];
  history: HistoryLine[];
  can: {
    take: boolean;
    takeOver: boolean;
    release: boolean;
    reply: boolean;
    close: boolean;
    reopen: boolean;
    spam: boolean;
    notSpam: boolean;
    note: boolean;
    assign: boolean;
  };
  readOnly: boolean;
  sendDelaySeconds: number;
  serverNow: string;
}

export interface StaffChoice {
  id: string;
  name: string;
  role: string;
}

export interface StepResult {
  version: number;
  view: MessageView;
  notice: string;
}

export interface ReplyResult extends StepResult {
  replyId: string;
  sendAfter: string;
  replayed: boolean;
}

export interface UndoResult extends StepResult {
  body: string | null;
  after: 'keep' | 'close' | null;
}

export type { CloseOutcome };
