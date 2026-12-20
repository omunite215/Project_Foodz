import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { DEFAULT_VIEW, type AuditView } from '@/lib/audit/view';
import { PrismaClient } from '@/server/db/generated/client';
import { nextHeaders, switchBrowser } from './support/browser';
import { type StaffMember, staffMember } from './support/staff';

/*
 * F18 §4, §5, §15: the audit log's actions as each reader. A real ADMIN reads every entry and,
 * on one entry's page, its network details inside 90 days; the demo admin reads demo-visible
 * entries with real names hidden and never a network address; everyone else is refused before
 * anything is read. Lists never carry an address, a device or an email; one 404 for every entry
 * that can't be shown.
 */

vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const actions = await import('@/server/modules/audit/actions');

const tag = `viewer${Date.now().toString(36)}`;
const IP = '198.51.100.4';
const AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const SECRET = new RegExp(`${IP.replaceAll('.', '\\.')}|Mozilla|@test\\.dev`);
const DAY = 24 * 60 * 60 * 1000;

let migrator: PrismaClient;
let admin: StaffMember;
let demoAdmin: StaffMember;
let support: StaffMember;
let kitchen: StaffMember;
let editor: StaffMember;
let noCode: StaffMember;
let realId: string;
let sampleId: string;
const ids: Record<string, string> = {};

const as = (member: StaffMember) => {
  switchBrowser(member.browser);
  return member;
};

async function customer(sample: boolean) {
  const id = uuid();
  await migrator.user.create({
    data: {
      id,
      name: sample ? 'Mila Novak' : 'Jordan Real',
      email: `${tag}-${id}@test.dev`,
      role: 'customer',
      isSample: sample,
      emailVerified: true,
    },
  });
  return id;
}

/** One entry, written as the table's owner so its time can be set. */
async function entry(key: string, data: { action: string; target: string; daysAgo?: number }) {
  const row = await migrator.auditLog.create({
    data: {
      actorId: admin.userId,
      actorRole: 'admin',
      action: data.action,
      targetType: 'user',
      targetId: data.target,
      ip: IP,
      userAgent: AGENT,
      data: { reason: `${tag} ${key}`, email: 'leak@test.dev' },
      createdAt: new Date(Date.now() - (data.daysAgo ?? 0) * DAY),
    },
    select: { id: true },
  });
  ids[key] = row.id.toString();
}

/** Every entry this test wrote: by Robin, in the last 30 days, about the two customers. */
const ours = (over: Partial<AuditView> = {}): AuditView => ({
  ...DEFAULT_VIEW,
  person: { kind: 'account', id: admin.userId },
  side: 'by',
  dates: { preset: '30d' },
  ...over,
});

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  admin = await staffMember(migrator, 'admin', { name: 'Robin Hayes' });
  demoAdmin = await staffMember(migrator, 'admin', { demo: true });
  support = await staffMember(migrator, 'support');
  kitchen = await staffMember(migrator, 'kitchen');
  editor = await staffMember(migrator, 'content_editor');
  noCode = await staffMember(migrator, 'admin', { twoFactor: false });
  realId = await customer(false);
  sampleId = await customer(true);
  await entry('real', { action: 'user.banned', target: realId });
  await entry('sample', { action: 'user.banned', target: sampleId });
  await entry('old', { action: 'user.unbanned', target: realId, daysAgo: 100 });
  await entry('ancient', { action: 'user.unbanned', target: realId, daysAgo: 420 });
}, 120_000);

afterAll(async () => {
  await migrator.$disconnect();
});

describe('who reads the audit log (§15.1)', () => {
  it.each([
    ['support', () => support],
    ['the kitchen', () => kitchen],
    ['a content editor', () => editor],
  ])('%s is refused every read with nothing read', async (_label, member) => {
    as(member());
    const list = await actions.auditEntriesAction({ view: DEFAULT_VIEW });
    expect(list?.serverError?.code).toBe('FORBIDDEN');
    expect(list?.data).toBeUndefined();
    const one = await actions.auditEntryAction({ id: ids.real ?? '' });
    expect(one?.serverError?.code).toBe('FORBIDDEN');
    const search = await actions.resolveAuditSearchAction({ text: 'S3022' });
    expect(search?.serverError?.code).toBe('FORBIDDEN');
    const people = await actions.auditPeopleAction({ text: 'Robin' });
    expect(people?.serverError?.code).toBe('FORBIDDEN');
  });

  it('an admin without two-factor gets the two-factor answer', async () => {
    as(noCode);
    const list = await actions.auditEntriesAction({ view: DEFAULT_VIEW });
    expect(list?.serverError?.code).toBe('TWO_FACTOR_REQUIRED');
  });
});

