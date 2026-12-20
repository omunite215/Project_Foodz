import 'server-only';
import { can, type Permission } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type Actor, type DbContext, runAs, runAsSystem } from '@/server/db/context';
import {
  AppError,
  conflict,
  demoReadOnly,
  forbidden,
  invalidInput,
  notFound,
  unauthenticated,
} from '@/server/errors';
import { inngest } from '@/server/jobs/client';
import { contactReplyCancelled, contactReplyToSend } from '@/server/jobs/inbox-events';
import { logger } from '@/server/logger';
import { audit } from '@/server/modules/audit/service';
import { getStoreStatus } from '@/server/modules/menu/service';
import { cleanText } from '@/server/modules/promotions/text-input';
import { addOpenMinutes } from '@/server/modules/support/rules';
import { storeClock, type StoreClock } from '@/server/modules/support/clock';
import { letterEmail, sendEmail } from '@/server/notifications/email';
import {
  emailKey,
  formatWait,
  type LimitCheck,
  takeAttempts,
  type Attempt,
} from '@/server/security/rate-limit';
import { checkTurnstile, turnstileError } from '@/server/security/turnstile';
import { displayPhone, parsePhone } from '@/lib/phone';
import { isContactTopic, type ContactTopic } from '@/lib/contact-topics';
import { replyEmailParts, replyEmailText } from '@/lib/contact-email';
import { networkHash } from './hash';
import * as repo from './repo';
import {
  checkContactFields,
  cleanBody,
  firstNameOf,
  messageBudget,
  noteProblem,
  replyProblem,
  outcomeOf,
  statusOf,
} from './rules';
import {
  assignMessageInput,
  closeMessageInput,
  type ContactSent,
  type ContactViewer,
  type ConversationEntry,
  messageIdInput,
  type MessageRow,
  type MessagesPage,
  messagesQueryInput,
  type MessageView,
  noteInput,
  releaseMessageInput,
  replyMessageInput,
  type ReplyResult,
  retryReplyInput,
  type StaffChoice,
  type StepResult,
  submitContactInput,
  takeMessageInput,
  undoReplyInput,
  type UndoResult,
  versionedMessageInput,
} from './schema';
import { historyWords, messageDue, previewOf, staleWords, statusWords } from './text';

/*
 * F14's contact form and staff inbox (brief §5). Actions → this service → repo; every write is
 * one definer function call that re-checks role, demo, pool, version and key under locks. The
 * service gathers facts and words, calls it, audits in the same transaction (never a message,
 * reply or note's words), and runs effects (Inngest) after commit.
 */

export const READ_ONLY_WORDS = 'Read-only in the demo';
export const PAGE_SIZE = 25;

type ContactVerb = NonNullable<Permission['contact']>[number];
type AuditData = Record<string, string | number | boolean | null>;

function authorize(actor: UserActor, verb: ContactVerb, write: boolean) {
  if (!can(actor.role, { contact: [verb] })) throw forbidden();
  if (write && actor.isDemo) throw demoReadOnly(READ_ONLY_WORDS);
}

const textOf = (value: unknown) => (typeof value === 'string' ? value : null);

const REPLY_STATES = ['QUEUED', 'SENDING', 'SENT', 'FAILED'] as const;
const replyStateOf = (value: string) => REPLY_STATES.find((known) => known === value) ?? 'SENDING';
const AFTER_STEPS = ['keep', 'close', 'wait'] as const;
const afterOf = (value: string) => AFTER_STEPS.find((known) => known === value) ?? 'keep';

const refusal = (
  code: AppError['code'],
  message: string,
  status: number,
  details?: Record<string, unknown>,
) => new AppError(code, message, status, details ? { details } : {});

const sendDelaySeconds = () => {
  const value = Number(process.env.CONTACT_SEND_DELAY_SECONDS ?? 10);
  return Number.isFinite(value) && value >= 3 && value <= 60 ? Math.round(value) : 10;
};

const dueScale = () => {
  const value = Number(process.env.CONTACT_DUE_SCALE ?? 1);
  return Number.isFinite(value) && value > 0 && value <= 10 ? value : 1;
};

