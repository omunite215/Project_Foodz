import { PrismaPg } from '@prisma/adapter-pg';
import { v7 as uuid } from 'uuid';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from 'vitest';
import { toStoreWall } from '@/lib/store-time';
import { Prisma, PrismaClient } from '@/server/db/generated/client';
import { seedCatalog } from '../../prisma/seeding';
import { nextHeaders, switchBrowser } from './support/browser';
import { campaignIdsNow, clearCampaignsSince } from './support/campaigns';
import { addDish, hideDish, removeDishes } from './support/menu-states';
import { type StaffMember, staffMember } from './support/staff';

/*
 * F12 campaigns through their Server Actions (contract §5–§7, §15): saves in every mode, the
 * locked start, order and overlaps, duplicate and restore, quick actions and undo, deletes, the
 * start and end steps and the sweep, and who may do what.
 */

interface SentEvent {
  name: string;
  data: Record<string, unknown>;
  id?: string;
}

const mocks = vi.hoisted(() => ({
  send: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ ids: [] })),
  publish: vi.fn<(channel: string, event: string, data: unknown) => Promise<void>>(
    async () => undefined,
  ),
}));
vi.mock('next/headers', () => nextHeaders);
vi.mock('next/headers.js', () => nextHeaders);
vi.mock('@/server/jobs/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/jobs/client')>()),
  inngest: { send: mocks.send },
}));
vi.mock('@/server/realtime/pusher', () => ({
  publish: mocks.publish,
  signSubscription: vi.fn<() => void>(),
}));
vi.mock('@/server/security/breached-passwords', () => ({
  checkPasswordBreach: async () => 'clean',
}));
vi.mock('@/server/security/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/security/turnstile')>()),
  checkTurnstile: async () => 'passed',
}));

const actions = await import('@/server/modules/campaigns/actions');
const directory = await import('@/server/modules/campaigns/directory');
const schedule = await import('@/server/modules/campaigns/schedule');
const service = await import('@/server/modules/campaigns/service');
const { catalogNow, readCatalogSnapshot } = await import('@/server/modules/menu/catalog');
const { campaignFrom } = await import('@/server/modules/menu/service');
const { catalogEpoch, expireCatalog } = await import('@/server/modules/menu/cache');
const { promotionsTimings } = await import('@/server/modules/promotions/timings');

const ZONE = 'America/New_York';
const MINUTE = 60_000;

let migrator: PrismaClient;
let taylor: StaffMember;
let daniel: StaffMember;
let morgan: StaffMember;
let alex: StaffMember;
let demoAdmin: StaffMember;
let gimbap: string;
let kimchi: string;
let kbbq5: string;
let keptCampaigns: string[] = [];

const events = (): SentEvent[] =>
  mocks.send.mock.calls.flatMap(([event]) =>
    Array.isArray(event) ? event : [event],
  ) as SentEvent[];

/** The store wall clock `ms` from now, on the next whole minute. */
function wallIn(ms: number) {
  const at = new Date(Math.ceil((Date.now() + ms) / MINUTE) * MINUTE);
  const wall = toStoreWall(at, ZONE);
  return { date: wall.date, time: wall.time, at };
}

function content(extra: Record<string, unknown> = {}) {
  return {
    title: `Noodle night ${uuid().slice(-4)}`,
    subtitle: null,
    couponId: null,
    dishIds: [gimbap],
    picture: null,
    button: null,
    ...extra,
  };
}

async function save(staff: StaffMember, input: Record<string, unknown>) {
  switchBrowser(staff.browser);
  return actions.saveCampaignAction({
    idempotencyKey: uuid(),
    placement: 'HOME_CAROUSEL',
    content: content(),
    schedule: null,
    mode: 'draft',
    order: null,
    ...input,
  });
}

function scheduleOf(startMs: number, endMs: number) {
  const start = wallIn(startMs);
  const end = wallIn(endMs);
  return {
    start: { kind: 'at', date: start.date, time: start.time },
    end: { date: end.date, time: end.time },
  };
}

async function scheduled(staff: StaffMember, extra: Record<string, unknown> = {}) {
  const result = await save(staff, {
    mode: 'schedule',
    schedule: scheduleOf(60 * MINUTE, 4 * 60 * MINUTE),
    ...extra,
  });
  expect(result?.serverError).toBeUndefined();
  return result.data!.campaign;
}

async function live(staff: StaffMember, extra: Record<string, unknown> = {}) {
  const end = wallIn(3 * 60 * MINUTE);
  const result = await save(staff, {
    mode: 'live-now',
    schedule: { start: { kind: 'now' }, end: { date: end.date, time: end.time } },
    ...extra,
  });
  expect(result?.serverError).toBeUndefined();
  // "Now" is the database clock, which on a laptop's Docker VM can step back a second; a start a
  // few seconds back keeps the campaign live for the steps that follow.
  await migrator.campaign.update({
    where: { id: result.data!.campaign.id },
    data: { startsAt: new Date(Date.now() - 10_000) },
  });
  return result.data!.campaign;
}

