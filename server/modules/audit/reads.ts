import 'server-only';
import type { z } from 'zod';
import { plural } from '@/lib/format';
import { can, STAFF_ROLES } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import { forbidden, invalidInput, notFound } from '@/server/errors';
import { normalizeOrderNumber } from '@/server/modules/board/schema';
import { actionsIn } from './catalog';
import * as repo from './repo';
import {
  auditEntriesInput,
  auditEntryInput,
  type AuditPage,
  auditPeopleInput,
  type AuditPersonOption,
  auditSearchInput,
  type AuditSearchAnswer,
  type auditViewInput,
} from './schema';
import {
  type AboutNames,
  type AuditEntryDto,
  type AuditReader,
  type PersonFacts,
  type RowFacts,
  shapeEntry,
  shapeRow,
  whenWords,
} from './shape';

/*
 * F18 §4: reading the log. ADMIN only (the demo admin reads demo-visible rows with names
 * hidden); row-level security decides which rows each reader reaches, and every read keeps the
 * 13-month line and the 90-day network line whether or not the cleanup has run.
 */

type AuditViewInput = z.infer<typeof auditViewInput>;

export const PAGE_SIZE = 50;
export const COUNT_CAP = 10_000;

/** `audit: read`: ADMIN and the demo admin, anyone else FORBIDDEN with nothing read. */
export function requireAuditReader(actor: UserActor): AuditReader {
  if (!can(actor.role, { audit: ['read'] })) throw forbidden();
  return actor.isDemo ? { kind: 'demo' } : { kind: 'admin' };
}

// ------------------------------------------------------------------ the list

const cursorOf = (row: RowFacts) => `${row.createdAt.getTime()}_${row.id}`;

function parseCursor(before: string | undefined) {
  if (!before) return null;
  const [ms = '', id = ''] = before.split('_');
  return { at: new Date(Number(ms)), id: BigInt(id) };
}

async function filterFor(ctx: DbContext, view: AuditViewInput, before: string | undefined) {
  if ('from' in view.dates && view.dates.from > view.dates.to) {
    throw invalidInput('Check the dates.', {
      to: ['The start date must be on or before the end date.'],
    });
  }
  let search: repo.ListFilter['search'] = null;
  if (view.search?.kind === 'entry')
    search = { kind: 'entry', entryId: BigInt(view.search.entryId) };
  if (view.search?.kind === 'case') search = { kind: 'case', caseId: view.search.caseId };
  if (view.search?.kind === 'order') {
    const order = await repo.findOrderById(ctx, view.search.orderId);
    search = { kind: 'order', orderId: view.search.orderId, caseIds: order?.caseIds ?? [] };
  }
  const filter: repo.ListFilter = {
    actions: view.categories.length > 0 ? actionsIn(view.categories) : null,
    person:
      view.person?.kind === 'account'
        ? { kind: 'account', id: view.person.id, side: view.side }
        : view.person,
    dates: view.dates,
    search,
    before: parseCursor(before),
  };
  return filter;
}

/** The accounts, orders and cases a page names, from one read each. */
async function namesFor(ctx: DbContext, rows: RowFacts[]) {
  const ids = new Set<string>();
  const orderIds = new Set<string>();
  const caseIds = new Set<string>();
  for (const row of rows) {
    if (row.actorId) ids.add(row.actorId);
    if (row.subjectId) ids.add(row.subjectId);
    if (row.targetId && (row.targetType === 'user' || row.targetType === 'partner')) {
      ids.add(row.targetId);
    }
    if (row.targetId && row.targetType === 'order') orderIds.add(row.targetId);
    if (row.targetId && row.targetType === 'support_case') caseIds.add(row.targetId);
  }
  const uuid = /^[0-9a-f-]{36}$/i;
  const keep = (set: Set<string>) => [...set].filter((id) => uuid.test(id));
  // One transaction runs one query at a time: await each in turn.
  const people = await repo.findPeople(ctx, keep(ids));
  const about = await repo.findAboutFacts(ctx, keep(orderIds), keep(caseIds));
  const names: AboutNames = {
    orders: new Map(about.orders.map((o) => [o.id, o.number])),
    cases: new Map(about.cases.map((c) => [c.id, c.number.toString()])),
  };
  return { people: new Map<string, PersonFacts>(people.map((p) => [p.id, p])), names };
}

