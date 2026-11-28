'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { type ReactNode, useId, useRef, useState } from 'react';
import { retryAutoRefundAction } from '@/server/modules/support/staff-actions';
import type { FullOrderDetail } from '@/server/modules/board/schema';
import { showBoardNotice } from '@/components/admin/board-notices';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import { OutcomeBox } from '@/components/board/dialogs/dialog-fields';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { firstName, KIND_CHIPS, STATUS_CHIPS } from '@/lib/admin/support-text';
import { formatPrice } from '@/lib/format';
import { isSitePath } from '@/lib/navigation';
import { MONEY_HINT, useStepUp } from './dialogs/use-step-up';

/*
 * The order detail's Support section (F10 design 3.21): the order's cases and the credit issued
 * on it, and "Retry refund" when an automatic card refund hasn't gone through. SUPPORT and ADMIN
 * only; never on the kitchen's shape. "Refund part of this order" waits for the server's order
 * mode of the refund dialog's opening, which answers cases only.
 */

type Support = NonNullable<FullOrderDetail['support']>;

const caseHref = (caseId: string) => {
  const href = `/admin/support/${caseId}`;
  return isSitePath(href) ? href : '/admin/support';
};
const lookup = (table: Record<string, string>, key: string) =>
  Object.entries(table).find(([entry]) => entry === key)?.[1] ?? key;

export function OrderSupportSection({
  detail,
  support,
  level,
}: {
  detail: FullOrderDetail;
  support: Support;
  level: 'h2' | 'h3';
}) {
  const id = useId();
  const Heading = level;
  if (support.cases.length === 0 && support.creditedCents === 0) return null;
  return (
    <section aria-labelledby={id}>
      <Heading id={id} className="text-body-3 font-semibold text-neutral-1">
        Support
      </Heading>
      <div className="mt-3 space-y-3">
        {support.cases.length > 0 ? (
          <ul className="space-y-1 text-body-4">
            {support.cases.map((row) => (
              <li key={row.caseId}>
                <Link href={caseHref(row.caseId)} className="underline underline-offset-4">
                  Case {row.number} · {lookup(KIND_CHIPS, row.kind)} ·{' '}
                  {lookup(STATUS_CHIPS, row.status)}
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
        {support.creditedCents > 0 ? (
          <p className="text-body-5 text-neutral-1">
            Credit issued on this order: {formatPrice(support.creditedCents)}
          </p>
        ) : null}
        {support.actions.openCaseId ? (
          <p className="text-body-5 text-neutral-1">
            {firstName(detail.customer.name)} has a request open.{' '}
            <Link
              href={caseHref(support.actions.openCaseId)}
              className="font-medium underline underline-offset-4"
            >
              Open the case
            </Link>
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** "This refund hasn't gone through after several tries." with "Retry refund" (A77.2). */
export function SlowRefundAlert({
  detail,
  children,
}: {
  detail: FullOrderDetail;
  children: ReactNode;
}) {
  const shell = useStaffShell();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const canRetry = Boolean(detail.support?.actions.retryAutoRefund) && !shell.readOnly;
  if (!canRetry) return <>{children}</>;
  return (
    <>
      <FormAlert
        variant="warning"
        className="mt-3"
        action={
          <Button
            ref={opener}
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            onClick={() => setOpen(true)}
          >
            Retry refund
          </Button>
        }
      >
        This refund hasn&apos;t gone through after several tries.
      </FormAlert>
      {open ? (
        <RetryAutoRefundDialog
          detail={detail}
          onClose={() => {
            setOpen(false);
            requestAnimationFrame(() => opener.current?.focus());
          }}
          onDone={(notice) => {
            setOpen(false);
            showBoardNotice(notice);
            void queryClient.invalidateQueries({ queryKey: ['board', 'detail', detail.id] });
          }}
        />
      ) : null}
    </>
  );
}

function RetryAutoRefundDialog({
  detail,
  onClose,
  onDone,
}: {
  detail: FullOrderDetail;
  onClose: () => void;
  onDone: (notice: string) => void;
}) {
  const cents = detail.money.refund.amountCents ?? detail.money.totalCents;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stepUp = useStepUp(false);
  return (
    <ActionDialog
      open
      title={`Try the ${formatPrice(cents)} refund again?`}
      pending={pending}
      safeLabel="Cancel"
      actionLabel="Try again"
      pendingLabel="Sending…"
      onClose={onClose}
      onSubmit={() => {
        setPending(true);
        void callAction(() =>
          retryAutoRefundAction({
            orderId: detail.id,
            orderVersion: detail.version,
            ...stepUp.payload(),
          }),
        ).then((outcome) => {
          setPending(false);
          if (outcome.ok) onDone(`Refund of ${formatPrice(cents)} sent again.`);
          else if (!stepUp.handle(outcome.error)) setError(outcome.error.message);
          return outcome.ok;
        });
      }}
    >
      {error ? (
        <FormAlert variant="error" className="mb-4">
          {error}
        </FormAlert>
      ) : null}
      <OutcomeBox
        lines={[
          `We'll send a new refund of ${formatPrice(cents)} to ${detail.money.cardLabel ?? 'the card'}. The failed one stays in the record.`,
        ]}
      />
      <div className="mt-4">{stepUp.field(MONEY_HINT)}</div>
    </ActionDialog>
  );
}