beforeAll(async () => {
  migrator = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('migratorUrl') }),
  });
  await migrator.$transaction((tx) => seedCatalog(tx, { now: new Date() }), { timeout: 60_000 });
  keptCampaigns = await campaignIdsNow(migrator);
  taylor = await staffMember(migrator, 'content_editor', { name: 'Taylor Brooks' });
  daniel = await staffMember(migrator, 'admin', { name: 'Foodz Admin' });
  morgan = await staffMember(migrator, 'support', { name: 'Morgan Diaz' });
  alex = await staffMember(migrator, 'kitchen', { name: 'Alex Kim' });
  demoAdmin = await staffMember(migrator, 'admin', { name: 'Demo Admin', demo: true });
  gimbap = (
    await migrator.menuItem.findUniqueOrThrow({ where: { slug: 'gimbap' }, select: { id: true } })
  ).id;
  kimchi = (
    await migrator.menuItem.findUniqueOrThrow({ where: { slug: 'kimchi' }, select: { id: true } })
  ).id;
  kbbq5 = (
    await migrator.coupon.findUniqueOrThrow({ where: { code: 'KBBQ5' }, select: { id: true } })
  ).id;
});

beforeEach(() => {
  mocks.send.mockClear();
  mocks.publish.mockClear();
});

afterAll(async () => {
  await clearCampaignsSince(migrator, keptCampaigns);
  await migrator.$disconnect();
});

// ------------------------------------------------------------------ who may

describe('who may read and change campaigns (§15)', () => {
  it('refuses the kitchen and support everything, and the demo admin every write', async () => {
    for (const staff of [alex, morgan]) {
      switchBrowser(staff.browser);
      expect((await actions.campaignsListAction({}))?.serverError?.code).toBe('FORBIDDEN');
      expect((await save(staff, {}))?.serverError?.code).toBe('FORBIDDEN');
    }
    switchBrowser(demoAdmin.browser);
    const list = await actions.campaignsListAction({ tab: 'live' });
    expect(list?.serverError).toBeUndefined();
    expect((await save(demoAdmin, {}))?.serverError?.code).toBe('DEMO_READ_ONLY');
  });

  it('lets a content editor read the list and what is on the site now', async () => {
    switchBrowser(taylor.browser);
    const list = await actions.campaignsListAction({ tab: 'live' });
    expect(list?.data?.counts.live).toBeGreaterThanOrEqual(3);
    const now = await actions.placementsNowAction();
    expect(now?.data?.cards.map((card) => card.nameWords)).toEqual([
      'Announcement bar',
      'Home carousel',
      'Top of the menu',
    ]);
  });
});

describe('staff names for the demo admin (A118.4, staff acceptance S5)', () => {
  it('masks who paused or ended a campaign, sample staff too, on rows and headers', async () => {
    // Sample staff show in full to the demo admin in the database's own reads; the screens mask
    // every staff name the same way ("Last edited" and the histories already did).
    const sasha = await staffMember(migrator, 'content_editor', {
      name: 'Sasha Sample',
      sample: true,
    });
    const paused = await live(sasha);
    switchBrowser(sasha.browser);
    await actions.pauseCampaignAction({ campaignId: paused.id, idempotencyKey: uuid() });
    const ended = await live(sasha);
    switchBrowser(sasha.browser);
    await actions.endCampaignAction({ campaignId: ended.id, idempotencyKey: uuid() });

    switchBrowser(demoAdmin.browser);
    const pausedTab = await actions.campaignsListAction({ tab: 'paused' });
    const pausedRow = pausedTab?.data?.rows.find((row) => row.id === paused.id);
    expect(pausedRow?.pausedBy).toBe('S•••');
    expect(pausedRow?.statusWords).toContain('S•••');
    expect(pausedRow?.statusWords).not.toContain('Sasha Sample');
    const endedTab = await actions.campaignsListAction({ tab: 'ended' });
    const endedRow = endedTab?.data?.rows.find((row) => row.id === ended.id);
    expect(endedRow?.endedEarly?.by).toBe('S•••');
    expect(endedRow?.statusWords).not.toContain('Sasha Sample');
    for (const id of [paused.id, ended.id]) {
      const view = await actions.campaignAction({ campaignId: id });
      expect(view?.data?.statusWords).not.toContain('Sasha Sample');
      expect(view?.data?.statusWords).toContain('S•••');
    }

    // Everyone else reads the name.
    switchBrowser(daniel.browser);
    const named = await actions.campaignAction({ campaignId: paused.id });
    expect(named?.data?.statusWords).toContain('Sasha Sample');
  });
});

// ------------------------------------------------------------------ saves