function clockFor(topic: ContactTopic, start: Date, clock: StoreClock) {
  const budget = messageBudget(topic, dueScale());
  const dueAt = budget.urgent
    ? new Date(start.getTime() + budget.minutes * 60_000)
    : addOpenMinutes(start, budget.minutes, clock.ranges);
  return {
    dueAt,
    minutes: budget.minutes,
    amberMinutes: budget.amberMinutes,
    urgent: budget.urgent,
  };
}

/** The store's clock, or the wall when the settings can't be read (the form still works). */
async function safeClock(now = new Date()): Promise<StoreClock> {
  try {
    return await storeClock(now);
  } catch (error) {
    logger.warn({ err: error }, 'store clock unavailable for the inbox');
    return {
      now,
      timeZone: 'America/New_York',
      isOpen: true,
      ranges: [],
      opensWords: null,
      closesWords: null,
      phone: '',
      phoneDisplay: '',
    };
  }
}

// ------------------------------------------------------------------ the form (§5.1)

/** Design 7.3: a signed-in viewer's name, account email and phone. Nothing for a guest. */
export async function contactViewer(actor: Actor): Promise<ContactViewer | null> {
  if (actor.kind !== 'user') return null;
  const account = await runAs(actor, (ctx) => repo.viewerAccount(ctx, actor.userId));
  if (!account) return null;
  return {
    name: account.name,
    email: account.email,
    phone: account.phone ? displayPhone(account.phone).display : null,
    demo: account.isDemo,
  };
}

function limitedWords(retryAfterSeconds: number | undefined, phoneDisplay: string) {
  const wait = formatWait(retryAfterSeconds ?? 600);
  return phoneDisplay
    ? `You've sent a lot of messages. Try again in ${wait}, or call us on ${phoneDisplay}.`
    : `You've sent a lot of messages. Try again in ${wait}.`;
}

export interface SubmitContext {
  ip: string;
}

/**
 * S4: Turnstile, the replay check, the limits, the field rules, then `app_contact_submit`. A
 * session that doesn't match what the page was rendered for answers UNAUTHENTICATED (S3.3); a
 * key sent by another sender answers CONFLICT without spending a point.
 */
