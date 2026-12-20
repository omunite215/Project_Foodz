import 'server-only';
import { Prisma } from '@/server/db/generated/client';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import type { MessageTab } from './schema';

/*
 * F14's contact data. Reads go through row-level security (staff see REAL rows, the demo admin
 * samples and DEMO rows, nobody else anything); every write is one definer function call, one
 * query at a time on the transaction.
 */

export interface Outcome {
  outcome: string;
  [key: string]: unknown;
}

const first = (rows: { r: Outcome }[]): Outcome => rows[0]?.r ?? { outcome: 'not-found' };

// ------------------------------------------------------------------ reads

export interface MessageRecord {
  id: string;
  number: bigint;
  topic: string;
  name: string;
  email: string;
  phone: string | null;
  order_ref: string | null;
  message: string;
  user_id: string | null;
  pool: string;
  status: string;
  outcome: string | null;
  urgent: boolean;
  due_at: Date | null;
  amber_minutes: number | null;
  received_at: Date;
  last_activity_at: Date;
  closed_at: Date | null;
  spam_at: Date | null;
  reply_count: number;
  version: number;
  holder_id: string | null;
  holder_name: string | null;
  held_since: Date | null;
  failed_reply_id: string | null;
}

const MESSAGE_COLUMNS = Prisma.sql`m.id::text AS id, m.number, m.topic, m.name, m.email, m.phone,
  m.order_ref, m.message, m.user_id::text AS user_id, m.pool, m.status, m.outcome, m.urgent,
  m.due_at, m.amber_minutes, m.received_at, m.last_activity_at, m.closed_at, m.spam_at,
  m.reply_count, m.version, s.holder_id::text AS holder_id, s.holder_name, s.held_since,
  s.failed_reply_id::text AS failed_reply_id`;

export interface ListFilter {
  tab: MessageTab;
  topic: string | null;
  q: string;
  phoneE164: string | null;
  page: number;
  pageSize: number;
  viewerId: string;
}

function tabWhere(tab: MessageTab, viewerId: string) {
  switch (tab) {
    case 'mine':
      return Prisma.sql`m.status IN ('NEW', 'OPEN', 'WAITING') AND s.holder_id = ${viewerId}::uuid`;
    case 'closed':
      return Prisma.sql`m.status = 'CLOSED'`;
    case 'spam':
      return Prisma.sql`m.status = 'SPAM'`;
    case 'open':
    default:
      return Prisma.sql`m.status IN ('NEW', 'OPEN', 'WAITING')`;
  }
}

function tabOrder(tab: MessageTab) {
  switch (tab) {
    case 'closed':
      return Prisma.sql`m.closed_at DESC NULLS LAST, m.number DESC`;
    case 'spam':
      return Prisma.sql`m.spam_at DESC NULLS LAST, m.number DESC`;
    default:
      return Prisma.sql`m.urgent DESC, m.due_at ASC NULLS LAST, m.received_at ASC, m.number ASC`;
  }
}

/** The search: words in the sender's text (never a LIKE built from input), a number, a phone. */
function searchWhere(q: string, phoneE164: string | null) {
  if (!q) return Prisma.sql`true`;
  const parts = [
    Prisma.sql`m.search @@ websearch_to_tsquery('simple', foodz_unaccent(lower(${q})))`,
  ];
  if (/^\d{1,12}$/.test(q)) parts.push(Prisma.sql`m.number = ${BigInt(q)}`);
  if (phoneE164) parts.push(Prisma.sql`m.phone_e164 = ${phoneE164}`);
  return Prisma.sql`(${Prisma.join(parts, ' OR ')})`;
}