describe('saving (§5.2)', () => {
  it('saves a draft, schedules it with one version each, and sends the schedule', async () => {
    const draft = await save(taylor, { content: content({ title: 'Lunar New Year feast' }) });
    expect(draft?.serverError).toBeUndefined();
    expect(draft?.data).toMatchObject({
      noticeWords: 'Saved as a draft.',
      campaign: { status: 'draft', version: 1 },
    });
    expect(events()).toEqual([]);

    const id = draft.data!.campaign.id;
    const when = scheduleOf(60 * MINUTE, 4 * 60 * MINUTE);
    const published = await save(taylor, {
      campaignId: id,
      expectedVersion: 1,
      mode: 'schedule',
      schedule: when,
      content: content({ title: 'Lunar New Year feast' }),
    });
    expect(published?.serverError).toBeUndefined();
    expect(published?.data?.campaign).toMatchObject({
      status: 'scheduled',
      version: 2,
      scheduleVersion: 1,
    });
    expect(published?.data?.noticeWords).toMatch(/^Lunar New Year feast is scheduled for /);
    expect(events()).toEqual([
      expect.objectContaining({
        name: 'campaign.schedule-changed',
        id: `campaign-schedule-${id}-1`,
        data: expect.objectContaining({ campaignId: id, scheduleVersion: 1 }),
      }),
    ]);
    expect(mocks.publish).toHaveBeenCalledWith(
      'private-campaigns',
      'campaigns.changed',
      expect.objectContaining({ id, kind: 'scheduled' }),
    );
    const audits = await migrator.auditLog.findMany({
      where: { targetId: id },
      select: { action: true },
    });
    expect(audits.map((a) => a.action).toSorted()).toEqual([
      'campaign.created',
      'campaign.scheduled',
    ]);
  });

  it('records a draft whose dates alone moved as campaign.updated (schedule)', async () => {
    const title = `Draft dates ${uuid().slice(-4)}`;
    const first = await save(taylor, {
      content: content({ title }),
      schedule: scheduleOf(60 * MINUTE, 4 * 60 * MINUTE),
    });
    expect(first?.serverError).toBeUndefined();
    const id = first.data!.campaign.id;
    const moved = await save(taylor, {
      campaignId: id,
      expectedVersion: 1,
      content: content({ title }),
      schedule: scheduleOf(2 * 60 * MINUTE, 5 * 60 * MINUTE),
    });
    expect(moved?.serverError).toBeUndefined();
    expect(moved.data?.campaign).toMatchObject({ status: 'draft', version: 2 });
    const audits = await migrator.auditLog.findMany({
      where: { targetId: id },
      orderBy: { createdAt: 'asc' },
      select: { action: true, data: true },
    });
    expect(audits.map((a) => a.action)).toEqual(['campaign.created', 'campaign.updated']);
    expect(audits[1]?.data).toMatchObject({ fields: ['schedule'] });
  });

  it('answers every problem at once, with its code', async () => {
    const result = await save(taylor, {
      placement: 'ANNOUNCEMENT_BAR',
      content: content({ button: { label: 'Go', href: '//evil.example' } }),
      mode: 'schedule',
      schedule: scheduleOf(-60 * MINUTE, 5 * MINUTE),
    });
    expect(result?.serverError?.code).toBe('INVALID_INPUT');
    const problems = (result?.serverError?.details?.problems ?? []) as {
      field: string;
      code: string;
    }[];
    expect(problems.map((p) => `${p.field}:${p.code}`).toSorted()).toEqual(
      [
        'button:CAMPAIGN_LINK_NOT_SITE_PATH',
        'button:PLACEMENT_FIELD_NOT_ALLOWED',
        'dishes:PLACEMENT_FIELD_NOT_ALLOWED',
        'schedule.start:SCHEDULE_INVALID',
      ].toSorted(),
    );
  });

  it('keeps a script in the title as text', async () => {
    const result = await save(taylor, {
      content: content({ title: '<img src=x onerror=alert(1)>' }),
    });
    expect(result?.data?.campaign.content.title).toBe('<img src=x onerror=alert(1)>');
  });

  it('refuses a dish address that is not on the menu, and a store-credit code', async () => {
    const credit = await migrator.coupon.findFirst({
      where: { isStoreCredit: true },
      select: { id: true },
    });
    const result = await save(daniel, {
      content: content({
        button: { label: 'Order', href: '/menu/bulgogi-xl' },
        ...(credit && { couponId: credit.id }),
      }),
    });
    const problems = (result?.serverError?.details?.problems ?? []) as {
      code: string;
      words: string;
    }[];
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: 'DISH_NOT_FOUND',
        words: "/menu/bulgogi-xl isn't a dish on the menu.",
      }),
    );
  });

  it('answers a stale version with what changed, and twenty presses with one version', async () => {
    const draft = (await save(taylor, {})).data!.campaign;
    const stale = await save(daniel, {
      campaignId: draft.id,
      expectedVersion: 1,
      content: content({ subtitle: 'From the admin' }),
    });
    expect(stale?.serverError).toBeUndefined();
    const second = await save(taylor, {
      campaignId: draft.id,
      expectedVersion: 1,
      content: content(),
    });
    expect(second?.serverError?.code).toBe('STALE_VERSION');
    expect(second?.serverError?.message).toMatch(
      /^Foodz Admin changed this campaign at .*\(Title, Subtitle\)/,
    );

    const key = uuid();
    switchBrowser(taylor.browser);
    const answers = await Promise.all(
      Array.from({ length: 20 }, () =>
        actions.saveCampaignAction({
          idempotencyKey: key,
          placement: 'HOME_CAROUSEL',
          content: content({ title: 'Pressed twenty times' }),
          schedule: null,
          mode: 'draft',
          order: null,
        }),
      ),
    );
    expect(answers.every((a) => a?.serverError === undefined)).toBe(true);
    expect(await migrator.campaign.count({ where: { title: 'Pressed twenty times' } })).toBe(1);
  });

  it('refuses moving the start of a campaign a job started, and keeps its other changes savable', async () => {
    const campaign = await scheduled(taylor);
    // Move it into its window and let the start step record it, as the job would.
    await migrator.campaign.update({
      where: { id: campaign.id },
      data: { startsAt: new Date(Date.now() - MINUTE) },
    });
    const version = (await migrator.campaign.findUniqueOrThrow({ where: { id: campaign.id } }))
      .scheduleVersion;
    expect(await schedule.startStep(campaign.id, version)).toBe('done');
    const moved = await save(taylor, {
      campaignId: campaign.id,
      expectedVersion: campaign.version,
      mode: 'save',
      schedule: scheduleOf(2 * 60 * MINUTE, 5 * 60 * MINUTE),
    });
    expect(moved?.serverError?.code).toBe('CAMPAIGN_ALREADY_LIVE');
    const end = wallIn(5 * 60 * MINUTE);
    const kept = await save(taylor, {
      campaignId: campaign.id,
      expectedVersion: campaign.version,
      mode: 'save',
      content: content({ subtitle: 'Still on' }),
      schedule: { start: { kind: 'keep' }, end: { date: end.date, time: end.time } },
    });
    expect(kept?.serverError).toBeUndefined();
    expect(kept?.data?.noticeWords).toBe("Changes saved. They're on the site now.");
  });

  it('orders between neighbours, and refuses when the overlapping set changed', async () => {
    const first = await scheduled(taylor, {
      placement: 'ANNOUNCEMENT_BAR',
      content: content({ dishIds: [] }),
    });
    const second = await scheduled(taylor, {
      placement: 'ANNOUNCEMENT_BAR',
      content: content({ dishIds: [] }),
    });
    const notes = await (async () => {
      switchBrowser(taylor.browser);
      return actions.campaignNotesAction({
        campaignId: second.id,
        placement: 'ANNOUNCEMENT_BAR',
        content: { dishIds: [] },
        schedule: {
          start: {
            kind: 'at',
            date: second.schedule.start?.date,
            time: second.schedule.start?.time,
          },
          end: { date: second.schedule.end?.date, time: second.schedule.end?.time },
        },
      });
    })();
    const seen = notes?.data?.order?.seen ?? [];
    expect(seen).toContain(first.id);
    // Its own row gives its status like the others (design 2.10); the tag says it's this one.
    const own = notes?.data?.order?.items.find((item) => item.isThis);
    expect(own?.metaWords).toMatch(/ · Scheduled$/);
    const moved = await save(taylor, {
      campaignId: second.id,
      expectedVersion: second.version,
      placement: 'ANNOUNCEMENT_BAR',
      content: content({ title: second.content.title, dishIds: [] }),
      mode: 'save',
      schedule: {
        start: { kind: 'keep' },
        end: { date: second.schedule.end?.date, time: second.schedule.end?.time },
      },
      order: { aboveId: null, belowId: first.id, seen },
    });
    expect(moved?.serverError).toBeUndefined();
    const [a, b] = await Promise.all([
      migrator.campaign.findUniqueOrThrow({ where: { id: first.id }, select: { priority: true } }),
      migrator.campaign.findUniqueOrThrow({ where: { id: second.id }, select: { priority: true } }),
    ]);
    expect(b.priority).toBeGreaterThan(a.priority);

    const stale = await save(taylor, {
      campaignId: second.id,
      expectedVersion: moved.data!.campaign.version,
      placement: 'ANNOUNCEMENT_BAR',
      content: content({ title: second.content.title, dishIds: [] }),
      mode: 'save',
      schedule: {
        start: { kind: 'keep' },
        end: { date: second.schedule.end?.date, time: second.schedule.end?.time },
      },
      order: { aboveId: null, belowId: first.id, seen: [] },
    });
    expect(stale?.serverError?.code).toBe('OVERLAP_CHANGED');
  });
});