export async function submitContact(
  actor: Actor,
  request: SubmitContext,
  rawInput: unknown,
): Promise<ContactSent> {
  const input = submitContactInput.parse(rawInput);
  const signedIn = actor.kind === 'user';
  if (input.signedIn && !signedIn) {
    throw new AppError(
      'UNAUTHENTICATED',
      "You've been signed out. Add your email address, or sign in again, then send.",
      401,
    );
  }
  if (actor.kind === 'user' && actor.pendingBan) throw unauthenticated();

  const captcha = await checkTurnstile(input.captchaToken, {
    ip: request.ip,
    action: 'contact',
  });
  if (captcha !== 'passed') throw turnstileError(captcha);

  const clock = await safeClock();
  const net = networkHash(request.ip);
  const viewer = actor.kind === 'user' ? actor : null;

  const fields = checkContactFields(input, { signedIn });
  // The address the limits count: the guest's as typed (when it reads as one) or the account's.
  const account = viewer
    ? await runAs(viewer, (ctx) => repo.viewerAccount(ctx, viewer.userId))
    : null;
  const address = account?.email ?? (fields.ok ? fields.values.email : null);

  // A repeat of a key already stored answers its first result and spends nothing.
  const replay = await runAsSystem('contact replay check', (ctx) => repo.findByKey(ctx, input.key));
  if (replay) {
    // The same sender only with a readable address equal to the stored one; the answer echoes
    // the address this request sent, never the stored one (F14 security L1).
    const sent = address?.toLowerCase() ?? null;
    const sameSender =
      replay.user_id === (viewer?.userId ?? null) && sent !== null && replay.email === sent;
    if (!sameSender || sent === null) {
      throw conflict('This form was already used. Reload the page to send again.');
    }
    return {
      reference: Number(replay.number),
      firstName: firstNameOf(replay.name),
      email: sent,
      topic: isContactTopic(replay.topic) ? replay.topic : 'other',
      demo: replay.pool === 'DEMO',
      replayed: true,
    };
  }

  const checks: LimitCheck[] = [
    { policy: 'contact.submit', key: `net:${net}` },
    { policy: 'contact.submit-day', key: `net:${net}` },
    { policy: 'contact.submit-site', key: 'site' },
    ...(address ? [{ policy: 'contact.submit-address' as const, key: emailKey(address) }] : []),
  ];
  let attempt: Attempt;
  try {
    attempt = await takeAttempts(checks);
  } catch (error) {
    if (error instanceof AppError && error.code === 'RATE_LIMITED') {
      throw new AppError(
        'RATE_LIMITED',
        limitedWords(error.retryAfterSeconds, clock.phoneDisplay),
        429,
        {
          retryAfterSeconds: error.retryAfterSeconds,
        },
      );
    }
    throw error;
  }

  if (!fields.ok) {
    await attempt.refund();
    throw new AppError('MESSAGE_INVALID', 'Check the highlighted fields.', 422, {
      fieldErrors: fields.fieldErrors,
    });
  }
  const values = fields.values;
  const due = clockFor(values.topic, clock.now, clock);
  const payload = {
    key: input.key,
    topic: values.topic,
    name: values.name,
    email: values.email ?? account?.email ?? '',
    phone: values.phone,
    phoneE164: values.phoneE164,
    orderRef: values.orderRef,
    message: values.message,
    urgent: due.urgent,
    dueAt: due.dueAt.toISOString(),
    dueMinutes: due.minutes,
    amberMinutes: due.amberMinutes,
    networkHash: net,
  };
  const result = await runAs(actor, (ctx) => repo.submit(ctx, payload));
  switch (result.outcome) {
    case 'ok':
    case 'replayed':
      break;
    case 'conflict':
      await attempt.refund();
      throw conflict('This form was already used. Reload the page to send again.');
    case 'limited':
      await attempt.refund();
      throw new AppError('RATE_LIMITED', limitedWords(86_400, clock.phoneDisplay), 429, {
        retryAfterSeconds: 86_400,
      });
    default:
      await attempt.refund();
      throw forbidden();
  }
  // C15.2: a flood is someone's problem to look at; never the sender's words.
  if (attempt.consumed >= 150) logger.warn({ alert: 'contact-flood' }, 'contact form busy');
  return {
    reference: Number(result.number),
    firstName: firstNameOf(values.name),
    email: payload.email,
    topic: values.topic,
    demo: actor.kind === 'user' && actor.isDemo,
    replayed: result.outcome === 'replayed',
  };
}

// ------------------------------------------------------------------ reads (§7)

function holderOf(record: repo.MessageRecord, viewerId: string) {
  if (!record.holder_name) return null;
  return {
    id: record.holder_id,
    name: record.holder_name,
    mine: record.holder_id === viewerId,
    since: record.held_since?.toISOString() ?? null,
  };
}

function rowOf(record: repo.MessageRecord, viewerId: string, clock: StoreClock): MessageRow {
  const status = statusOf(record.status);
  return {
    id: record.id,
    number: Number(record.number),
    topic: isContactTopic(record.topic) ? record.topic : 'other',
    status,
    statusWords: statusWords(status, outcomeOf(record.outcome)),
    senderName: record.name,
    senderEmail: record.email,
    preview: previewOf(record.message),
    receivedAt: record.received_at.toISOString(),
    lastActivityAt: record.last_activity_at.toISOString(),
    urgent: record.urgent,
    due: messageDue(
      {
        status,
        dueAt: record.due_at,
        amberMinutes: record.amber_minutes ?? 120,
        urgent: record.urgent,
        closedAt: record.closed_at,
        spamAt: record.spam_at,
      },
      clock,
    ),
    holder: holderOf(record, viewerId),
    replyCount: record.reply_count,
    replyFailed: record.failed_reply_id !== null,
    demo: record.pool === 'DEMO',
  };
}

