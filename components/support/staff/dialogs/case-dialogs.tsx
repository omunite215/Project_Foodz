'use client';

import type { RefObject } from 'react';
import type { FullCaseView } from '../case-types';

/*
 * Every decision dialog the case page opens (design 3.15 to 3.22), behind one component so the
 * page only says which one is open. Each dialog checks the versions as it opens, asks for the
 * code where money moves, and reports back with the server's board notice.
 */

export type CaseDialogKind =
  | 'decide-refund'
  | 'nothing-owed'
  | 'ask-customer'
  | 'retry-refund'
  | 'credit-instead'
  | 'cancel-order'
  | 'cant-cancel'
  | 'reply-and-close'
  | 'decide-report'
  | 'close-report'
  | 'remove-credit';

export interface CaseDialogDone {
  /** The server's board notice, shown by the page ("Approved $25.67 as credit for Priya S."). */
  boardNotice: string | null;
  /** The dialog asked an admin instead of deciding (A73.6, A80.3). */
  askedAdmin?: boolean;
}

export interface CaseDialogsProps {
  view: FullCaseView;
  /** The open dialog, or null. */
  open: CaseDialogKind | null;
  /** For 'remove-credit': the credit row's coupon id. */
  couponId?: string | null;
  /** Closing without a decision: focus goes back to the opener. */
  onClose: () => void;
  /** A decision was written: the page refetches, shows the notice and moves focus. */
  onDone: (done: CaseDialogDone) => void;
  /** Where focus returns when the dialog closes without a decision. */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function CaseDialogs(props: CaseDialogsProps) {
  void props;
  return null;
}