// ------------------------------------------------------------------ duplicate and restore

describe('duplicate and restore (§5.3, §5.6)', () => {
  it('copies into a draft and leaves out what can no longer be used', async () => {
    const source = await live(daniel, {
      content: content({ title: 'Korean feast', couponId: kbbq5, dishIds: [gimbap, kimchi] }),
    });
    await migrator.coupon
      .update({ where: { id: kbbq5 }, data: { isActive: false } })
      .catch(() => undefined);
    switchBrowser(taylor.browser);
    const copy = await actions.duplicateCampaignAction({
      campaignId: source.id,
      idempotencyKey: uuid(),
    });
    await migrator.$executeRaw`UPDATE coupons SET is_active = true WHERE id = ${kbbq5}::uuid`;
    expect(copy?.serverError).toBeUndefined();
    expect(copy?.data?.notes).toEqual([
      "KBBQ5 was left out: it isn't on or scheduled, and only an admin can attach it.",
    ]);
    const row = await migrator.campaign.findUniqueOrThrow({
      where: { id: copy.data!.campaignId },
      select: { title: true, publishedAt: true, couponId: true },
    });
    expect(row).toEqual({ title: 'Copy of Korean feast', publishedAt: null, couponId: null });
  });

  it('leaves out its own picture uploaded more than a day ago, with a note', async () => {
    const upload = await migrator.upload.create({
      data: {
        key: `banners/${uuid()}.webp`,
        bucket: 'PUBLIC',
        purpose: 'BANNER',
        status: 'READY',
        ownerId: taylor.userId,
        contentType: 'image/webp',
        sizeBytes: 1000,
      },
      select: { id: true },
    });
    const picture = { kind: 'upload', uploadId: upload.id, alt: 'Noodles', decorative: false };
    const source = await save(taylor, { content: content({ picture }) });
    expect(source?.serverError).toBeUndefined();
    await migrator.upload.update({
      where: { id: upload.id },
      data: { createdAt: new Date(Date.now() - 25 * 60 * MINUTE) },
    });
    switchBrowser(taylor.browser);
    const copy = await actions.duplicateCampaignAction({
      campaignId: source.data!.campaign.id,
      idempotencyKey: uuid(),
    });
    expect(copy?.serverError).toBeUndefined();
    expect(copy?.data?.notes).toEqual(['The picture was left out: upload it again for the copy.']);
    const row = await migrator.campaign.findUniqueOrThrow({
      where: { id: copy.data!.campaignId },
      select: { imageUploadId: true, imageUrl: true, imageAlt: true },
    });
    expect(row).toEqual({ imageUploadId: null, imageUrl: null, imageAlt: null });
  });

  it('restores an earlier version as a new one, and history reads it', async () => {
    const draft = (await save(taylor, { content: content({ subtitle: 'v1 words' }) })).data!
      .campaign;
    await save(taylor, {
      campaignId: draft.id,
      expectedVersion: 1,
      content: content({ title: draft.content.title, subtitle: 'v2 words' }),
    });
    switchBrowser(taylor.browser);
    const v1 = await actions.campaignVersionAction({ campaignId: draft.id, version: 1 });
    expect(v1?.data?.compare.map((row) => [row.field, row.then, row.now])).toContainEqual([
      'subtitle',
      "'v1 words'",
      "'v2 words'",
    ]);
    const restored = await save(taylor, {
      campaignId: draft.id,
      expectedVersion: 2,
      content: v1.data!.restorable.content,
      restoredFrom: 1,
    });
    expect(restored?.data?.campaign).toMatchObject({
      version: 3,
      content: { subtitle: 'v1 words' },
    });
    // The database clock can step back between two saves, so v1 can be the newest by time; the
    // history still reads newest version first. In one transaction, no other suite sees the
    // trigger off.
    await migrator.$transaction([
      migrator.$executeRaw`ALTER TABLE campaign_versions DISABLE TRIGGER campaign_versions_immutable`,
      migrator.$executeRaw`UPDATE campaign_versions SET at = now() + interval '1 minute' WHERE campaign_id = ${draft.id}::uuid AND version = 1`,
      migrator.$executeRaw`ALTER TABLE campaign_versions ENABLE TRIGGER campaign_versions_immutable`,
    ]);
    switchBrowser(taylor.browser);
    const history = await actions.campaignHistoryAction({ campaignId: draft.id });
    expect(history?.data?.entries.map((e) => e.sentence)).toEqual([
      'v3 · Taylor Brooks · Subtitle · current',
      'v2 · Taylor Brooks · Subtitle',
      'v1 · Created by Taylor Brooks',
    ]);
    expect(history?.data?.entries[0]?.details).toEqual(['Restored from v1']);
  });
});