export async function getMessagesPage(actor: UserActor, rawQuery: unknown): Promise<MessagesPage> {
  authorize(actor, 'read', false);
  const parsed = messagesQueryInput.parse(rawQuery);
  const q = cleanText(parsed.q);
  if (q.length > 200)
    throw invalidInput('Search for 200 characters or fewer.', { q: ['Too long'] });
  const topic = parsed.topic && isContactTopic(parsed.topic) ? parsed.topic : null;
  const query = { tab: parsed.tab, topic, q: q.length >= 2 ? q : '', page: parsed.page };
  const clock = await safeClock();
  const phone = query.q ? parsePhone(query.q, 'US') : null;
  const { list, counts } = await runAs(actor, async (ctx) => {
    const found = await repo.listMessages(ctx, {
      ...query,
      phoneE164: phone?.e164 ?? null,
      pageSize: PAGE_SIZE,
      viewerId: actor.userId,
    });
    const tabCounts = await repo.countTabs(ctx, topic, actor.userId);
    return { list: found, counts: tabCounts };
  });
  return {
    query,
    counts,
    rows: list.rows.map((record) => rowOf(record, actor.userId, clock)),
    total: list.total,
    page: query.page,
    pageSize: PAGE_SIZE,
    pageCount: Math.max(1, Math.ceil(list.total / PAGE_SIZE)),
    readOnly: actor.isDemo,
    serverNow: new Date().toISOString(),
  };
}

async function viewIn(
  ctx: DbContext,
  actor: UserActor,
  messageId: string,
  clock: StoreClock,
): Promise<MessageView> {
  const record = await repo.findMessage(ctx, messageId);
  if (!record) throw notFound('That message');
  const replies = await repo.messageReplies(ctx, messageId);
  const notes = await repo.messageNotes(ctx, messageId);
  const events = await repo.messageEvents(ctx, messageId);
  const status = statusOf(record.status);
  const holder = holderOf(record, actor.userId);
  const staff = !actor.isDemo && can(actor.role, { contact: ['update'] });
  const live = status === 'NEW' || status === 'OPEN' || status === 'WAITING';
  const heldByOther = holder !== null && !holder.mine;
  const liveReplies = replies.filter((reply) => reply.state !== 'UNDONE');
  const pending = replies.some((reply) => reply.state === 'QUEUED' || reply.state === 'SENDING');

  const conversation: ConversationEntry[] = [
    {
      kind: 'message' as const,
      id: record.id,
      at: record.received_at.toISOString(),
      name: record.name,
      body: record.message,
    },
    ...liveReplies.map((reply) => ({
      kind: 'reply' as const,
      id: reply.id,
      at: reply.created_at.toISOString(),
      staffName: reply.staff_name,
      mine: reply.staff_id === actor.userId,
      body: reply.body ?? '',
      state: replyStateOf(reply.state),
      after: afterOf(reply.then_step),
      sendAfter: reply.send_after.toISOString(),
      undoUntil: reply.undo_until?.toISOString() ?? null,
      sentAt: reply.sent_at?.toISOString() ?? null,
    })),
    ...notes.map((entry) => ({
      kind: 'note' as const,
      id: entry.id,
      at: entry.created_at.toISOString(),
      staffName: entry.staff_name,
      mine: entry.staff_id === actor.userId,
      body: entry.body,
    })),
  ].toSorted((a, b) => (a.at === b.at ? 0 : a.at < b.at ? -1 : 1));

  return {
    id: record.id,
    number: Number(record.number),
    version: record.version,
    topic: isContactTopic(record.topic) ? record.topic : 'other',
    status,
    statusWords: statusWords(status, outcomeOf(record.outcome)),
    outcome: outcomeOf(record.outcome),
    urgent: record.urgent,
    due: messageDue(
      {
        status,
        dueAt: record.due_at,
        amberMinutes: record.amber_minutes ?? 120,
        urgent: record.urgent,
        closedAt: record.closed_at,
        spamAt: record.spam_at,
      },
      clock,
    ),
    receivedAt: record.received_at.toISOString(),
    sender: {
      name: record.name,
      email: record.email,
      phone: record.phone,
      orderRef: record.order_ref,
      signedIn: record.user_id !== null,
      demo: record.pool === 'DEMO',
    },
    holder,
    replyCount: record.reply_count,
    conversation,
    history: events.map((event) => ({
      id: event.id,
      at: event.created_at.toISOString(),
      words: historyWords({
        kind: event.kind,
        actorKind: event.actor_kind,
        actorName: event.actor_name,
        data: event.data ?? {},
      }),
    })),
    can: {
      take: staff && live && holder === null,
      takeOver: staff && live && heldByOther,
      release: staff && live && holder !== null && (holder.mine || actor.role === 'admin'),
      reply: staff && live && !heldByOther && liveReplies.length < 20 && record.pool === 'REAL',
      close: staff && live && !heldByOther,
      reopen: staff && status === 'CLOSED',
      spam: staff && live && !pending,
      notSpam: staff && status === 'SPAM',
      note: staff && status !== 'SPAM',
      assign: staff && live && can(actor.role, { contact: ['assign'] }),
    },
    readOnly: actor.isDemo,
    sendDelaySeconds: sendDelaySeconds(),
    serverNow: new Date().toISOString(),
  };
}

