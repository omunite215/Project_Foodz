'use client';

import { useRef, useState } from 'react';
import { removeCreditAction } from '@/server/modules/support/staff-actions';
import { REMOVE_CREDIT_REASONS } from '@/server/modules/support/schema';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import {
  focusFirstProblem,
  OutcomeBox,
  ReasonFieldset,
  StaffNoteField,
} from '@/components/board/dialogs/dialog-fields';
import { callAction } from '@/lib/action-result';
import { REMOVE_LABELS, textProblem } from '@/lib/admin/dialog-text';
import { firstName, shortPerson } from '@/lib/admin/support-text';
import { formatPrice } from '@/lib/format';
import { useFailure } from './failure';
import { MONEY_HINT, useStepUp } from './use-step-up';

/*
 * Remove credit (F10 design 3.22, A78.2): ADMIN takes back an available store credit with a
 * reason the customer sees and the code step. Opened from the case's customer panel and from the
 * order detail's Support section.
 */

/** A credit as the remove dialog needs it: from the case's customer panel or the order detail. */
export interface RemovableCredit {
  couponId: string;
  last4: string;
  cents: number;
  sourceOrderNumber: string | null;
  expiresOnWords: string | null;
}

export function RemoveCreditDialog({
  customerName,
  credit,
  onClose,
  onDone,
}: {
  customerName: string | null;
  credit: RemovableCredit | null;
  onClose: () => void;
  onDone: (boardNotice: string | null) => void;
}) {
  const first = firstName(customerName);
  const formRef = useRef<HTMLFormElement>(null);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const stepUp = useStepUp(false);
  const failure = useFailure();
  const chosen = REMOVE_CREDIT_REASONS.find((value) => value === reason);
  if (!credit) return null;
  return (
    <ActionDialog
      open
      title={`Remove ${shortPerson(customerName)}'s ${formatPrice(credit.cents)} credit?`}
      pending={pending}
      irreversible
      danger
      safeLabel="Keep credit"
      actionLabel="Remove credit"
      pendingLabel="Removing…"
      closeOnly={failure.alert?.closeOnly}
      formRef={formRef}
      onClose={onClose}
      onSubmit={() => {
        const found: Record<string, string> = {};
        if (!chosen) found.reason = 'Choose a reason.';
        const problem = textProblem(
          message,
          { required: chosen === 'other', max: 200 },
          { empty: `Write the reason ${first} will see.` },
        );
        if (problem) found.message = problem;
        setErrors(found);
        if (Object.keys(found).length > 0 || !chosen) {
          focusFirstProblem(formRef.current);
          return;
        }
        setPending(true);
        void callAction(() =>
          removeCreditAction({
            couponId: credit.couponId,
            reason: chosen,
            ...(message.trim() ? { message } : {}),
            ...stepUp.payload(),
          }),
        ).then((outcome) => {
          setPending(false);
          if (outcome.ok)
            onDone(`Removed ${shortPerson(customerName)}'s ${formatPrice(credit.cents)} credit.`);
          else if (!stepUp.handle(outcome.error)) failure.show(outcome.error);
          return outcome.ok;
        });
      }}
    >
      {failure.node}
      <p className="rounded-xl bg-neutral-7 p-4 text-body-5 text-neutral-1 tabular-nums">
        {formatPrice(credit.cents)} · {credit.last4}
        {credit.sourceOrderNumber ? ` · from order ${credit.sourceOrderNumber}` : ''}
        {credit.expiresOnWords ? ` · expires ${credit.expiresOnWords}` : ''}
      </p>
      <div className="mt-4">
        <ReasonFieldset
          name="remove"
          legend={`Reason ${first} sees`}
          reasons={REMOVE_CREDIT_REASONS}
          labels={REMOVE_LABELS}
          value={reason}
          error={errors.reason ?? null}
          onChange={setReason}
        />
      </div>
      {chosen === 'other' ? (
        <label className="mt-3 block text-body-4 font-medium text-neutral-1">
          Reason {first} sees
          <textarea
            id="remove-message"
            value={message}
            rows={2}
            maxLength={200}
            aria-invalid={errors.message ? true : undefined}
            onChange={(event) => setMessage(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4 font-normal"
          />
        </label>
      ) : null}
      {errors.message ? (
        <p className="mt-1 text-body-5 font-medium text-destructive">{errors.message}</p>
      ) : null}
      <div className="mt-4">
        <StaffNoteField
          required={false}
          value={note}
          error={null}
          onChange={setNote}
          onBlur={() => undefined}
        />
      </div>
      <div className="mt-4">
        <OutcomeBox
          lines={[
            'It stops working at once.',
            `${first} sees it removed by Foodz${chosen ? `: ${chosen === 'other' ? message.trim() || '…' : REMOVE_LABELS[chosen]}` : ''}, and gets one notice.`,
            "It can't be undone.",
          ]}
        />
      </div>
      <div className="mt-4">{stepUp.field(MONEY_HINT)}</div>
    </ActionDialog>
  );
}