describe('the list (§4.2, §5.1)', () => {
  it('gives a real admin every entry, named, and never an address, device or email', async () => {
    as(admin);
    const result = await actions.auditEntriesAction({ view: ours() });
    expect(result?.serverError).toBeUndefined();
    const rows = result?.data?.rows ?? [];
    const mine = rows.filter((row) => Object.values(ids).includes(row.id));
    expect(new Set(mine.map((row) => row.id))).toEqual(new Set([ids.real, ids.sample]));
    expect(mine.every((row) => row.who.words === 'Robin Hayes')).toBe(true);
    expect(mine.find((row) => row.id === ids.real)?.about?.words).toBe(
      'Jordan Real\u2019s account',
    );
    expect(JSON.stringify(result?.data)).not.toMatch(SECRET);
  });

  it('never lists an entry past the 13-month line', async () => {
    as(admin);
    const result = await actions.auditEntriesAction({
      view: ours({ dates: { from: '2020-01-01', to: '2030-12-31' } }),
    });
    const listed = (result?.data?.rows ?? []).map((row) => row.id);
    expect(listed).toContain(ids.old);
    expect(listed).not.toContain(ids.ancient);
  });

  it('gives the demo admin demo-visible entries only, with real names hidden', async () => {
    as(demoAdmin);
    const result = await actions.auditEntriesAction({
      view: { ...DEFAULT_VIEW, dates: { preset: '30d' } },
    });
    expect(result?.serverError).toBeUndefined();
    const listed = (result?.data?.rows ?? []).map((row) => row.id);
    expect(listed).toContain(ids.sample);
    expect(listed).not.toContain(ids.real);
    const sample = result?.data?.rows.find((row) => row.id === ids.sample);
    expect(sample?.who.words).toBe('Hidden for demo staff');
    expect(sample?.about?.words).toBe('Mila Novak\u2019s account');
    expect(JSON.stringify(result?.data)).not.toMatch(/Robin Hayes|Jordan Real/);
    expect(JSON.stringify(result?.data)).not.toMatch(SECRET);
  });

  it('filters by category and by who did it', async () => {
    as(admin);
    const settings = await actions.auditEntriesAction({
      view: ours({ categories: ['store-settings'] }),
    });
    expect(settings?.data?.rows.filter((row) => Object.values(ids).includes(row.id))).toEqual([]);
    const about = await actions.auditEntriesAction({
      view: { ...ours(), person: { kind: 'account', id: realId }, side: 'about' },
    });
    const aboutIds = (about?.data?.rows ?? []).map((row) => row.id);
    expect(aboutIds).toContain(ids.real);
    expect(aboutIds).not.toContain(ids.sample);
  });

  it('pages by 50, newest first, with no entry twice', async () => {
    const start = Date.now() - 2 * DAY;
    await migrator.auditLog.createMany({
      data: Array.from({ length: 55 }, (_, index) => ({
        actorRole: 'system',
        action: 'orders.paused',
        targetType: 'store_settings',
        targetId: '1',
        data: { tag },
        createdAt: new Date(start - index * 60_000),
      })),
    });
    as(admin);
    const view: AuditView = {
      ...DEFAULT_VIEW,
      categories: ['store-settings'],
      person: { kind: 'system' },
      dates: { preset: '7d' },
    };
    const first = await actions.auditEntriesAction({ view });
    expect(first?.data?.rows).toHaveLength(50);
    expect(first?.data?.next).toMatch(/^\d{13}_\d+$/);
    const second = await actions.auditEntriesAction({ view, before: first?.data?.next ?? '' });
    const all = [...(first?.data?.rows ?? []), ...(second?.data?.rows ?? [])];
    expect(new Set(all.map((row) => row.id)).size).toBe(all.length);
    expect(all.length).toBeGreaterThanOrEqual(55);
    const times = all.map((row) => Date.parse(row.at));
    expect(times).toEqual(times.toSorted((a, b) => b - a));
    expect(first?.data?.count).toBe(all.length);
  });
});