export async function getMessage(actor: UserActor, rawInput: unknown): Promise<MessageView> {
  authorize(actor, 'read', false);
  const { messageId } = messageIdInput.parse(rawInput);
  const clock = await safeClock();
  return runAs(actor, (ctx) => viewIn(ctx, actor, messageId, clock));
}

export async function assignableStaff(actor: UserActor): Promise<StaffChoice[]> {
  authorize(actor, 'assign', false);
  if (actor.role !== 'admin' || actor.isDemo) throw forbidden();
  return runAs(actor, (ctx) => repo.inboxStaff(ctx));
}

// ------------------------------------------------------------------ writes

/** A definer function's refusal, in words (§5, §13). */
function refuse(result: repo.Outcome): never {
  switch (result.outcome) {
    case 'forbidden':
      throw forbidden();
    case 'not-found':
      throw notFound('That message');
    case 'closed':
      throw refusal('MESSAGE_CLOSED', 'This message is closed. Reopen it first.', 409);
    case 'spam':
      throw refusal('MESSAGE_IN_SPAM', 'This message is in Spam. Mark it as not spam first.', 409);
    case 'demo-pool':
      throw refusal('DEMO_POOL', 'Messages from the demo account get no email replies.', 409);
    case 'already-taken':
      throw refusal(
        'ALREADY_TAKEN',
        `${textOf(result.holder) ?? 'Someone'} is working on this message.`,
        409,
        { holder: result.holder ?? null },
      );
    case 'not-holder':
      throw refusal(
        'NOT_HOLDER',
        `${textOf(result.holder) ?? 'Someone'} is working on this message. Take it over to carry on.`,
        409,
        { holder: result.holder ?? null },
      );
    case 'too-long':
      throw refusal(
        'CONVERSATION_TOO_LONG',
        'This conversation has 20 replies. Start a support case, or call the sender.',
        409,
      );
    case 'stale':
      throw refusal('STALE_VERSION', staleWords({ step: result.step, by: result.by }), 409, {
        by: result.by ?? null,
        at: result.at ?? null,
        step: result.step ?? null,
        latestVersion: result.latestVersion ?? null,
      });
    case 'already-sent':
      throw refusal('REPLY_ALREADY_SENT', 'This reply has already been sent.', 409);
    case 'window-over':
      throw refusal('UNDO_WINDOW_OVER', 'Too late to undo: the reply is on its way.', 409);
    case 'reply-pending':
      throw refusal(
        'INVALID_STATE',
        'A reply is about to be sent. Undo it, or wait until it has gone.',
        409,
      );
    case 'bad-assignee':
      throw invalidInput('Choose someone from the list.', {
        staffId: ['Choose someone from the list.'],
      });
    case 'invalid':
      throw invalidInput('Check what you wrote.');
    case 'conflict':
      throw conflict('That was already sent with another message. Reload and try again.');
    case 'invalid-state':
    default:
      throw refusal('INVALID_STATE', 'This message changed. Reload to see where it stands.', 409);
  }
}

async function step(
  actor: UserActor,
  messageId: string,
  work: (ctx: DbContext) => Promise<{
    result: repo.Outcome;
    audit?: { action: string; data?: AuditData };
    notice: string;
  }>,
): Promise<StepResult & { result: repo.Outcome }> {
  const clock = await safeClock();
  return runAs(actor, async (ctx) => {
    const done = await work(ctx);
    if (done.result.outcome !== 'ok') refuse(done.result);
    if (done.audit) {
      await audit(ctx, {
        action: done.audit.action,
        targetType: 'contact_message',
        targetId: messageId,
        data: done.audit.data,
      });
    }
    const view = await viewIn(ctx, actor, messageId, clock);
    return { version: view.version, view, notice: done.notice, result: done.result };
  });
}

