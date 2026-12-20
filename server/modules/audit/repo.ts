import 'server-only';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import { Prisma } from '@/server/db/generated/client';

export interface AuditEntry {
  action: string;
  targetType: string;
  targetId?: string;
  data?: Prisma.InputJsonValue;
  ip?: string;
  userAgent?: string;
}

/**
 * One tagged INSERT without RETURNING (F18 §7.2): a signed-out session can't read the row it
 * adds, so the id is never read back. The fill trigger sets the time, the subject and the demo
 * marks; an unknown client address is stored as NULL, never `unknown`.
 */
export async function insertAuditEntry(ctx: DbContext, entry: AuditEntry) {
  const actor = ctx.actor;
  const actorId = actor.kind === 'user' ? actor.userId : null;
  const actorRole = actor.kind === 'user' ? actor.role : actor.kind;
  const data = entry.data === undefined ? null : JSON.stringify(entry.data);
  const ip = entry.ip && entry.ip !== 'unknown' ? entry.ip : null;
  await db(ctx).$executeRaw`
    INSERT INTO audit_logs (actor_id, actor_role, action, target_type, target_id, data, ip, user_agent)
    VALUES (${actorId}::uuid, ${actorRole}, ${entry.action}, ${entry.targetType}, ${entry.targetId ?? null},
      ${data}::jsonb, ${ip}, ${entry.userAgent ?? null})`;
}

/** True when an entry for this action and target already carries `data[key] === value`. */
export async function hasAuditEntry(
  ctx: DbContext,
  entry: { action: string; targetId: string; key: string; value: string },
) {
  const row = await db(ctx).auditLog.findFirst({
    where: {
      action: entry.action,
      targetId: entry.targetId,
      data: { path: [entry.key], equals: entry.value },
    },
    select: { id: true },
  });
  return row !== null;
}

// ------------------------------------------------------------------ the viewer (F18 §4)

/** A listed entry. Lists never select `ip` or `user_agent` (§5.1; a unit test reads this SQL). */
export interface AuditListRow {
  id: bigint;
  actorId: string | null;
  actorRole: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  subjectId: string | null;
  data: unknown;
  createdAt: Date;
}

export const LIST_COLUMNS = Prisma.sql`a.id, a.actor_id::text AS "actorId", a.actor_role AS "actorRole", a.action,
  a.target_type AS "targetType", a.target_id AS "targetId", a.subject_id::text AS "subjectId", a.data,
  a.created_at AS "createdAt"`;

export interface ListFilter {
  /** Actions to match (a category filter); null for all. */
  actions: string[] | null;
  person:
    | { kind: 'account'; id: string; side: 'either' | 'by' | 'about' }
    | { kind: 'anonymous' }
    | { kind: 'system' }
    | null;
  dates: { preset: 'today' | 'yesterday' | '7d' | '30d' } | { from: string; to: string };
  search:
    | { kind: 'order'; orderId: string; caseIds: string[] }
    | { kind: 'case'; caseId: string }
    | { kind: 'entry'; entryId: bigint }
    | null;
  before: { at: Date; id: bigint } | null;
}

