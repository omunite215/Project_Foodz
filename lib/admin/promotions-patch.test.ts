import { describe, expect, it } from 'vitest';
import type { CampaignRow, CampaignView } from '@/server/modules/campaigns/schema';
import { CAMPAIGN_ROWS, KBBQ_VIEW, T } from '@/components/promotions/promotions.fixtures';
import { viewWithRow } from './promotions-patch';

const editable: CampaignView = { ...KBBQ_VIEW, readOnlyWords: null };
const kbbqRow = CAMPAIGN_ROWS[0]!;

const paused: CampaignRow = {
  ...kbbqRow,
  status: 'paused',
  statusWords: 'Paused by Taylor Brooks at 5:30 pm',
  statusSpoken: 'Paused, by Taylor Brooks at 5:30 pm',
  showing: null,
  actions: { ...kbbqRow.actions, pause: false, resume: true },
  undo: { eventId: '0196a1b2-0000-7000-8000-0000000001aa', until: T, step: 'pause' },
};

describe('a quick action’s answer on the campaign’s page (design 3.2, staff acceptance S1)', () => {
  it('turns the header, its actions, the Undo and the save bar at once', () => {
    const view = viewWithRow(editable, paused, new Date(T));
    expect(view.status).toBe('paused');
    expect(view.statusWords).toBe('Paused by Taylor Brooks at 5:30 pm');
    expect(view.actions.resume).toBe(true);
    expect(view.undo?.eventId).toBe(paused.undo?.eventId);
    expect(view.save).toBe('save');
    expect(view.showing).toBeNull();
    // What the page alone knows stays.
    expect(view.content).toBe(editable.content);
    expect(view.schedule).toBe(editable.schedule);
  });

  it('gives a live campaign’s header its end, as the server words it', () => {
    const view = viewWithRow({ ...editable, status: 'paused' }, kbbqRow, new Date(T));
    expect(view.status).toBe('live');
    expect(view.save).toBe('save-live');
    expect(view.statusWords).toMatch(/^.+ · .+$/);
  });

  it('ends it read-only in the ended words, and leaves another campaign alone', () => {
    const ended = viewWithRow(
      editable,
      { ...kbbqRow, status: 'ended', statusWords: 'Ended early', statusSpoken: 'Ended early' },
      new Date(T),
    );
    expect(ended.save).toBeNull();
    expect(ended.readOnlyWords).toBe('It has ended. Duplicate it to run it again.');
    expect(viewWithRow(editable, { ...paused, id: 'another' }, new Date(T))).toBe(editable);
  });

  it('keeps a read-only page read-only', () => {
    const demo = viewWithRow(
      { ...KBBQ_VIEW, save: null, readOnlyWords: 'Read-only in the demo' },
      paused,
      new Date(T),
    );
    expect(demo.save).toBeNull();
    expect(demo.readOnlyWords).toBe('Read-only in the demo');
  });
});