export async function listMessages(ctx: DbContext, filter: ListFilter) {
  const where = Prisma.join(
    [
      tabWhere(filter.tab, filter.viewerId),
      filter.topic ? Prisma.sql`m.topic = ${filter.topic}` : Prisma.sql`true`,
      searchWhere(filter.q, filter.phoneE164),
    ],
    ' AND ',
  );
  const rows = await db(ctx).$queryRaw<MessageRecord[]>`
    SELECT ${MESSAGE_COLUMNS}
    FROM contact_messages m LEFT JOIN contact_message_staff s ON s.message_id = m.id
    WHERE ${where}
    ORDER BY ${tabOrder(filter.tab)}
    LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`;
  const totals = await db(ctx).$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n
    FROM contact_messages m LEFT JOIN contact_message_staff s ON s.message_id = m.id
    WHERE ${where}`;
  return { rows, total: totals[0]?.n ?? 0 };
}

/** Tab counts, with the topic filter but not the search (design 2.1). */
export async function countTabs(ctx: DbContext, topic: string | null, viewerId: string) {
  const rows = await db(ctx).$queryRaw<
    { open: number; mine: number; closed: number; spam: number }[]
  >`
    SELECT
      count(*) FILTER (WHERE m.status IN ('NEW', 'OPEN', 'WAITING'))::int AS open,
      count(*) FILTER (WHERE m.status IN ('NEW', 'OPEN', 'WAITING') AND s.holder_id = ${viewerId}::uuid)::int AS mine,
      count(*) FILTER (WHERE m.status = 'CLOSED')::int AS closed,
      count(*) FILTER (WHERE m.status = 'SPAM')::int AS spam
    FROM contact_messages m LEFT JOIN contact_message_staff s ON s.message_id = m.id
    WHERE ${topic ? Prisma.sql`m.topic = ${topic}` : Prisma.sql`true`}`;
  return rows[0] ?? { open: 0, mine: 0, closed: 0, spam: 0 };
}

export async function findMessage(ctx: DbContext, id: string): Promise<MessageRecord | null> {
  const rows = await db(ctx).$queryRaw<MessageRecord[]>`
    SELECT ${MESSAGE_COLUMNS}
    FROM contact_messages m LEFT JOIN contact_message_staff s ON s.message_id = m.id
    WHERE m.id = ${id}::uuid`;
  return rows[0] ?? null;
}

export interface ReplyRecord {
  id: string;
  body: string | null;
  state: string;
  then_step: string;
  send_after: Date;
  undo_until: Date | null;
  sent_at: Date | null;
  staff_id: string | null;
  staff_name: string;
  created_at: Date;
}

export function messageReplies(ctx: DbContext, id: string) {
  return db(ctx).$queryRaw<ReplyRecord[]>`
    SELECT id::text AS id, body, state, then_step, send_after, undo_until, sent_at,
      staff_id::text AS staff_id, staff_name, created_at
    FROM contact_replies WHERE message_id = ${id}::uuid ORDER BY created_at, id`;
}

export interface NoteRecord {
  id: string;
  body: string;
  staff_id: string | null;
  staff_name: string;
  created_at: Date;
}

export function messageNotes(ctx: DbContext, id: string) {
  return db(ctx).$queryRaw<NoteRecord[]>`
    SELECT id::text AS id, body, staff_id::text AS staff_id, staff_name, created_at
    FROM contact_notes WHERE message_id = ${id}::uuid ORDER BY created_at, id`;
}

export interface EventRecord {
  id: string;
  kind: string;
  actor_kind: string;
  actor_name: string | null;
  data: Record<string, unknown>;
  created_at: Date;
}

export function messageEvents(ctx: DbContext, id: string) {
  return db(ctx).$queryRaw<EventRecord[]>`
    SELECT id::text AS id, kind, actor_kind, actor_name, data, created_at
    FROM contact_events WHERE message_id = ${id}::uuid ORDER BY created_at DESC, seq DESC LIMIT 100`;
}

/** The form's replay check (as the system): the message a key already made, if any. */
export async function findByKey(ctx: DbContext, key: string) {
  const rows = await db(ctx).$queryRaw<
    {
      number: bigint;
      name: string;
      email: string;
      topic: string;
      pool: string;
      user_id: string | null;
    }[]
  >`SELECT number, name, email, topic, pool, user_id::text AS user_id
    FROM contact_messages WHERE idempotency_key = ${key}::uuid`;
  return rows[0] ?? null;
}

export function inboxStaff(ctx: DbContext) {
  return db(ctx).$queryRaw<{ id: string; name: string; role: string }[]>`
    SELECT id::text AS id, name, role FROM app_inbox_staff()`;
}

export function viewerAccount(ctx: DbContext, userId: string) {
  return db(ctx).user.findUnique({
    where: { id: userId },
    select: { name: true, email: true, phone: true, isDemo: true },
  });
}

/** A reply's message, for Undo and Try again (staff only, under RLS). */
export async function replyMessageId(ctx: DbContext, replyId: string) {
  const rows = await db(ctx).$queryRaw<{ message_id: string }[]>`
    SELECT message_id::text AS message_id FROM contact_replies WHERE id = ${replyId}::uuid`;
  return rows[0]?.message_id ?? null;
}

// ------------------------------------------------------------------ writes (definer functions)

export async function submit(ctx: DbContext, payload: Record<string, unknown>) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_submit(${JSON.stringify(payload)}::jsonb) AS r`,
  );
}

