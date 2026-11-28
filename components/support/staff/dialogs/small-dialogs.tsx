'use client';

import { useRef, useState } from 'react';
import {
  answerOrderHelpAction,
  askCustomerAction,
  creditInsteadAction,
  removeCreditAction,
  retryAutoRefundAction,
  retryRefundAction,
} from '@/server/modules/support/staff-actions';
import { CANT_CANCEL_REASONS, REMOVE_CREDIT_REASONS } from '@/server/modules/support/schema';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import { CancelDialog } from '@/components/board/dialogs/cancel-dialog';
import {
  focusFirstProblem,
  OutcomeBox,
  ReasonFieldset,
  StaffNoteField,
  TickRow,
} from '@/components/board/dialogs/dialog-fields';
import { detailAsCard, useStaffOrderDetail } from '@/components/board/detail/staff-order-detail';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { FormAlert } from '@/components/forms/form-alert';
import { type ActionFailure, callAction } from '@/lib/action-result';
import {
  CANT_CANCEL_LABELS,
  limitWords,
  REMOVE_LABELS,
  textProblem,
} from '@/lib/admin/dialog-text';
import { firstName, shortPerson } from '@/lib/admin/support-text';
import { formatPrice } from '@/lib/format';
import { useOnline } from '@/lib/use-online';
import type { FullCaseView } from '../case-types';
import { MONEY_HINT, useStepUp } from './use-step-up';

/*
 * The case page's smaller dialogs (F10 design 3.16 to 3.18, 3.22): ask the customer, try a
 * failed refund again, credit instead, the order-help answers, cancelling through F5's dialog,
 * and removing a credit. Each sends once, words its races from the server and hands back the
 * server's board notice.
 */

interface DialogBase {
  view: FullCaseView;
  onClose: () => void;
  onDone: (boardNotice: string | null) => void;
}

/** Shared failure handling: the code step, a race (close only), or the server's words. */
function useFailure() {
  const [alert, setAlert] = useState<{
    text: string;
    closeOnly: boolean;
    variant: 'info' | 'error';
  } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  return {
    alert,
    show(failure: ActionFailure) {
      const words =
        typeof failure.details?.words === 'string' ? failure.details.words : failure.message;
      const race = failure.code === 'CASE_CHANGED' || failure.code === 'CASE_HELD';
      setAlert({
        text: limitWords(failure.code, words),
        closeOnly: race && failure.details?.closeOnly !== false,
        variant: race ? 'info' : 'error',
      });
      requestAnimationFrame(() => ref.current?.focus());
    },
    node: (
      <div ref={ref} tabIndex={-1} className="focus:outline-none">
        {alert ? (
          <FormAlert variant={alert.variant} className="mb-4">
            {alert.text}
          </FormAlert>
        ) : null}
      </div>
    ),
  };
}

// ------------------------------------------------------------------ ask (3.16)