/** One page of 50, newest first, and the view's count (capped at 10,000). */
export async function auditEntries(actor: UserActor, rawInput: unknown): Promise<AuditPage> {
  const reader = requireAuditReader(actor);
  const input = auditEntriesInput.parse(rawInput);
  return runAs(actor, async (ctx) => {
    const filter = await filterFor(ctx, input.view, input.before);
    const rows = await repo.listEntries(ctx, filter, PAGE_SIZE + 1);
    const count = await repo.countEntries(ctx, { ...filter, before: null }, COUNT_CAP);
    const page = rows.slice(0, PAGE_SIZE);
    const { people, names } = await namesFor(ctx, page);
    const last = page.at(-1);
    return {
      rows: page.map((row) => shapeRow(reader, row, people, names)),
      next: rows.length > PAGE_SIZE && last ? cursorOf(last) : null,
      count: count > COUNT_CAP ? 'over' : count,
    };
  });
}

// ------------------------------------------------------------------ one entry

const missing = () => notFound('That entry');

/** One entry: one 404 for missing, removed, past the line, unseen or malformed (§4.5). */
export async function auditEntry(actor: UserActor, rawInput: unknown): Promise<AuditEntryDto> {
  const reader = requireAuditReader(actor);
  const { id } = auditEntryInput.parse(rawInput);
  if (!/^\d{1,18}$/.test(id)) throw missing();
  return runAs(actor, async (ctx) => {
    const row = await repo.findEntry(ctx, BigInt(id));
    if (!row) throw missing();
    const { people, names } = await namesFor(ctx, [row]);
    return shapeEntry(reader, row, people, names);
  });
}

// ------------------------------------------------------------------ search and people

type Search = NonNullable<AuditViewInput['search']>;

/** §1.4, the kept shapes: an order number, `case 511`, `entry 48213`, or a bare number. */
export async function resolveAuditSearch(
  actor: UserActor,
  rawInput: unknown,
): Promise<AuditSearchAnswer> {
  requireAuditReader(actor);
  const text = auditSearchInput.parse(rawInput).text.trim().replace(/\s+/g, ' ');
  const shapeless: AuditSearchAnswer = {
    kind: 'shapeless',
    words: 'Search by an order number (S3022), a case (case 511) or an entry (entry 48213).',
  };
  if (!text) return shapeless;

  return runAs(actor, async (ctx) => {
    const order = async (raw: string) => {
      const number = normalizeOrderNumber(raw);
      if (!number) return null;
      const digits = number.replace(/^S/, '');
      const found =
        (await repo.findOrderByNumber(ctx, number)) ??
        (await repo.findOrderByNumber(ctx, digits)) ??
        (await repo.findOrderByNumber(ctx, `S${digits}`));
      return found
        ? { search: { kind: 'order', orderId: found.id } as Search, words: `Order ${found.number}` }
        : null;
    };
    const supportCase = async (digits: string) => {
      const found = await repo.findCaseByNumber(ctx, BigInt(digits));
      return found
        ? { search: { kind: 'case', caseId: found.id } as Search, words: `Case ${digits}` }
        : null;
    };
    const entry = async (digits: string) => {
      const found = await repo.findEntry(ctx, BigInt(digits));
      return found
        ? { search: { kind: 'entry', entryId: digits } as Search, words: `Entry ${digits}` }
        : null;
    };

    if (/^#?\s*s\d{1,9}$/i.test(text)) {
      const found = await order(text);
      return found
        ? { kind: 'found', ...found }
        : { kind: 'notFound', words: `No order ${normalizeOrderNumber(text) ?? text}.` };
    }
    const named = /^(case|entry) #?(\d{1,12})$/i.exec(text);
    if (named) {
      const [, kindWord = '', digits = ''] = named;
      const kind = kindWord.toLowerCase();
      const found = kind === 'case' ? await supportCase(digits) : await entry(digits);
      return found
        ? { kind: 'found', ...found }
        : { kind: 'notFound', words: `No ${kind} ${digits}.` };
    }
    const bare = /^#?(\d{1,12})$/.exec(text);
    if (bare) {
      const digits = bare[1] ?? '';
      const asCase = await supportCase(digits);
      const asEntry = await entry(digits);
      const asOrder = digits.length <= 9 ? await order(digits) : null;
      const options = [asCase, asEntry, asOrder].filter((option) => option !== null);
      const [only] = options;
      if (options.length === 0) return { kind: 'notFound', words: `Nothing found for ${digits}.` };
      if (options.length === 1 && only) return { kind: 'found', ...only };
      return { kind: 'choose', options };
    }
    return shapeless;
  });
}