describe('one entry (§4.5, §5.2)', () => {
  it('gives a real admin the network details inside 90 days', async () => {
    as(admin);
    const result = await actions.auditEntryAction({ id: ids.real ?? '' });
    expect(result?.data?.network).toMatchObject({ ip: IP, device: 'Firefox 133 on Linux' });
    expect(JSON.stringify(result?.data?.facts)).not.toMatch(/leak@test\.dev/);
  });

  it("answers 'expired' for an entry past 90 days, even before the cleanup", async () => {
    as(admin);
    const result = await actions.auditEntryAction({ id: ids.old ?? '' });
    expect(result?.data?.network).toBe('expired');
  });

  it('gives the demo admin no network details on an entry it may read', async () => {
    as(demoAdmin);
    const result = await actions.auditEntryAction({ id: ids.sample ?? '' });
    expect(result?.serverError).toBeUndefined();
    expect(result?.data?.network).toBeNull();
    expect(JSON.stringify(result?.data)).not.toMatch(SECRET);
  });

  it.each([
    ['a real entry, to the demo admin', () => demoAdmin, () => ids.real ?? ''],
    ['an entry past the 13-month line', () => admin, () => ids.ancient ?? ''],
    ['a missing number', () => admin, () => '999999999999'],
    ['a malformed number', () => admin, () => 'abc'],
  ])('one 404 for %s', async (_label, member, id) => {
    as(member());
    const result = await actions.auditEntryAction({ id: id() });
    expect(result?.serverError?.code).toBe('NOT_FOUND');
    expect(result?.serverError?.message).toBe('That entry could not be found.');
  });
});

describe('search and people (§1.4, §4.6)', () => {
  it('finds an entry by number and narrows the list to it', async () => {
    as(admin);
    const found = await actions.resolveAuditSearchAction({ text: `entry #${ids.real}` });
    expect(found?.data).toMatchObject({
      kind: 'found',
      search: { kind: 'entry', entryId: ids.real },
    });
    const list = await actions.auditEntriesAction({
      view: ours({ search: { kind: 'entry', entryId: ids.real ?? '' } }),
    });
    expect(list?.data?.rows.map((row) => row.id)).toEqual([ids.real]);
  });

  it("says when nothing matches, and doesn't search shapeless text", async () => {
    as(admin);
    expect((await actions.resolveAuditSearchAction({ text: 'case 987654321' }))?.data).toEqual({
      kind: 'notFound',
      words: 'No case 987654321.',
    });
    expect((await actions.resolveAuditSearchAction({ text: 'S987654321' }))?.data?.kind).toBe(
      'notFound',
    );
    expect((await actions.resolveAuditSearchAction({ text: 'robin hayes' }))?.data?.kind).toBe(
      'shapeless',
    );
  });

  it('finds staff by name for a real admin, and only demo and sample accounts for the demo admin', async () => {
    as(admin);
    const found = await actions.auditPeopleAction({ text: 'robin hay' });
    expect(found?.data?.map((p) => p.id)).toContain(admin.userId);
    as(demoAdmin);
    const hidden = await actions.auditPeopleAction({ text: 'robin hay' });
    expect(hidden?.data?.map((p) => p.id) ?? []).not.toContain(admin.userId);
  });
});

describe('the nightly cleanup and the keeping line (§4.7, §19)', () => {
  it('removes past the line, clears old network details, reruns to 0 and says so', async () => {
    const { recordRetentionRun, retentionStep } = await import('@/server/modules/audit/retention');
    const asOf = new Date();
    const first = await retentionStep(asOf);
    expect(first.removed).toBeGreaterThanOrEqual(1);
    expect(first.cleared).toBeGreaterThanOrEqual(1);
    expect(await retentionStep(asOf)).toMatchObject({ removed: 0, cleared: 0 });
    await recordRetentionRun(asOf, {
      removed: first.removed,
      cleared: first.cleared,
      before: first.floor.toISOString(),
      networkBefore: first.networkFloor.toISOString(),
    });
    expect(await migrator.auditLog.count({ where: { id: BigInt(ids.ancient ?? '0') } })).toBe(0);
    const old = await migrator.auditLog.findUniqueOrThrow({
      where: { id: BigInt(ids.old ?? '0') },
    });
    expect(old).toMatchObject({ ip: null, userAgent: null });

    as(admin);
    const line = await actions.auditRetentionAction();
    expect(line?.data?.failed).toBe(false);
    expect(line?.data?.words).toMatch(
      /^We keep entries for 13 months, and network details for 90 days\. Last cleanup: .+, removed [\d,]+ entr(y|ies) and cleared network details on \d+\.$/,
    );
    as(support);
    expect((await actions.auditRetentionAction())?.serverError?.code).toBe('FORBIDDEN');
  });
});