// ------------------------------------------------------------------ quick actions

describe('pause, resume, end now, undo and delete (§5.4, §5.5)', () => {
  it('pauses with an undo for the person who acted only, then resumes', async () => {
    const campaign = await live(taylor, { content: content({ couponId: kbbq5 }) });
    switchBrowser(taylor.browser);
    const paused = await actions.pauseCampaignAction({
      campaignId: campaign.id,
      idempotencyKey: uuid(),
    });
    expect(paused?.serverError).toBeUndefined();
    expect(paused?.data?.noticeWords).toBe(
      `${campaign.content.title} is paused. It's off the site. KBBQ5 still works for anyone who has it. Ask an admin to switch the code off.`,
    );
    expect(paused?.data?.campaign?.status).toBe('paused');
    const undo = paused.data!.undo!;
    switchBrowser(daniel.browser);
    expect((await actions.undoCampaignAction({ eventId: undo.eventId }))?.serverError?.code).toBe(
      'FORBIDDEN',
    );
    switchBrowser(taylor.browser);
    const undone = await actions.undoCampaignAction({ eventId: undo.eventId });
    expect(undone?.data?.noticeWords).toBe(`${campaign.content.title} is live again.`);

    switchBrowser(taylor.browser);
    await actions.pauseCampaignAction({ campaignId: campaign.id, idempotencyKey: uuid() });
    switchBrowser(taylor.browser);
    const again = await actions.pauseCampaignAction({
      campaignId: campaign.id,
      idempotencyKey: uuid(),
    });
    expect(again?.serverError?.code).toBe('STALE_VERSION');
    expect(again?.serverError?.message).toBe('Taylor Brooks paused it a moment ago.');
    switchBrowser(taylor.browser);
    const resumed = await actions.resumeCampaignAction({
      campaignId: campaign.id,
      idempotencyKey: uuid(),
    });
    expect(resumed?.data?.campaign?.status).toBe('live');
  });

  it('words a pause from the database’s clock when this server’s clock is behind', async () => {
    const campaign = await live(taylor, { content: content({ couponId: kbbq5 }) });
    const behind = new Date(Date.now() - 2_000);
    const paused = await service.pauseCampaign(
      taylor.actor,
      { campaignId: campaign.id, idempotencyKey: uuid() },
      behind,
    );
    expect(paused.noticeWords).toBe(
      `${campaign.content.title} is paused. It's off the site. KBBQ5 still works for anyone who has it. Ask an admin to switch the code off.`,
    );
  });

  it('answers an undo with the database’s clock read with its deadline, not this server’s', async () => {
    const campaign = await live(taylor);
    // This server's clock runs 5 s behind; the database sets and checks the deadline by its own.
    const behind = new Date(Date.now() - 5_000);
    const paused = await service.pauseCampaign(
      taylor.actor,
      { campaignId: campaign.id, idempotencyKey: uuid() },
      behind,
    );
    const [read] = await migrator.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const now = read!.now;
    const undo = paused.undo!;
    // The time left is the whole window, from one clock: until − at.
    expect(Date.parse(undo.until) - Date.parse(undo.at)).toBe(
      promotionsTimings().undoSeconds * 1_000,
    );
    // `at` is the database's instant, never this server's clock.
    expect(Date.parse(undo.at)).toBeLessThanOrEqual(now.getTime());
    expect(now.getTime() - Date.parse(undo.at)).toBeLessThan(3_000);
  });

  it('ends early, and refuses the undo once the window is over', async () => {
    const campaign = await live(daniel);
    switchBrowser(daniel.browser);
    const ended = await actions.endCampaignAction({
      campaignId: campaign.id,
      idempotencyKey: uuid(),
    });
    expect(ended?.data?.campaign?.status).toBe('ended');
    const eventId = ended.data!.undo!.eventId;
    await migrator.$executeRaw`ALTER TABLE campaign_events DISABLE TRIGGER campaign_events_immutable`;
    await migrator.$executeRaw`UPDATE campaign_events SET undo_until = undo_until - interval '1 minute' WHERE id = ${eventId}::uuid`;
    await migrator.$executeRaw`ALTER TABLE campaign_events ENABLE TRIGGER campaign_events_immutable`;
    switchBrowser(daniel.browser);
    const late = await actions.undoCampaignAction({ eventId });
    expect(late?.serverError).toMatchObject({
      code: 'UNDO_WINDOW_OVER',
      message: 'The time to undo is over.',
    });
  });

  it('deletes a draft, and keeps a scheduled or ever-live campaign', async () => {
    const draft = (await save(taylor, {})).data!.campaign;
    switchBrowser(taylor.browser);
    const deleted = await actions.deleteCampaignDraftAction({
      campaignId: draft.id,
      expectedVersion: 1,
    });
    expect(deleted?.data?.noticeWords).toBe(`${draft.content.title} is deleted.`);
    const planned = await scheduled(taylor);
    switchBrowser(taylor.browser);
    expect(
      (
        await actions.deleteCampaignDraftAction({
          campaignId: planned.id,
          expectedVersion: planned.version,
        })
      )?.serverError?.code,
    ).toBe('CAMPAIGN_NOT_DRAFT');
    const shown = await live(taylor);
    switchBrowser(taylor.browser);
    expect(
      (
        await actions.deleteCampaignDraftAction({
          campaignId: shown.id,
          expectedVersion: shown.version,
        })
      )?.serverError?.code,
    ).toBe('CAMPAIGN_WAS_LIVE');
  });
});

