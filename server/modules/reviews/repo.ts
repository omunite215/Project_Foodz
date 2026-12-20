import 'server-only';
import { Prisma } from '@/server/db/generated/client';
import { db } from '@/server/db/client';
import type { DbContext } from '@/server/db/context';
import type { ReviewTab } from './schema';

/*
 * F14's review moderation data. Reads go through row-level security (support and admin read the
 * shared reviews, the demo admin the samples); every write is one definer function call.
 */

export interface Outcome {
  outcome: string;
  [key: string]: unknown;
}

const first = (rows: { r: Outcome }[]): Outcome => rows[0]?.r ?? { outcome: 'not-found' };

export interface ReviewRecord {
  id: string;
  share_state: string;
  share_version: number;
  rating: number;
  comment: string | null;
  status: string;
  author_banned: boolean;
  shared_at: Date | null;
  published_at: Date | null;
  hidden_reason: string | null;
  dish: string;
  author: string | null;
  hidden_by_name: string | null;
  published_by_name: string | null;
  open_reports: number;
}

const OPEN_REPORTS = Prisma.sql`(SELECT count(*)::int FROM review_reports rr
  WHERE rr.review_id = r.id AND rr.closed_at IS NULL)`;

function tabWhere(tab: ReviewTab) {
  switch (tab) {
    case 'waiting':
      return Prisma.sql`r.share_state = 'WAITING'`;
    case 'reported':
      return Prisma.sql`r.share_state = 'PUBLISHED' AND ${OPEN_REPORTS} > 0`;
    case 'published':
      return Prisma.sql`r.share_state = 'PUBLISHED'`;
    case 'hidden':
    default:
      return Prisma.sql`r.share_state = 'NOT_PUBLISHED'`;
  }
}

function tabOrder(tab: ReviewTab) {
  switch (tab) {
    case 'waiting':
      return Prisma.sql`r.shared_at ASC NULLS LAST, r.id`;
    case 'reported':
    case 'published':
      return Prisma.sql`r.published_at DESC NULLS LAST, r.id`;
    case 'hidden':
    default:
      return Prisma.sql`m.hidden_at DESC NULLS LAST, r.id`;
  }
}

export async function listShared(
  ctx: DbContext,
  filter: { tab: ReviewTab; page: number; pageSize: number },
) {
  const rows = await db(ctx).$queryRaw<ReviewRecord[]>`
    SELECT r.id::text AS id, r.share_state, r.share_version, r.rating, r.comment,
      r.status::text AS status, r.author_banned, r.shared_at, r.published_at, r.hidden_reason,
      COALESCE(d.title, 'A dish no longer on the menu') AS dish, app_short_name(u.name) AS author,
      m.hidden_by_name, m.published_by_name,
      ${OPEN_REPORTS} AS open_reports
    FROM reviews r
    -- A LEFT JOIN: staff outside the menu admin can't read a dish that left the menu, and its
    -- shared reviews still need moderating (the tab counts include them).
    LEFT JOIN menu_items d ON d.id = r.menu_item_id
    LEFT JOIN users u ON u.id = r.user_id
    LEFT JOIN review_moderation m ON m.review_id = r.id
    WHERE ${tabWhere(filter.tab)}
    ORDER BY ${tabOrder(filter.tab)}
    LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`;
  const totals = await db(ctx).$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM reviews r WHERE ${tabWhere(filter.tab)}`;
  return { rows, total: totals[0]?.n ?? 0 };
}

export async function countTabs(ctx: DbContext) {
  const rows = await db(ctx).$queryRaw<
    { waiting: number; reported: number; published: number; hidden: number }[]
  >`
    SELECT
      count(*) FILTER (WHERE r.share_state = 'WAITING')::int AS waiting,
      count(*) FILTER (WHERE r.share_state = 'PUBLISHED' AND ${OPEN_REPORTS} > 0)::int AS reported,
      count(*) FILTER (WHERE r.share_state = 'PUBLISHED')::int AS published,
      count(*) FILTER (WHERE r.share_state = 'NOT_PUBLISHED')::int AS hidden
    FROM reviews r WHERE r.share_state <> 'PRIVATE'`;
  return rows[0] ?? { waiting: 0, reported: 0, published: 0, hidden: 0 };
}

export async function publish(ctx: DbContext, id: string, mode: string, expected: number) {
  return first(
    await db(ctx).$queryRaw`SELECT app_review_publish(${id}::uuid, ${mode}, ${expected}) AS r`,
  );
}

export async function hide(
  ctx: DbContext,
  input: {
    id: string;
    expected: number;
    reason: string;
    message: string | null;
    note: string | null;
  },
) {
  return first(
    await db(ctx).$queryRaw`SELECT app_review_hide(${input.id}::uuid, ${input.expected},
      ${input.reason}, ${input.message}, ${input.note}) AS r`,
  );
}

export async function authorSync(ctx: DbContext, id: string, share: boolean, dueAt: Date) {
  return first(
    await db(ctx).$queryRaw`SELECT app_review_author_sync(${id}::uuid, ${share},
      app_utc(${dueAt.toISOString()})) AS r`,
  );
}
