'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Ellipsis } from 'lucide-react';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { callAction } from '@/lib/action-result';
import { firstName, KIND_CHIPS, STATUS_CHIPS } from '@/lib/admin/support-text';
import { formatPrice } from '@/lib/format';
import { isSitePath } from '@/lib/navigation';
import { RemoveCreditDialog } from './dialogs/remove-credit-dialog';
import { MONEY_HINT, useStepUp } from './dialogs/use-step-up';

/*
 * The order detail's Support section (F10 design 3.21): the order's cases and the credit issued
 * on it (ADMIN removes one from its row menu, A78.2), and "Retry refund" when an automatic card refund hasn't gone through. SUPPORT and ADMIN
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
  if (support.cases.length === 0 && support.creditedCents === 0 && support.credits.length === 0)
    return null;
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
        <OrderCredits support={support} detailId={detail.id} />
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

const CREDIT_STATES: Record<string, string> = {
  available: 'Available',
  held: 'On hold',
  used: 'Used',
  expired: 'Expired',
  removed: 'Removed',
};

/** A78.2: the credits issued on this order; ADMIN removes an available one from its row menu. */
function OrderCredits({ support, detailId }: { support: Support; detailId: string }) {
  const shell = useStaffShell();
  const queryClient = useQueryClient();
  const [removing, setRemoving] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const canRemove = shell.user.role === 'admin' && !shell.readOnly;
  if (support.credits.length === 0) return null;
  const chosen = support.credits.find((credit) => credit.couponId === removing) ?? null;
  return (
    <>
      <ul className="divide-y divide-neutral-6">
        {support.credits.map((credit) => (
          <li key={credit.couponId} className="flex items-start justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="text-body-4 font-medium text-neutral-1 tabular-nums">
                {formatPrice(credit.cents)} · {credit.last4}
              </p>
              {credit.expiresOnWords ? (
                <p className="text-body-5 text-neutral-3">expires {credit.expiresOnWords}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1 text-body-5 text-neutral-1">
              {CREDIT_STATES[credit.state]}
              {canRemove && credit.state === 'available' ? (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-touch"
                      aria-label={`More actions for credit ${credit.last4}`}
                      onClick={(event) => {
                        opener.current = event.currentTarget;
                      }}
                    >
                      <Ellipsis className="size-4" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuLabel className="sr-only">Credit {credit.last4}</DropdownMenuLabel>
                    <DropdownMenuItem onSelect={() => setRemoving(credit.couponId)}>
                      Remove credit
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {chosen ? (
        <RemoveCreditDialog
          customerName={support.customerName}
          credit={chosen}
          onClose={() => {
            setRemoving(null);
            requestAnimationFrame(() => opener.current?.focus());
          }}
          onDone={(notice) => {
            setRemoving(null);
            if (notice) showBoardNotice(notice);
            void queryClient.invalidateQueries({ queryKey: ['board', 'detail', detailId] });
          }}
        />
      ) : null}
    </>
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