export async function takeMessage(actor: UserActor, rawInput: unknown): Promise<StepResult> {
  authorize(actor, 'update', true);
  const input = takeMessageInput.parse(rawInput);
  const { result: _result, ...rest } = await step(actor, input.messageId, async (ctx) => {
    const result = await repo.take(ctx, input.messageId, input.expectedVersion, input.takeOver);
    const over = result.step === 'taken-over';
    return {
      result,
      audit:
        result.step === 'none'
          ? undefined
          : over
            ? { action: 'contact.taken-over', data: { from: textOf(result.from) } }
            : { action: 'contact.taken' },
      notice: over ? "You've taken over this message." : "You're working on this message.",
    };
  });
  return rest;
}

export async function releaseMessage(actor: UserActor, rawInput: unknown): Promise<StepResult> {
  authorize(actor, 'update', true);
  const input = releaseMessageInput.parse(rawInput);
  const { result: _result, ...rest } = await step(actor, input.messageId, async (ctx) => ({
    result: await repo.release(ctx, input.messageId, input.expectedVersion),
    audit: { action: 'contact.released' },
    notice: 'Released. It is back in Open for anyone to take.',
  }));
  return rest;
}

export async function assignMessage(actor: UserActor, rawInput: unknown): Promise<StepResult> {
  authorize(actor, 'assign', true);
  if (actor.role !== 'admin') throw forbidden();
  const input = assignMessageInput.parse(rawInput);
  const { result: _result, ...rest } = await step(actor, input.messageId, async (ctx) => {
    const result = await repo.assign(ctx, input.messageId, input.expectedVersion, input.staffId);
    return {
      result,
      audit: { action: 'contact.assigned', data: { to: input.staffId } },
      notice: `Assigned to ${textOf(result.to) ?? 'them'}.`,
    };
  });
  return rest;
}

export async function replyMessage(actor: UserActor, rawInput: unknown): Promise<ReplyResult> {
  authorize(actor, 'update', true);
  const input = replyMessageInput.parse(rawInput);
  const body = cleanBody(input.body);
  const problem = replyProblem(body);
  if (problem) throw invalidInput(problem, { body: [problem] });
  const done = await step(actor, input.messageId, async (ctx) => {
    const result = await repo.reply(ctx, {
      id: input.messageId,
      expected: input.expectedVersion,
      body,
      after: input.after,
      key: input.key,
      delaySeconds: sendDelaySeconds(),
    });
    if (result.outcome === 'ok' && result.replayed) return { result, notice: 'Reply queued.' };
    if (result.outcome === 'ok' && result.took) {
      await audit(ctx, {
        action: 'contact.taken',
        targetType: 'contact_message',
        targetId: input.messageId,
      });
    }
    return {
      result,
      audit: {
        action: 'contact.reply-queued',
        data: { replyId: textOf(result.replyId), after: input.after },
      },
      notice:
        input.after === 'close'
          ? 'Sending, then closing. You can undo for a few seconds.'
          : 'Sending. You can undo for a few seconds.',
    };
  });
  const replyId = String(done.result.replyId);
  const at = String(done.result.sendAfter);
  if (!done.result.replayed) await queueSend(replyId, input.messageId, at);
  return {
    version: done.version,
    view: done.view,
    notice: done.notice,
    replyId,
    sendAfter: at,
    replayed: Boolean(done.result.replayed),
  };
}

async function queueSend(replyId: string, messageId: string, sendAfter: string) {
  try {
    await inngest.send(
      contactReplyToSend.create(
        { replyId, messageId, attempt: 0, sendAfter },
        { id: `reply-${replyId}-${sendAfter}` },
      ),
    );
  } catch (error) {
    logger.error({ err: error, replyId }, 'could not queue a contact reply');
  }
}

/**
 * F14 I2: a reply still queued a minute after its time lost its send event (Inngest was
 * unreachable when it was queued), so it is queued again. The event id is the first one's, so a
 * job that exists isn't doubled, and the claim sends a reply once whatever runs it.
 */