function whereOf(filter: ListFilter) {
  const parts: Prisma.Sql[] = [Prisma.sql`a.created_at >= app_audit_floor(now())`];
  const today = Prisma.sql`app_store_date(app_now())`;
  const dates = filter.dates;
  if ('preset' in dates) {
    const days = { today: 0, yesterday: 1, '7d': 6, '30d': 29 }[dates.preset];
    parts.push(Prisma.sql`a.created_at >= app_store_day_start(${today} - ${days}::int)`);
    if (dates.preset === 'yesterday') {
      parts.push(Prisma.sql`a.created_at < app_store_day_start(${today})`);
    }
  } else {
    parts.push(Prisma.sql`a.created_at >= app_store_day_start(${dates.from}::date)`);
    parts.push(Prisma.sql`a.created_at < app_store_day_start(${dates.to}::date + 1)`);
  }
  if (filter.actions) parts.push(Prisma.sql`a.action = ANY(${filter.actions}::text[])`);
  const person = filter.person;
  if (person?.kind === 'anonymous') parts.push(Prisma.sql`a.actor_role = 'anonymous'`);
  if (person?.kind === 'system') parts.push(Prisma.sql`a.actor_role = 'system'`);
  if (person?.kind === 'account') {
    if (person.side === 'by') parts.push(Prisma.sql`a.actor_id = ${person.id}::uuid`);
    else if (person.side === 'about') parts.push(Prisma.sql`a.subject_id = ${person.id}::uuid`);
    else {
      parts.push(
        Prisma.sql`(a.actor_id = ${person.id}::uuid OR a.subject_id = ${person.id}::uuid)`,
      );
    }
  }
  const search = filter.search;
  if (search?.kind === 'entry') parts.push(Prisma.sql`a.id = ${search.entryId}`);
  if (search?.kind === 'case') {
    parts.push(Prisma.sql`((a.target_type = 'support_case' AND a.target_id = ${search.caseId})
      OR a.data @> ${JSON.stringify({ caseId: search.caseId })}::jsonb)`);
  }
  if (search?.kind === 'order') {
    parts.push(Prisma.sql`((a.target_type = 'order' AND a.target_id = ${search.orderId})
      OR a.data @> ${JSON.stringify({ orderId: search.orderId })}::jsonb
      OR (a.target_type = 'support_case' AND a.target_id = ANY(${search.caseIds}::text[])))`);
  }
  return parts;
}

/** One page, newest first: `limit` rows after the cursor `(created_at, id) <`. */
export async function listEntries(ctx: DbContext, filter: ListFilter, limit: number) {
  const parts = whereOf(filter);
  if (filter.before) {
    parts.push(Prisma.sql`(a.created_at, a.id) < (${filter.before.at}, ${filter.before.id})`);
  }
  return db(ctx).$queryRaw<AuditListRow[]>`
    SELECT ${LIST_COLUMNS} FROM audit_logs a
    WHERE ${Prisma.join(parts, ' AND ')}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT ${limit}`;
}

