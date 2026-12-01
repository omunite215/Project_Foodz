import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserActor } from '@/server/auth/session';
import type { CampaignRow } from './schema';

const mocks = vi.hoisted(() => ({
  undoCampaign: vi.fn<(ctx: unknown, eventId: string) => Promise<Record<string, unknown>>>(),
  getCampaignRows: vi.fn<(actor: unknown, ids: string[], now: Date) => Promise<unknown[]>>(),
  unused: () => {
    throw new Error('Not used by an undo.');
  },
}));
vi.mock('@/server/db/context', () => ({
  runAs: (_actor: unknown, work: (ctx: unknown) => unknown) => work({}),
}));
vi.mock('./repo', () => ({ undoCampaign: mocks.undoCampaign }));
vi.mock('./directory', () => ({
  getCampaignRows: mocks.getCampaignRows,
  getCampaignView: mocks.unused,
  nameFor: mocks.unused,
  storeClock: async () => ({ zone: 'America/New_York', openingHours: {} }),
  viewerOf: mocks.unused,
}));
vi.mock('./live', () => ({ announceCampaign: async () => {}, sendSchedule: async () => {} }));
vi.mock('@/server/modules/audit/service', () => ({ audit: async () => {} }));
vi.mock('@/server/modules/menu/catalog', () => ({ pictureHosts: () => [] }));
vi.mock('@/server/modules/menu/links', () => ({
  isKnownPage: () => true,
  verifySiteLink: mocks.unused,
}));

process.env.LOG_LEVEL = 'silent';

const { undoCampaign } = await import('./service');

const taylor: UserActor = {
  kind: 'user',
  userId: '0193a000-0000-7000-8000-000000000001',
  role: 'content_editor',
  isDemo: false,
};
const campaignId = '0193a000-0000-7000-8000-0000000000c1';
const eventId = '0193a000-0000-7000-8000-0000000000e1';

// The database's clock: the campaign started a moment ago.
const databaseNow = new Date('2026-12-01T15:00:00.500Z');
// This server's clock is 2 s behind it, so its own read still calls the campaign scheduled.
const appNow = new Date(databaseNow.getTime() - 2_000);

const rowAt = (status: CampaignRow['status']) =>
  ({
    id: campaignId,
    title: 'Thai week',
    status,
    startsAt: '2026-12-01T15:00:00.000Z',
    endsAt: '2026-12-08T05:00:00.000Z',
    version: 2,
  }) as CampaignRow;

beforeEach(() => {
  mocks.undoCampaign.mockReset().mockResolvedValue({
    outcome: 'done',
    campaignId,
    eventId: '0193a000-0000-7000-8000-0000000000e2',
    step: 'pause',
    scheduleVersion: 3,
    // What `app_undo_campaign` read at the instant of its write.
    status: 'live',
    startsAt: '2026-12-01 15:00:00',
    endsAt: '2026-12-08 05:00:00',
  });
  mocks.getCampaignRows.mockReset().mockResolvedValue([rowAt('scheduled')]);
});

describe('undoCampaign', () => {
  it('words the notice from the database’s status when this server’s clock is behind', async () => {
    const undone = await undoCampaign(taylor, { eventId }, appNow);
    expect(undone.noticeWords).toBe('Thai week is live again.');
  });

  it('says scheduled again when the database still had it scheduled', async () => {
    mocks.undoCampaign.mockResolvedValueOnce({
      outcome: 'done',
      campaignId,
      eventId: '0193a000-0000-7000-8000-0000000000e2',
      step: 'pause',
      scheduleVersion: 3,
      status: 'scheduled',
      startsAt: '2026-12-02 15:00:00',
      endsAt: '2026-12-08 05:00:00',
    });
    const undone = await undoCampaign(taylor, { eventId }, appNow);
    expect(undone.noticeWords).toBe('Thai week is scheduled again.');
  });
});