/** Staff by name for the person filter (§4.6): at most 8; the demo admin finds demo and sample accounts only. */
export async function auditPeople(
  actor: UserActor,
  rawInput: unknown,
): Promise<AuditPersonOption[]> {
  const reader = requireAuditReader(actor);
  const text = auditPeopleInput.parse(rawInput).text.trim();
  if (text.length < 2 || text.includes('@')) return [];
  return runAs(actor, async (ctx) => {
    const rows = await repo.findStaffByName(ctx, text, [...STAFF_ROLES], reader.kind === 'demo');
    return rows.map((row) => ({ id: row.id, name: row.name, role: row.role }));
  });
}

/** One person's name for the filter's chip, as this reader may see it. */
export async function auditPersonName(actor: UserActor, id: string): Promise<string | null> {
  const reader = requireAuditReader(actor);
  return runAs(actor, async (ctx) => {
    const [person] = await repo.findPeople(ctx, [id]);
    if (!person) return null;
    if (reader.kind === 'demo' && !person.isDemo && !person.isSample)
      return 'Hidden for demo staff';
    return person.deleted ? 'Deleted account' : person.name;
  });
}

// ------------------------------------------------------------------ the keeping line

/** §4.7: what the log keeps and when it was last cleaned. */
export async function auditRetention(
  actor: UserActor,
): Promise<{ words: string; failed: boolean }> {
  requireAuditReader(actor);
  const keeping = 'We keep entries for 13 months, and network details for 90 days.';
  const last = await runAs(actor, (ctx) => repo.findLastRetentionRun(ctx));
  if (!last) return { words: `${keeping} The first cleanup runs tonight.`, failed: false };
  const removed = last.removed ?? 0;
  const cleared = last.cleared ?? 0;
  const ageMs = Date.now() - last.createdAt.getTime();
  if (ageMs > 30 * 60 * 60 * 1000) {
    return { words: "Last night's cleanup didn't finish. It runs again tonight.", failed: true };
  }
  return {
    words: `${keeping} Last cleanup: ${whenWords(last.createdAt)}, removed ${plural(removed, 'entry', 'entries')} and cleared network details on ${cleared}.`,
    failed: false,
  };
}

/** The search chip's words for a view's search ("Order S3022", "Case 511", "Entry 48213"). */
export async function auditSearchWords(
  actor: UserActor,
  search: AuditViewInput['search'],
): Promise<string | null> {
  requireAuditReader(actor);
  if (!search) return null;
  if (search.kind === 'entry') return `Entry ${search.entryId}`;
  return runAs(actor, async (ctx) => {
    if (search.kind === 'order') {
      const order = await repo.findOrderById(ctx, search.orderId);
      return order ? `Order ${order.number}` : 'One order';
    }
    const number = await repo.findCaseNumber(ctx, search.caseId);
    return number === null ? 'One case' : `Case ${number}`;
  });
}