export async function sweepQueuedReplies(now = new Date()): Promise<number> {
  const overdue = await runAsSystem('contact reply sweep', (ctx) =>
    repo.overdueReplies(ctx, new Date(now.getTime() - 60_000), 50),
  );
  await Promise.all(
    overdue.map((reply) => queueSend(reply.id, reply.messageId, reply.sendAfter.toISOString())),
  );
  return overdue.length;
}

export async function undoReply(actor: UserActor, rawInput: unknown): Promise<UndoResult> {
  authorize(actor, 'update', true);
  const { replyId } = undoReplyInput.parse(rawInput);
  const clock = await safeClock();
  const outcome = await runAs(actor, async (ctx) => {
    const messageId = await repo.replyMessageId(ctx, replyId);
    if (!messageId) throw notFound('That reply');
    const result = await repo.undoReply(ctx, replyId);
    if (result.outcome !== 'ok') refuse(result);
    if (!result.replayed) {
      await audit(ctx, {
        action: 'contact.reply-undone',
        targetType: 'contact_message',
        targetId: messageId,
        data: { replyId },
      });
    }
    const view = await viewIn(ctx, actor, messageId, clock);
    return { result, view };
  });
  try {
    await inngest.send(contactReplyCancelled.create({ replyId }));
  } catch (error) {
    // The send step checks the reply's state first, so an undone reply never leaves anyway.
    logger.warn({ err: error, replyId }, 'could not cancel a contact reply job');
  }
  const after = outcome.result.then;
  return {
    version: outcome.view.version,
    view: outcome.view,
    notice: 'Reply undone. Your words are back in the box.',
    body: typeof outcome.result.body === 'string' ? outcome.result.body : null,
    after: after === 'close' || after === 'keep' ? after : null,
  };
}

export async function retryReply(actor: UserActor, rawInput: unknown): Promise<StepResult> {
  authorize(actor, 'update', true);
  const input = retryReplyInput.parse(rawInput);
  const done = await step(actor, input.messageId, async (ctx) => {
    const owner = await repo.replyMessageId(ctx, input.replyId);
    if (owner !== input.messageId) throw notFound('That reply');
    return {
      result: await repo.retryReply(ctx, input.replyId, input.expectedVersion),
      audit: { action: 'contact.reply-queued', data: { replyId: input.replyId, retry: true } },
      notice: 'Sending again.',
    };
  });
  await queueSend(input.replyId, input.messageId, String(done.result.sendAfter));
  const { result: _result, ...rest } = done;
  return rest;
}

export async function addNote(actor: UserActor, rawInput: unknown): Promise<StepResult> {
  authorize(actor, 'update', true);
  const input = noteInput.parse(rawInput);
  const body = cleanBody(input.body);
  const problem = noteProblem(body);
  if (problem) throw invalidInput(problem, { body: [problem] });
  // A note is a conversation entry, not an audited step (A172), and moves no version.
  const { result: _result, ...rest } = await step(actor, input.messageId, async (ctx) => ({
    result: await repo.note(ctx, input.messageId, body, input.key),
    notice: 'Note added. Only staff can see it.',
  }));
  return rest;
}

export async function closeMessage(actor: UserActor, rawInput: unknown): Promise<StepResult> {
  authorize(actor, 'update', true);
  const input = closeMessageInput.parse(rawInput);
  const { result: _result, ...rest } = await step(actor, input.messageId, async (ctx) => ({
    result: await repo.close(ctx, input.messageId, input.expectedVersion, input.outcome),
    audit: { action: 'contact.closed', data: { outcome: input.outcome } },
    notice: 'Closed.',
  }));
  return rest;
}

async function topicOf(actor: UserActor, messageId: string): Promise<ContactTopic> {
  const record = await runAs(actor, (ctx) => repo.findMessage(ctx, messageId));
  if (!record) throw notFound('That message');
  return isContactTopic(record.topic) ? record.topic : 'other';
}

