import type { RestoreRequest } from './campaign-history';

/*
 * Switching a page's sections (a campaign's Campaign and History, a coupon's Details, Uses and
 * History) mounts the page afresh: its key carries the view. The section link leaves a note for
 * the view it opens, so that page moves focus to its panel's heading (design 4, F11 2.1), while a
 * page opened any other way keeps the page's own focus.
 */

let arriving: string | null = null;

/** Called by a section link that changes the view. */
export function arriveAt(view: string) {
  arriving = view;
}

/** True once when `view` was opened by its section link; the note is used up either way. */
export function arrivedAt(view: string): boolean {
  const hit = arriving === view;
  arriving = null;
  return hit;
}

/*
 * A version restored from History (design 4, staff acceptance M2): the Campaign view mounts
 * afresh with the server's values, so the restore waits here for that mount to take it.
 */
let restoring: { campaignId: string; request: RestoreRequest } | null = null;

/** Called by History's "Restore this version" before it switches to the Campaign view. */
export function leaveRestore(campaignId: string, request: RestoreRequest) {
  restoring = { campaignId, request };
}

/** The restore waiting for this campaign's Campaign view, once; null when there is none. */
export function takeRestore(campaignId: string): RestoreRequest | null {
  const waiting = restoring;
  restoring = null;
  return waiting?.campaignId === campaignId ? waiting.request : null;
}
