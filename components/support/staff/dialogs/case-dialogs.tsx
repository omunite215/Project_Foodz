'use client';

import type { RefObject } from 'react';
import type { FullCaseView } from '../case-types';
import { DecideRefundDialog } from './decide-refund-dialog';
import { CloseReportDialog, DecideReportDialog } from './report-dialogs';
import {
  AskCustomerDialog,
  CancelOrderDialog,
  CantCancelDialog,
  CreditInsteadDialog,
  ReplyAndCloseDialog,
  RetryRefundDialog,
} from './small-dialogs';
import { RemoveCreditDialog } from './remove-credit-dialog';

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

export function CaseDialogs({ view, open, couponId, onClose, onDone }: CaseDialogsProps) {
  if (!open) return null;
  const done = (boardNotice: string | null, askedAdmin = false) =>
    onDone({ boardNotice, askedAdmin });
  const base = { view, onClose, onDone: done };
  switch (open) {
    case 'decide-refund':
    case 'nothing-owed':
      return (
        <DecideRefundDialog
          target={{
            mode: 'case',
            caseId: view.caseId,
            caseVersion: view.version,
            customer: view.customer.name,
            orderNumber: view.orderNumber,
            nothingOwed: open === 'nothing-owed',
          }}
          onClose={onClose}
          onDone={done}
        />
      );
    case 'ask-customer':
      return <AskCustomerDialog {...base} />;
    case 'retry-refund':
      return <RetryRefundDialog {...base} />;
    case 'credit-instead':
      return <CreditInsteadDialog {...base} />;
    case 'cancel-order':
      return <CancelOrderDialog {...base} />;
    case 'cant-cancel':
      return <CantCancelDialog {...base} />;
    case 'reply-and-close':
      return <ReplyAndCloseDialog {...base} />;
    case 'decide-report':
      return <DecideReportDialog {...base} />;
    case 'close-report':
      return <CloseReportDialog {...base} />;
    case 'remove-credit':
      return (
        <RemoveCreditDialog
          customerName={view.customer.name}
          credit={view.customer.credits.find((row) => row.couponId === couponId) ?? null}
          onClose={onClose}
          onDone={done}
        />
      );
    default:
      return null;
  }
}