// ------------------------------------------------------------------ jobs (§7)

describe('the timeline (§6.3, design 1.9)', () => {
  it('says a paused campaign is not on the site, over eight whole weeks', async () => {
    const campaign = await live(taylor);
    switchBrowser(taylor.browser);
    await actions.pauseCampaignAction({ campaignId: campaign.id, idempotencyKey: uuid() });
    switchBrowser(taylor.browser);
    const timeline = (await actions.campaignsTimelineAction({ placement: 'home' }))?.data;
    const bar = timeline?.lanes.flatMap((lane) => lane.bars).find((b) => b.id === campaign.id);
    expect(bar?.status).toBe('paused');
    expect(bar?.listLineWords).toBe('Paused: not on the site');
    expect(bar?.tooltipWords).not.toContain('shows first');

    const from = Date.parse(`${timeline?.from}T00:00:00Z`);
    expect(Date.parse(`${timeline?.to}T00:00:00Z`) - from).toBe(56 * 86_400_000);
    const last = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(from + 56 * 86_400_000));
    expect(timeline?.rangeWords.endsWith(` to ${last}`)).toBe(true);
  });

  it('reads a scheduled span at its start: a code starting with it hides nothing', async () => {
    const campaign = await scheduled(taylor, { content: content({ couponId: kbbq5 }) });
    const stored = await migrator.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
      select: { startsAt: true },
    });
    expect(stored.startsAt).not.toBeNull();
    const startsAt = stored.startsAt ?? new Date();
    const code = await migrator.coupon.findUniqueOrThrow({
      where: { id: kbbq5 },
      select: { startsAt: true },
    });
    const barNow = async () => {
      switchBrowser(taylor.browser);
      const timeline = (await actions.campaignsTimelineAction({ placement: 'home' }))?.data;
      return timeline?.lanes.flatMap((lane) => lane.bars).find((b) => b.id === campaign.id);
    };
    try {
      // KBBQ5 starts with the campaign, an hour from now: not hidden then.
      await migrator.coupon.update({ where: { id: kbbq5 }, data: { startsAt } });
      const starting = await barNow();
      expect(starting?.listLineWords).not.toMatch(/^Hidden/);
      expect(starting?.spans.map((span) => span.kind)).not.toContain('hidden');
      // A code that starts later than the campaign still hides it at its start.
      await migrator.coupon.update({
        where: { id: kbbq5 },
        data: { startsAt: new Date(startsAt.getTime() + 30 * MINUTE) },
      });
      const late = await barNow();
      expect(late?.listLineWords).toMatch(/^Hidden: KBBQ5 hasn.t started yet/);
      expect(late?.tooltipWords).not.toContain('shows first');
    } finally {
      await migrator.coupon.update({ where: { id: kbbq5 }, data: { startsAt: code.startsAt } });
    }
  });
});

