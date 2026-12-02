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