export async function reopenMessage(actor: UserActor, rawInput: unknown): Promise<StepResult> {
  authorize(actor, 'update', true);
  const input = versionedMessageInput.parse(rawInput);
  const clock = await safeClock();
  const due = clockFor(await topicOf(actor, input.messageId), clock.now, clock);
  const { result: _result, ...rest } = await step(actor, input.messageId, async (ctx) => ({
    result: await repo.reopen(ctx, input.messageId, input.expectedVersion, due),
    audit: { action: 'contact.reopened', data: { by: 'staff' } },
    notice: "Reopened. You're working on it, with a fresh due time.",
  }));
  return rest;
}

export async function markSpam(actor: UserActor, rawInput: unknown): Promise<StepResult> {
  authorize(actor, 'update', true);
  const input = versionedMessageInput.parse(rawInput);
  const { result: _result, ...rest } = await step(actor, input.messageId, async (ctx) => ({
    result: await repo.spam(ctx, input.messageId, input.expectedVersion),
    audit: { action: 'contact.spam', data: { how: 'staff' } },
    notice: 'Moved to Spam.',
  }));
  return rest;
}

export async function notSpam(actor: UserActor, rawInput: unknown): Promise<StepResult> {
  authorize(actor, 'update', true);
  const input = versionedMessageInput.parse(rawInput);
  const clock = await safeClock();
  const record = await runAs(actor, (ctx) => repo.findMessage(ctx, input.messageId));
  if (!record) throw notFound('That message');
  const topic = isContactTopic(record.topic) ? record.topic : 'other';
  // A173.2: the clock counts from when it arrived.
  const due = clockFor(topic, record.received_at, clock);
  const { result: _result, ...rest } = await step(actor, input.messageId, async (ctx) => ({
    result: await repo.notSpam(ctx, input.messageId, input.expectedVersion, due),
    audit: { action: 'contact.not-spam' },
    notice: 'Back in Open.',
  }));
  return rest;
}

// ------------------------------------------------------------------ the send step (§9.4)

/** Claims a due reply and emails it; answers 'sent', 'skipped' or throws to retry. */
export async function sendReplyStep(replyId: string): Promise<'sent' | 'skipped'> {
  const claim = await runAsSystem('contact reply claim', (ctx) => repo.claimReply(ctx, replyId));
  // Woken a moment before the database's clock says it's due: throw, and the step runs again.
  if (claim.early === true) throw new Error('contact reply not due yet');
  if (claim.outcome !== 'ok') return 'skipped';
  // The store's details sign the email; without them it still goes, signed "Foodz".
  const status = await getStoreStatus().catch((error: unknown) => {
    logger.warn({ err: error, replyId }, 'store details unavailable for a contact reply');
    return null;
  });
  const parts = replyEmailParts({
    number: Number(claim.number),
    topic: isContactTopic(claim.topic) ? claim.topic : 'other',
    receivedAt: String(claim.receivedAt),
    timeZone: status?.timeZone ?? 'America/New_York',
    store: {
      name: status?.store.name ?? 'Foodz',
      addressShort: status?.store.addressText.split('\n')[0] ?? '',
      phoneDisplay: status ? displayPhone(status.store.phone).display : '',
      contactEmail: status?.store.email ?? '',
    },
    body: textOf(claim.body) ?? '',
  });
  const letter = letterEmail({
    heading: parts.heading,
    paragraphs: [parts.context, { preformatted: parts.staffText }, parts.signOff],
    footer: [parts.howToAnswer, parts.didntWrite],
  });
  const site = (() => {
    try {
      return new URL(process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost').hostname;
    } catch {
      return 'foodz.local';
    }
  })();
  const sent = await sendEmail({
    to: String(claim.email),
    subject: parts.subject,
    text: replyEmailText(parts),
    html: letter.html,
    replyTo: parts.replyTo || undefined,
    messageId: `<contact-reply-${replyId}@${site}>`,
  });
  await runAsSystem('contact reply sent', (ctx) =>
    repo.replySent(ctx, replyId, sent.providerMessageId ?? `contact-reply-${replyId}`),
  );
  return 'sent';
}

export async function failReplyStep(replyId: string, code: string) {
  const result = await runAsSystem('contact reply failed', (ctx) =>
    repo.replyFailed(ctx, replyId, code),
  );
  if (result.outcome === 'ok') {
    logger.warn({ alert: 'contact-reply-failed', replyId }, 'a contact reply could not be sent');
  }
  return result.outcome;
}