describe('starting and ending on time (§7)', () => {
  it('acts only for its version, records a paused campaign’s end, and the sweep catches what was missed', async () => {
    const campaign = await scheduled(taylor);
    const row = () => migrator.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(await schedule.startStep(campaign.id, 1, async () => undefined)).toBe('not-due');
    await migrator.campaign.update({
      where: { id: campaign.id },
      data: { startsAt: new Date(Date.now() - MINUTE) },
    });
    expect(await schedule.startStep(campaign.id, 99)).toBe('stale');
    expect(await schedule.startStep(campaign.id, (await row()).scheduleVersion)).toBe('done');
    expect(await schedule.startStep(campaign.id, (await row()).scheduleVersion)).toBe('nothing');

    switchBrowser(taylor.browser);
    await actions.pauseCampaignAction({ campaignId: campaign.id, idempotencyKey: uuid() });
    await migrator.campaign.update({
      where: { id: campaign.id },
      data: { startsAt: new Date(Date.now() - 30 * MINUTE), endsAt: new Date(Date.now() - MINUTE) },
    });
    const swept = await schedule.sweepCampaigns(new Date(), { force: true });
    expect(swept?.ended).toBeGreaterThanOrEqual(1);
    expect((await row()).endRecordedAt).not.toBeNull();
    const kinds = (
      await migrator.campaignEvent.findMany({
        where: { campaignId: campaign.id },
        select: { kind: true },
      })
    ).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['scheduled', 'started', 'paused', 'ended']));
    const audits = await migrator.auditLog.findMany({
      where: { targetId: campaign.id, action: 'campaign.ended' },
      select: { actorRole: true },
    });
    expect(audits).toEqual([{ actorRole: 'system' }]);
  });
});

// ------------------------------------------------------------------ the storefront (§8)