export function AskCustomerDialog({ view, onClose, onDone }: DialogBase) {
  const first = firstName(view.customer.name);
  const formRef = useRef<HTMLFormElement>(null);
  const [question, setQuestion] = useState('');
  const [photo, setPhoto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const failure = useFailure();
  const sees = `${question.trim()}${photo ? ' A photo would help.' : ''}`.trim();
  return (
    <ActionDialog
      open
      title={`Ask ${shortPerson(view.customer.name)} a question`}
      pending={pending}
      safeLabel="Cancel"
      actionLabel="Send question"
      pendingLabel="Sending…"
      closeOnly={failure.alert?.closeOnly}
      formRef={formRef}
      onClose={onClose}
      onSubmit={() => {
        const problem = textProblem(
          question,
          { required: true, max: 500 },
          { empty: 'Write a question.' },
        );
        setError(problem);
        if (problem) {
          focusFirstProblem(formRef.current);
          return;
        }
        setPending(true);
        void callAction(() =>
          askCustomerAction({
            caseId: view.caseId,
            caseVersion: view.version,
            takeOver: true,
            question,
            askForPhoto: photo,
          }),
        ).then((outcome) => {
          setPending(false);
          if (outcome.ok)
            onDone(
              outcome.data.boardNotice ?? `Question sent to ${shortPerson(view.customer.name)}.`,
            );
          else failure.show(outcome.error);
          return outcome.ok;
        });
      }}
    >
      {failure.node}
      <label className="block text-body-4 font-medium text-neutral-1">
        Question for {first}
        <textarea
          id="question"
          value={question}
          rows={3}
          maxLength={500}
          aria-invalid={error ? true : undefined}
          aria-describedby="question-hint"
          onChange={(event) => setQuestion(event.target.value)}
          className="mt-1 block w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4 font-normal"
        />
      </label>
      <p id="question-hint" className="mt-1 text-body-5 text-neutral-3">
        {first} sees this signed Foodz support, by email and on the order page. The case waits and
        its clock stops until {first} answers.
      </p>
      {error ? <p className="mt-1 text-body-5 font-medium text-destructive">{error}</p> : null}
      <div className="mt-3">
        <TickRow id="ask-photo" checked={photo} onChange={setPhoto}>
          Ask for a photo
        </TickRow>
      </div>
      <div className="mt-4">
        <OutcomeBox
          lines={[
            ...(sees ? [`${first} will see: ${sees}`] : []),
            `If ${first} doesn't answer in 24 hours, we remind them once. After 48 hours the request closes.`,
          ]}
        />
      </div>
    </ActionDialog>
  );
}

// ------------------------------------------------------------------ a failed refund (3.17)

export function RetryRefundDialog({
  view,
  onClose,
  onDone,
  auto,
}: DialogBase & {
  auto?: { orderId: string; orderVersion: number; cents: number; cardLabel: string | null };
}) {
  const refund = view.money.refund;
  const cents = auto?.cents ?? refund?.cents ?? 0;
  const card = auto?.cardLabel ?? view.money.cardLabel ?? 'the card';
  const [pending, setPending] = useState(false);
  const stepUp = useStepUp(false);
  const failure = useFailure();
  return (
    <ActionDialog
      open
      title={`Try the ${formatPrice(cents)} refund again?`}
      pending={pending}
      safeLabel="Cancel"
      actionLabel="Try again"
      pendingLabel="Sending…"
      closeOnly={failure.alert?.closeOnly}
      onClose={onClose}
      onSubmit={() => {
        setPending(true);
        const call = auto
          ? callAction(() =>
              retryAutoRefundAction({
                orderId: auto.orderId,
                orderVersion: auto.orderVersion,
                ...stepUp.payload(),
              }),
            )
          : callAction(() =>
              retryRefundAction({
                caseId: view.caseId,
                caseVersion: view.version,
                ...stepUp.payload(),
              }),
            );
        void call.then((outcome) => {
          setPending(false);
          if (outcome.ok) {
            const notice = 'boardNotice' in outcome.data ? outcome.data.boardNotice : null;
            onDone(
              typeof notice === 'string' ? notice : `Refund of ${formatPrice(cents)} sent again.`,
            );
          } else if (!stepUp.handle(outcome.error)) failure.show(outcome.error);
          return outcome.ok;
        });
      }}
    >
      {failure.node}
      <OutcomeBox
        lines={[
          `We'll send a new refund of ${formatPrice(cents)} to ${card}. The failed one stays in the record.`,
        ]}
      />
      <div className="mt-4">{stepUp.field(MONEY_HINT)}</div>
    </ActionDialog>
  );
}

export function CreditInsteadDialog({ view, onClose, onDone }: DialogBase) {
  const first = firstName(view.customer.name);
  const cents = view.money.refund?.cents ?? 0;
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const stepUp = useStepUp(false);
  const failure = useFailure();
  return (
    <ActionDialog
      open
      title={`Give ${shortPerson(view.customer.name)} ${formatPrice(cents)} credit instead?`}
      pending={pending}
      irreversible
      safeLabel="Cancel"
      actionLabel={`Give ${formatPrice(cents)} credit`}
      pendingLabel="Sending…"
      closeOnly={failure.alert?.closeOnly}
      onClose={onClose}
      onSubmit={() => {
        setPending(true);
        void callAction(() =>
          creditInsteadAction({
            caseId: view.caseId,
            caseVersion: view.version,
            ...(note.trim() ? { note } : {}),
            ...stepUp.payload(),
          }),
        ).then((outcome) => {
          setPending(false);
          if (outcome.ok)
            onDone(
              outcome.data.boardNotice ??
                `Gave ${shortPerson(view.customer.name)} ${formatPrice(cents)} credit instead.`,
            );
          else if (!stepUp.handle(outcome.error)) failure.show(outcome.error);
          return outcome.ok;
        });
      }}
    >
      {failure.node}
      <OutcomeBox
        lines={[
          `${first} gets ${formatPrice(cents)} Foodz credit and one email.`,
          'Nothing more is sent to the card.',
        ]}
      />
      <div className="mt-4">
        <StaffNoteField
          required={false}
          value={note}
          error={null}
          onChange={setNote}
          onBlur={() => undefined}
        />
      </div>
      <div className="mt-4">{stepUp.field(MONEY_HINT)}</div>
    </ActionDialog>
  );
}

// ------------------------------------------------------------------ order help (3.18)

export function CantCancelDialog({ view, onClose, onDone }: DialogBase) {
  const first = firstName(view.customer.name);
  const formRef = useRef<HTMLFormElement>(null);
  const [reason, setReason] = useState('');
  const [text, setText] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const failure = useFailure();
  const chosen = CANT_CANCEL_REASONS.find((value) => value === reason);
  const sees =
    chosen === 'other'
      ? text.trim()
      : chosen
        ? `We couldn't cancel: ${CANT_CANCEL_LABELS[chosen].charAt(0).toLowerCase()}${CANT_CANCEL_LABELS[chosen].slice(1)}`
        : '';
  return (
    <ActionDialog
      open
      title={`Tell ${shortPerson(view.customer.name)} you can't cancel`}
      pending={pending}
      safeLabel="Cancel"
      actionLabel="Send and close"
      pendingLabel="Sending…"
      closeOnly={failure.alert?.closeOnly}
      formRef={formRef}
      onClose={onClose}
      onSubmit={() => {
        const found: Record<string, string> = {};
        if (!chosen) found.reason = 'Choose a reason.';
        const problem = textProblem(
          text,
          { required: chosen === 'other', max: 300 },
          { empty: `Write a message for ${first}.` },
        );
        if (problem) found.text = problem;
        setErrors(found);
        if (Object.keys(found).length > 0 || !chosen) {
          focusFirstProblem(formRef.current);
          return;
        }
        setPending(true);
        void callAction(() =>
          answerOrderHelpAction({
            caseId: view.caseId,
            caseVersion: view.version,
            takeOver: true,
            answer: 'cant-cancel',
            reason: chosen,
            ...(text.trim() ? { text } : {}),
          }),
        ).then((outcome) => {
          setPending(false);
          if (outcome.ok) onDone(outcome.data.boardNotice);
          else failure.show(outcome.error);
          return outcome.ok;
        });
      }}
    >
      {failure.node}
      <ReasonFieldset
        name="cant-cancel"
        legend={`Reason ${first} sees`}
        reasons={CANT_CANCEL_REASONS}
        labels={CANT_CANCEL_LABELS}
        value={reason}
        error={errors.reason ?? null}
        onChange={setReason}
      />
      <label className="mt-4 block text-body-4 font-medium text-neutral-1">
        Your words{chosen === 'other' ? '' : ' (optional)'}
        <textarea
          id="cant-text"
          value={text}
          rows={3}
          maxLength={300}
          aria-invalid={errors.text ? true : undefined}
          onChange={(event) => setText(event.target.value)}
          className="mt-1 block w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4 font-normal"
        />
      </label>
      {errors.text ? (
        <p className="mt-1 text-body-5 font-medium text-destructive">{errors.text}</p>
      ) : null}
      <div className="mt-4">
        <OutcomeBox
          lines={[...(sees ? [`${first} will see: ${sees}`] : []), 'The order goes on.']}
        />
      </div>
    </ActionDialog>
  );
}

export function ReplyAndCloseDialog({ view, onClose, onDone }: DialogBase) {
  const first = firstName(view.customer.name);
  const formRef = useRef<HTMLFormElement>(null);
  const presets = [
    'The kitchen is finishing your order now. Sorry for the wait.',
    'Your courier is on the way. Sorry for the wait.',
  ];
  const [preset, setPreset] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const failure = useFailure();
  const message = [preset, text.trim()].filter(Boolean).join(' ');
  return (
    <ActionDialog
      open
      title={`Reply to ${shortPerson(view.customer.name)} about order ${view.orderNumber}`}
      pending={pending}
      safeLabel="Cancel"
      actionLabel="Send and close"
      pendingLabel="Sending…"
      closeOnly={failure.alert?.closeOnly}
      formRef={formRef}
      onClose={onClose}
      onSubmit={() => {
        if (!message) {
          setError('Choose a message or write one.');
          focusFirstProblem(formRef.current);
          return;
        }
        setError(null);
        setPending(true);
        void callAction(() =>
          answerOrderHelpAction({
            caseId: view.caseId,
            caseVersion: view.version,
            takeOver: true,
            answer: 'reply-and-close',
            text: message,
          }),
        ).then((outcome) => {
          setPending(false);
          if (outcome.ok) onDone(outcome.data.boardNotice);
          else failure.show(outcome.error);
          return outcome.ok;
        });
      }}
    >
      {failure.node}
      <fieldset aria-invalid={error ? true : undefined}>
        <legend className="text-body-4 font-medium text-neutral-1">Message to {first}</legend>
        <div className="mt-2 space-y-1">
          {presets.map((words) => (
            <label
              key={words}
              className="flex min-h-11 items-center gap-3 text-body-4 text-neutral-1"
            >
              <input
                type="radio"
                name="reply-preset"
                checked={preset === words}
                onChange={() => setPreset(words)}
                className="size-5 accent-brand-strong"
              />
              {words}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-3 block text-body-4 font-medium text-neutral-1">
        Your words (optional)
        <textarea
          id="reply-text"
          value={text}
          rows={3}
          maxLength={300}
          onChange={(event) => setText(event.target.value)}
          className="mt-1 block w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4 font-normal"
        />
      </label>
      {error ? <p className="mt-1 text-body-5 font-medium text-destructive">{error}</p> : null}
      <div className="mt-4">
        <OutcomeBox
          lines={message ? [`${first} will see: ${message}`] : ['Choose a message or write one.']}
        />
      </div>
    </ActionDialog>
  );
}

/** "Cancel the order" (3.18): F5's own cancel dialog on the order, opened from the case. */
export function CancelOrderDialog({ view, onClose, onDone }: DialogBase) {
  const shell = useStaffShell();
  const online = useOnline();
  const detail = useStaffOrderDetail(view.orderId);
  const card = detail.data ? detailAsCard(detail.data) : null;
  if (!card) {
    return (
      <ActionDialog
        open
        title={`Cancel order ${view.orderNumber}`}
        pending={false}
        safeLabel="Close"
        actionLabel="Cancel order"
        pendingLabel="Checking for changes…"
        blocked
        blockedReason={
          detail.isError ? "This order can't be cancelled here any more." : 'Checking for changes…'
        }
        onClose={onClose}
        onSubmit={() => undefined}
      >
        <p className="text-body-5 text-neutral-3">
          {detail.isError
            ? "This order can't be cancelled here any more."
            : 'Checking for changes…'}
        </p>
      </ActionDialog>
    );
  }
  return (
    <CancelDialog
      mode="cancel"
      card={card}
      current={card}
      canMarkSoldOut={false}
      timeZone={shell.timeZone}
      offline={!online}
      onClose={onClose}
      onCloseFocus={() => false}
      onFinished={() => onDone(`Order ${view.orderNumber} cancelled. The case closes by itself.`)}
      onSignedOut={onClose}
    />
  );
}

// ------------------------------------------------------------------ remove credit (3.22)

export function RemoveCreditDialog({
  view,
  couponId,
  onClose,
  onDone,
}: DialogBase & { couponId: string }) {
  const credit = view.customer.credits.find((row) => row.couponId === couponId);
  const first = firstName(view.customer.name);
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
      title={`Remove ${shortPerson(view.customer.name)}'s ${formatPrice(credit.cents)} credit?`}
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
            couponId,
            reason: chosen,
            ...(message.trim() ? { message } : {}),
            ...stepUp.payload(),
          }),
        ).then((outcome) => {
          setPending(false);
          if (outcome.ok)
            onDone(
              `Removed ${shortPerson(view.customer.name)}'s ${formatPrice(credit.cents)} credit.`,
            );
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
