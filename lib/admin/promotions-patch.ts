import type { CampaignRow, CampaignView } from '@/server/modules/campaigns/schema';
import { headerStatusWords, READ_ONLY_WORDS } from '@/server/modules/campaigns/text';

/*
 * A quick action's answer drawn on a campaign's page before the page is read again (F12 design
 * 3.2, staff acceptance S1): the answer carries the campaign's row, and the header, its actions,
 * its Undo and the save bar follow from it at once.
 */

/** The save bar a status gives someone who may change the campaign (rules.ts `saveBarOf`). */
const saveBarFor = (status: CampaignRow['status']): CampaignView['save'] =>
  status === 'ended'
    ? null
    : status === 'draft'
      ? 'draft-or-publish'
      : status === 'live'
        ? 'save-live'
        : 'save';

/** The page's view with the answer's row over it; another campaign's row changes nothing. */
export function viewWithRow(view: CampaignView, row: CampaignRow, now: Date): CampaignView {
  if (view.id !== row.id) return view;
  const header = headerStatusWords(
    {
      status: row.status,
      words: row.statusWords,
      spoken: row.statusSpoken,
      endsAt: row.effectiveEndsAt ? new Date(row.effectiveEndsAt) : null,
    },
    now,
    view.timeZone,
  );
  // Read-only for her already (the demo, a role that reads only): it stays so.
  const readOnly = view.save === null && view.status !== 'ended';
  return {
    ...view,
    status: row.status,
    statusWords: header.words,
    statusSpoken: header.spoken,
    showing: row.showing,
    version: row.version,
    scheduleVersion: row.scheduleVersion,
    actions: row.actions,
    undo: row.undo,
    save: readOnly ? null : saveBarFor(row.status),
    readOnlyWords: row.status === 'ended' && !readOnly ? READ_ONLY_WORDS.ended : view.readOnlyWords,
  };
}