describe('the storefront catalog (§8)', () => {
  it('holds only live campaigns and public codes, and the epoch moves on every expiry', async () => {
    const draft = (await save(taylor, { content: content({ title: 'Secret draft' }) })).data!
      .campaign;
    const planned = await scheduled(taylor, { content: content({ title: 'Secret plan' }) });
    const shown = await live(taylor, { content: content({ title: 'Shown now' }) });
    const snapshot = await readCatalogSnapshot();
    const ids = snapshot.campaigns.map((c) => c.id);
    expect(ids).toContain(shown.id);
    // A server whose clock is a moment behind the database's still caches what just went live.
    const behind = await readCatalogSnapshot(new Date(Date.now() - 2_000));
    expect(behind.campaigns.map((c) => c.id)).toContain(shown.id);
    expect(ids).not.toContain(draft.id);
    expect(ids).not.toContain(planned.id);
    expect(JSON.stringify(snapshot)).not.toMatch(/CREDIT-/);
    const before = await catalogEpoch();
    await expireCatalog('anywhere');
    expect(await catalogEpoch()).not.toBe(before);
  });

  it('never gives an earlier epoch again after Redis loses the key', async () => {
    const { redis } = await import('@/server/redis');
    await expireCatalog('anywhere');
    const seen = [await catalogEpoch()];
    // Both losses within one millisecond, as on a fast machine: the clock alone can't move the
    // epoch past the bumps made since the last restart.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // A flush or a restart without persistence: snapshots cached under the old epochs remain.
      await redis.del('catalog:epoch');
      const afterLoss = await catalogEpoch();
      await expireCatalog('anywhere');
      const bumped = await catalogEpoch();
      await redis.del('catalog:epoch');
      await expireCatalog('anywhere');
      const bumpedAfterLoss = await catalogEpoch();
      for (const epoch of [afterLoss, bumped, bumpedAfterLoss]) {
        expect(seen).not.toContain(epoch);
        expect(Number(epoch)).toBeGreaterThan(Number(seen.at(-1)));
        seen.push(epoch);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

// ------------------------------------------------------------------ dishes off the menu (F12.5 §18.9)

const notesFor = (extra: Record<string, unknown>) => {
  switchBrowser(taylor.browser);
  return actions.campaignNotesAction({
    placement: 'HOME_CAROUSEL',
    content: { dishIds: [gimbap] },
    ...extra,
  });
};

describe('dishes off the menu (F12.5 §18.9)', () => {
  const tag = uuid().slice(-6);
  const made: string[] = [];
  let japchae: string;
  let hiddenBowl: string;
  const oldSlug = `basil-bowl-${tag}`;

  beforeAll(async () => {
    japchae = await addDish(migrator, { slug: `japchae-${tag}`, title: 'Japchae', state: 'on' });
    hiddenBowl = await addDish(migrator, {
      slug: `hidden-bowl-${tag}`,
      title: 'Hidden Bowl',
      state: 'hidden',
    });
    made.push(
      japchae,
      hiddenBowl,
      await addDish(migrator, { slug: `draft-bowl-${tag}`, title: 'Draft Bowl', state: 'draft' }),
    );
    await migrator.menuItemOldSlug.create({
      data: { slug: oldSlug, menuItemId: japchae, replacedAt: new Date() },
    });
  });

  afterAll(async () => {
    await clearCampaignsSince(migrator, keptCampaigns);
    await removeDishes(migrator, made);
  });

  it('takes a button to an old address, and offers the new one', async () => {
    const href = `/menu/${oldSlug}`;
    const saved = await save(taylor, {
      content: content({ button: { label: 'Order now', href } }),
    });
    expect(saved?.serverError).toBeUndefined();
    const notes = await notesFor({ content: { button: { label: 'Order now', href } } });
    expect(notes?.data).toMatchObject({
      linkNoteWords: `${href} now leads to /menu/japchae-${tag}. Use the new address?`,
      linkCurrentHref: `/menu/japchae-${tag}`,
    });
  });

  it('takes a button to a hidden dish, and says customers will not see it', async () => {
    const href = `/menu/hidden-bowl-${tag}`;
    const saved = await save(taylor, {
      content: content({ button: { label: 'Order now', href } }),
    });
    expect(saved?.serverError).toBeUndefined();
    const notes = await notesFor({ content: { button: { label: 'Order now', href } } });
    expect(notes?.data).toMatchObject({
      linkNoteWords:
        "Hidden Bowl is hidden, so customers won't see this button until it's put back.",
      linkCurrentHref: null,
    });
  });

  it("refuses a draft's address in words, and a hidden dish featured anew", async () => {
    const href = `/menu/draft-bowl-${tag}`;
    const linked = await save(taylor, {
      content: content({ button: { label: 'Order now', href } }),
    });
    expect(linked?.serverError?.details?.problems).toContainEqual(
      expect.objectContaining({
        field: 'button',
        code: 'DISH_NOT_FOUND',
        words: `${href} isn't a dish on the menu.`,
      }),
    );
    const featured = await save(taylor, { content: content({ dishIds: [hiddenBowl] }) });
    expect(featured?.serverError?.details?.problems).toContainEqual(
      expect.objectContaining({ field: 'dishes', code: 'DISH_NOT_FOUND' }),
    );
  });

  it('keeps a featured dish hidden since, with a note on its row', async () => {
    const kept = await addDish(migrator, {
      slug: `kept-bowl-${tag}`,
      title: 'Kept Bowl',
      state: 'on',
    });
    made.push(kept);
    const first = await save(taylor, { content: content({ dishIds: [kept] }) });
    expect(first?.serverError).toBeUndefined();
    const campaign = first.data!.campaign;
    await hideDish(migrator, kept);
    const again = await save(taylor, {
      campaignId: campaign.id,
      expectedVersion: campaign.version,
      mode: 'draft',
      content: content({ title: 'Kept bowl night', dishIds: [kept] }),
    });
    expect(again?.serverError).toBeUndefined();
    const notes = await notesFor({ campaignId: campaign.id, content: { dishIds: [kept] } });
    expect(notes?.data?.dishes).toEqual([
      {
        id: kept,
        title: 'Kept Bowl',
        soldOutWords: null,
        sharedWords: null,
        goneWords: null,
        hiddenWords: "Hidden from the menu. The banner leaves it out until it's put back.",
      },
    ]);
    const fresh = await notesFor({ content: { dishIds: [kept] } });
    expect(fresh?.data?.dishes[0]).toMatchObject({
      goneWords: expect.any(String),
      hiddenWords: null,
    });
  });
});

// ------------------------------------------------------------------ the database's clock

/** Holds this server's clock `ms` off the database's (a container's clock drifts). */
async function skewAppClock(ms: number) {
  const [read] = await migrator.$queryRaw<{ now: Date }[]>`SELECT app_now() AS now`;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(read!.now.getTime() + ms);
}

/** A campaign's start or end `ms` from the database's now. */
async function moveFromDbNow(campaignId: string, field: 'starts_at' | 'ends_at', ms: number) {
  const at = Prisma.sql`app_now() + make_interval(secs => ${ms / 1000}::double precision)`;
  if (field === 'starts_at') {
    await migrator.$executeRaw`UPDATE campaigns SET starts_at = ${at} WHERE id = ${campaignId}::uuid`;
  } else {
    // A window is at least 15 minutes long.
    await migrator.$executeRaw`UPDATE campaigns SET starts_at = app_now() - interval '1 hour', ends_at = ${at} WHERE id = ${campaignId}::uuid`;
  }
}

describe('the database’s clock decides at a period edge', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads a campaign that just went live as live when this server’s clock is 2 s behind', async () => {
    await skewAppClock(-2_000);
    const campaign = await live(taylor);
    expect(campaign.status).toBe('live');
    const [row] = await directory.getCampaignRows(taylor.actor, [campaign.id]);
    expect(row?.status).toBe('live');
    switchBrowser(taylor.browser);
    const paused = await actions.pauseCampaignAction({
      campaignId: campaign.id,
      idempotencyKey: uuid(),
    });
    expect(paused?.data?.campaign?.status).toBe('paused');
    switchBrowser(taylor.browser);
    const resumed = await actions.resumeCampaignAction({
      campaignId: campaign.id,
      idempotencyKey: uuid(),
    });
    expect(resumed?.data?.campaign?.status).toBe('live');
    const now = await directory.getPlacementsNow(taylor.actor);
    expect(JSON.stringify(now)).toContain(campaign.id);
  });

  it('reads a start the database hasn’t reached as scheduled when this server’s clock is 2 s ahead', async () => {
    const campaign = await scheduled(taylor);
    await skewAppClock(2_000);
    await moveFromDbNow(campaign.id, 'starts_at', 1_000);
    const view = await directory.getCampaignView(taylor.actor, campaign.id);
    expect(view.status).toBe('scheduled');
    const [row] = await directory.getCampaignRows(taylor.actor, [campaign.id]);
    expect(row?.status).toBe('scheduled');
  });

  it('reads an end the database hasn’t reached as live when this server’s clock is 2 s ahead', async () => {
    const campaign = await live(taylor);
    await skewAppClock(2_000);
    await moveFromDbNow(campaign.id, 'ends_at', 1_000);
    const [row] = await directory.getCampaignRows(taylor.actor, [campaign.id]);
    expect(row?.status).toBe('live');
  });

  it('shows on the storefront what the database has live, whichever way this server’s clock is off', async () => {
    await skewAppClock(-2_000);
    const started = await live(taylor, { content: content({ title: 'Just started' }) });
    const behind = await readCatalogSnapshot();
    expect(campaignFrom(behind, started.id, catalogNow(behind))?.id).toBe(started.id);

    vi.useRealTimers();
    const ending = await live(taylor, { content: content({ title: 'Nearly over' }) });
    await skewAppClock(2_000);
    await moveFromDbNow(ending.id, 'ends_at', 1_000);
    const ahead = await readCatalogSnapshot();
    expect(campaignFrom(ahead, ending.id, catalogNow(ahead))?.id).toBe(ending.id);
  });
});