/** The view's count, capped (the export's size check). */
export async function countEntries(ctx: DbContext, filter: ListFilter, cap: number) {
  const rows = await db(ctx).$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM (
      SELECT 1 FROM audit_logs a WHERE ${Prisma.join(whereOf(filter), ' AND ')} LIMIT ${cap + 1}
    ) capped`;
  return rows[0]?.count ?? 0;
}

/**
 * One entry. Its network details come only through `app_audit_network` (security review L2):
 * a real admin, inside the network floor (§1.6); `foodz_app` can't select the two columns.
 */
export async function findEntry(ctx: DbContext, id: bigint) {
  const rows = await db(ctx).$queryRaw<
    (AuditListRow & {
      ip: string | null;
      userAgent: string | null;
      networkKept: boolean;
    })[]
  >`
    SELECT ${LIST_COLUMNS}, n.ip, n.user_agent AS "userAgent",
      a.created_at >= app_audit_network_floor(now()) AS "networkKept"
    FROM audit_logs a
    LEFT JOIN LATERAL app_audit_network(a.id) n ON true
    WHERE a.id = ${id} AND a.created_at >= app_audit_floor(now())`;
  return rows[0] ?? null;
}

/** One name lookup per page (§1.5): masked by the directory view for the demo admin. */
export function findPeople(ctx: DbContext, ids: string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return db(ctx).$queryRaw<
    {
      id: string;
      name: string;
      role: string;
      isDemo: boolean;
      isSample: boolean;
      deleted: boolean;
    }[]
  >`
    SELECT d.id::text AS id, d.name, d.role, d.is_demo AS "isDemo", d.is_sample AS "isSample",
      d.deleted_at IS NOT NULL AS deleted
    FROM user_directory d WHERE d.id = ANY(${ids}::uuid[])`;
}

export async function findOrderByNumber(ctx: DbContext, number: string) {
  const rows = await db(ctx).$queryRaw<{ id: string; number: string; caseIds: string[] }[]>`
    SELECT o.id::text AS id, o.number,
      coalesce(array_agg(c.id::text) FILTER (WHERE c.id IS NOT NULL), '{}') AS "caseIds"
    FROM orders o LEFT JOIN support_cases c ON c.order_id = o.id
    WHERE o.number = ${number} GROUP BY o.id`;
  return rows[0] ?? null;
}

export async function findOrderById(ctx: DbContext, id: string) {
  const rows = await db(ctx).$queryRaw<{ id: string; number: string; caseIds: string[] }[]>`
    SELECT o.id::text AS id, o.number,
      coalesce(array_agg(c.id::text) FILTER (WHERE c.id IS NOT NULL), '{}') AS "caseIds"
    FROM orders o LEFT JOIN support_cases c ON c.order_id = o.id
    WHERE o.id = ${id}::uuid GROUP BY o.id`;
  return rows[0] ?? null;
}

export async function findCaseByNumber(ctx: DbContext, number: bigint) {
  const rows = await db(ctx).$queryRaw<{ id: string }[]>`
    SELECT c.id::text AS id FROM support_cases c WHERE c.number = ${number}`;
  return rows[0] ?? null;
}

/** Order numbers and case numbers for the About column, one read per page. */
export async function findAboutFacts(ctx: DbContext, orderIds: string[], caseIds: string[]) {
  const orders =
    orderIds.length > 0
      ? await db(ctx).$queryRaw<{ id: string; number: string }[]>`
          SELECT o.id::text AS id, o.number FROM orders o WHERE o.id = ANY(${orderIds}::uuid[])`
      : [];
  const cases =
    caseIds.length > 0
      ? await db(ctx).$queryRaw<{ id: string; number: bigint }[]>`
          SELECT c.id::text AS id, c.number FROM support_cases c WHERE c.id = ANY(${caseIds}::uuid[])`
      : [];
  return { orders, cases };
}

/** Staff by name (case- and accent-insensitive contains), at most 8, deleted left out. */
export function findStaffByName(ctx: DbContext, text: string, roles: string[], demoOnly: boolean) {
  const pattern = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return db(ctx).$queryRaw<{ id: string; name: string; role: string }[]>`
    SELECT d.id::text AS id, d.name, d.role FROM user_directory d
    WHERE d.role = ANY(${roles}::text[]) AND d.deleted_at IS NULL
      AND lower(foodz_unaccent(d.name)) LIKE lower(foodz_unaccent(${pattern}))
      AND (NOT ${demoOnly} OR d.is_demo OR d.is_sample)
    ORDER BY d.name LIMIT 8`;
}

/** The last cleanup's entry, inside the line. */
export async function findLastRetentionRun(ctx: DbContext) {
  const rows = await db(ctx).$queryRaw<
    { createdAt: Date; removed: number | null; cleared: number | null }[]
  >`
    SELECT a.created_at AS "createdAt", (a.data->>'removed')::int AS removed,
      (a.data->>'cleared')::int AS cleared
    FROM audit_logs a
    WHERE a.action = 'audit.retention-run' AND a.created_at >= app_audit_floor(now())
    ORDER BY a.created_at DESC, a.id DESC LIMIT 1`;
  return rows[0] ?? null;
}

export async function findCaseNumber(ctx: DbContext, id: string) {
  const rows = await db(ctx).$queryRaw<{ number: bigint }[]>`
    SELECT c.number FROM support_cases c WHERE c.id = ${id}::uuid`;
  return rows[0]?.number ?? null;
}

/** One cleanup batch: entries past the 13-month line go, network details past 90 days clear. */
export async function retentionBatch(ctx: DbContext, asOf: Date, limit: number) {
  const rows = await db(ctx).$queryRaw<
    { removed: number; cleared: number; floor: Date; networkFloor: Date }[]
  >`
    SELECT removed, cleared, floor, network_floor AS "networkFloor"
    FROM app_audit_retention(${asOf}, ${limit})`;
  const row = rows[0];
  if (!row) throw new Error('The audit cleanup answered nothing.');
  return row;
}
