import type { getCasePage } from '@/server/modules/support/case-page';

/*
 * The staff case page's data (contract §7.2, `caseAction`): the case as the viewer may read it.
 * A real case read by the demo admin is masked (A83.1): it carries the header facts only.
 */

export type CasePageView = Awaited<ReturnType<typeof getCasePage>>;
/** A case the viewer reads in full. */
export type FullCaseView = Extract<CasePageView, { customer: unknown }>;
/** A real case read by the demo admin: kind, status, due and order number only. */
export type MaskedCaseView = Exclude<CasePageView, FullCaseView>;

export const isFullCase = (view: CasePageView): view is FullCaseView => 'customer' in view;