export async function take(ctx: DbContext, id: string, expected: number, takeOver: boolean) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_take(${id}::uuid, ${expected}, ${takeOver}) AS r`,
  );
}

export async function release(ctx: DbContext, id: string, expected: number) {
  return first(await db(ctx).$queryRaw`SELECT app_contact_release(${id}::uuid, ${expected}) AS r`);
}

export async function assign(ctx: DbContext, id: string, expected: number, staffId: string) {
  return first(
    await db(ctx)
      .$queryRaw`SELECT app_contact_assign(${id}::uuid, ${expected}, ${staffId}::uuid) AS r`,
  );
}

export async function reply(
  ctx: DbContext,
  input: {
    id: string;
    expected: number;
    body: string;
    after: string;
    key: string;
    delaySeconds: number;
  },
) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_reply(${input.id}::uuid, ${input.expected},
      ${input.body}, ${input.after}, ${input.key}::uuid, ${input.delaySeconds}::integer) AS r`,
  );
}

export async function undoReply(ctx: DbContext, replyId: string) {
  return first(await db(ctx).$queryRaw`SELECT app_contact_reply_undo(${replyId}::uuid) AS r`);
}

export async function retryReply(ctx: DbContext, replyId: string, expected: number) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_reply_retry(${replyId}::uuid, ${expected}) AS r`,
  );
}

export async function note(ctx: DbContext, id: string, body: string, key: string) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_note(${id}::uuid, ${body}, ${key}::uuid) AS r`,
  );
}

export async function close(ctx: DbContext, id: string, expected: number, outcome: string) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_close(${id}::uuid, ${expected}, ${outcome}) AS r`,
  );
}

export interface Clock {
  dueAt: Date;
  minutes: number;
  amberMinutes: number;
}

export async function reopen(ctx: DbContext, id: string, expected: number, clock: Clock) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_reopen(${id}::uuid, ${expected},
      app_utc(${clock.dueAt.toISOString()}), ${clock.minutes}, ${clock.amberMinutes}) AS r`,
  );
}

export async function spam(ctx: DbContext, id: string, expected: number) {
  return first(await db(ctx).$queryRaw`SELECT app_contact_spam(${id}::uuid, ${expected}) AS r`);
}

export async function notSpam(ctx: DbContext, id: string, expected: number, clock: Clock) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_not_spam(${id}::uuid, ${expected},
      app_utc(${clock.dueAt.toISOString()}), ${clock.minutes}, ${clock.amberMinutes}) AS r`,
  );
}

// ------------------------------------------------------------------ the send step (system)

/** Replies still queued after `before`: their send event never reached a job (F14 I2). */
export function overdueReplies(ctx: DbContext, before: Date, limit: number) {
  return db(ctx).contactReply.findMany({
    where: { state: 'QUEUED', sendAfter: { lt: before } },
    select: { id: true, messageId: true, sendAfter: true },
    orderBy: { sendAfter: 'asc' },
    take: limit,
  });
}

export async function claimReply(ctx: DbContext, replyId: string) {
  return first(await db(ctx).$queryRaw`SELECT app_contact_reply_claim(${replyId}::uuid) AS r`);
}

export async function replySent(ctx: DbContext, replyId: string, providerId: string) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_reply_sent(${replyId}::uuid, ${providerId}) AS r`,
  );
}

export async function replyFailed(ctx: DbContext, replyId: string, code: string) {
  return first(
    await db(ctx).$queryRaw`SELECT app_contact_reply_failed(${replyId}::uuid, ${code}) AS r`,
  );
}
