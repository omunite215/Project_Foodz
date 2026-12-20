import type { Route } from 'next';
import { CATEGORIES, catalogEntry, UNKNOWN_SENTENCE } from './catalog';
import { deviceName } from './device';

/*
 * F18 §5.1: the only way an entry leaves the service. The reader is a real ADMIN or the demo
 * admin; nobody else reaches here. Rows never carry an email or a network address; the demo
 * admin sees "Hidden for demo staff" for every account that is neither demo nor sample, and
 * links only to demo accounts.
 */

export type AuditReader = { kind: 'admin' } | { kind: 'demo' };

export interface PersonFacts {
  id: string;
  name: string;
  role: string;
  isDemo: boolean;
  isSample: boolean;
  deleted: boolean;
}

export interface RowFacts {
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

/** Order numbers and case numbers the page's rows name, from one read. */
export interface AboutNames {
  orders: ReadonlyMap<string, string>;
  cases: ReadonlyMap<string, string>;
}

export interface AuditRowDto {
  id: string;
  at: string;
  when: string;
  who: { words: string; role: string | null; href: Route | null };
  sentence: string;
  action: string;
  category: string | null;
  about: { words: string; href: Route | null } | null;
}

export type NetworkDto =
  | { ip: string; device: string; deviceRaw: string | null }
  | 'expired'
  | 'unknown';

export interface AuditEntryDto extends AuditRowDto {
  whenUtc: string;
  facts: { label: string; value: string }[] | { raw: string };
  network: NetworkDto | null;
}

export const HIDDEN = 'Hidden for demo staff';
export const ANONYMOUS = 'Someone not signed in';
export const SYSTEM = 'Foodz (automatic)';
export const DELETED = 'Deleted account';

const ROLE_WORDS: Record<string, string> = {
  admin: 'Admin',
  support: 'Support',
  kitchen: 'Kitchen',
  content_editor: 'Content editor',
  customer: 'Customer',
  partner: 'Partner',
};

const shownToDemo = (person: PersonFacts) => person.isDemo || person.isSample;

/** A person's name as this reader may see it. */
function nameFor(reader: AuditReader, person: PersonFacts | undefined): string {
  if (!person) return DELETED;
  if (reader.kind === 'demo' && !shownToDemo(person)) return HIDDEN;
  if (person.deleted) return DELETED;
  return person.name;
}

function personHref(reader: AuditReader, person: PersonFacts | undefined): Route | null {
  if (!person || person.deleted) return null;
  if (reader.kind === 'demo' && !person.isDemo) return null;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the account's own page
  return `/admin/users/${person.id}` as Route;
}

function whoOf(reader: AuditReader, row: RowFacts, people: ReadonlyMap<string, PersonFacts>) {
  if (row.actorRole === 'anonymous' || (!row.actorId && row.actorRole !== 'system')) {
    return { words: ANONYMOUS, role: null, href: null };
  }
  if (row.actorRole === 'system') return { words: SYSTEM, role: null, href: null };
  const person = row.actorId ? people.get(row.actorId) : undefined;
  return {
    words: nameFor(reader, person),
    role: row.actorRole ? (ROLE_WORDS[row.actorRole] ?? null) : null,
    href: personHref(reader, person),
  };
}

const dataOf = (row: RowFacts): Record<string, unknown> =>
  typeof row.data === 'object' && row.data !== null && !Array.isArray(row.data)
    ? Object.fromEntries(Object.entries(row.data))
    : {};

function aboutOf(
  reader: AuditReader,
  row: RowFacts,
  people: ReadonlyMap<string, PersonFacts>,
  names: AboutNames,
): AuditRowDto['about'] {
  const id = row.targetId;
  switch (row.targetType) {
    case 'user': {
      const person = id ? people.get(id) : undefined;
      const name = nameFor(reader, person);
      const words = name === HIDDEN || name === DELETED ? name : `${name}\u2019s account`;
      return { words, href: personHref(reader, person) };
    }
    case 'partner': {
      const person = id ? people.get(id) : undefined;
      const name = nameFor(reader, person);
      const href =
        person && !person.deleted && (reader.kind === 'admin' || person.isDemo)
          ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the partner's page
            (`/admin/partners/${person.id}` as Route)
          : null;
      return { words: name === HIDDEN || name === DELETED ? name : `${name} (partner)`, href };
    }
    case 'order': {
      const number = id ? names.orders.get(id) : undefined;
      if (!number) return { words: 'An order', href: null };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the order's page
      const href = reader.kind === 'admin' ? (`/admin/orders/${id}` as Route) : null;
      return { words: `Order ${number}`, href };
    }
    case 'support_case': {
      const number = id ? names.cases.get(id) : undefined;
      if (!number) return { words: 'A support case', href: null };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the case's page
      const href = reader.kind === 'admin' ? (`/admin/support/${id}` as Route) : null;
      return { words: `Case ${number}`, href };
    }
    case 'store_settings': {
      const version = dataOf(row).version;
      return {
        words: typeof version === 'number' ? `Store settings v${version}` : 'Store settings',
        href: '/admin/settings',
      };
    }
    case 'campaign':
      return { words: 'A campaign', href: null };
    case 'coupon':
      return { words: 'A coupon', href: null };
    case 'menu_item':
      return { words: 'A dish', href: null };
    case 'report':
      return { words: 'A report', href: null };
    default:
      return null;
  }
}

const STORE_ZONE = 'America/New_York';

const WHEN = new Intl.DateTimeFormat('en-US', {
  timeZone: STORE_ZONE,
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

const WHEN_SECONDS = new Intl.DateTimeFormat('en-US', {
  timeZone: STORE_ZONE,
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  timeZoneName: 'short',
});

const lowerMeridiem = (text: string) =>
  text.replace(/\u202f|\u00a0/g, ' ').replace(/ (AM|PM)/, (_, m: string) => ` ${m.toLowerCase()}`);

/** "Sat, Dec 19, 10:30 pm" in store time. */
export const whenWords = (at: Date) => lowerMeridiem(WHEN.format(at));

/** "Sat, Dec 19, 2026, 10:30:12 pm EST" and "2026-12-20 03:30:12 UTC". */
export function whenInFull(at: Date) {
  return {
    store: lowerMeridiem(WHEN_SECONDS.format(at)),
    utc: `${at.toISOString().slice(0, 19).replace('T', ' ')} UTC`,
  };
}

/** One listed row. Never an email, a network address or a device. */
export function shapeRow(
  reader: AuditReader,
  row: RowFacts,
  people: ReadonlyMap<string, PersonFacts>,
  names: AboutNames,
): AuditRowDto {
  const entry = catalogEntry(row.action);
  const who = whoOf(reader, row, people);
  return {
    id: row.id.toString(),
    at: row.createdAt.toISOString(),
    when: whenWords(row.createdAt),
    who,
    sentence: entry ? `${who.words} ${entry.did}.` : `${UNKNOWN_SENTENCE} [${row.action}].`,
    action: row.action,
    category: entry ? CATEGORIES[entry.category] : null,
    about: aboutOf(reader, row, people, names),
  };
}

const factText = (value: unknown): string => {
  if (value === null || value === undefined) return '\u2014';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
};

/** Keys that never leave the service, whatever an old row holds. */
const NEVER_SHOWN = /email|ip|address|token|userAgent|password|secret/i;

/** One entry's page: the row, its facts and (for a real admin only) its network details. */
export function shapeEntry(
  reader: AuditReader,
  row: RowFacts & { ip: string | null; userAgent: string | null; networkKept: boolean },
  people: ReadonlyMap<string, PersonFacts>,
  names: AboutNames,
): AuditEntryDto {
  const base = shapeRow(reader, row, people, names);
  const entry = catalogEntry(row.action);
  const data = dataOf(row);
  const facts: AuditEntryDto['facts'] = entry
    ? Object.entries(entry.facts ?? {})
        .filter(([key]) => key in data)
        .map(([key, label]) => ({ label, value: factText(data[key]) }))
    : {
        raw: JSON.stringify(
          Object.fromEntries(Object.entries(data).filter(([key]) => !NEVER_SHOWN.test(key))),
        ),
      };
  let network: NetworkDto | null = null;
  if (reader.kind === 'admin') {
    if (!row.networkKept) network = 'expired';
    else if (!row.ip || row.ip === 'unknown') network = 'unknown';
    else network = { ip: row.ip, device: deviceName(row.userAgent), deviceRaw: row.userAgent };
  }
  return {
    ...base,
    whenUtc: whenInFull(row.createdAt).utc,
    when: whenInFull(row.createdAt).store,
    facts,
    network,
  };
}
