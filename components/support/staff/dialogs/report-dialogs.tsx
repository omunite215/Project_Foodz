'use client';

import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useRef, useState } from 'react';
import { openMoneyDialogAction } from '@/server/modules/earnings/actions';
import { partnerVersionAction } from '@/server/modules/partners/review-actions';
import {
  askAdminAction,
  closeIncidentAction,
  decideCourierReportAction,
} from '@/server/modules/support/staff-actions';
import {
  CLOSE_PRESETS,
  DISMISS_REASONS,
  type ReportCategory,
} from '@/server/modules/support/schema';
import { WARNING_PREFILL } from '@/server/modules/support/text';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import {
  focusFirstProblem,
  OutcomeBox,
  ReasonFieldset,
  StaffNoteField,
  TickRow,
} from '@/components/board/dialogs/dialog-fields';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { type ActionFailure, callAction } from '@/lib/action-result';
import {
  CLOSE_PRESET_LABELS,
  DISMISS_LABELS,
  limitWords,
  parseAmount,
} from '@/lib/admin/dialog-text';
import { firstName, shortPerson } from '@/lib/admin/support-text';
import { formatPrice } from '@/lib/format';
import type { FullCaseView } from '../case-types';
import { PAY_HINT, SUSPEND_HINT, useStepUp } from './use-step-up';

/*
 * Reports about and from couriers (F10 design 3.19, 3.20). Upholding with a suspension and
 * closing with pay are one press each: F6's suspend fields and F9's add-pay fields sit inside
 * these dialogs and go in the same request (D22). The customer reads "Reviewed" whatever is
 * decided; the courier never learns who reported him.
 */

interface DialogBase {
  view: FullCaseView;
  onClose: () => void;
  onDone: (boardNotice: string | null, askedAdmin?: boolean) => void;
}

const CHOICE =
  'inline-flex h-11 cursor-pointer items-center rounded-lg border border-neutral-4 bg-white px-4 text-body-4 text-neutral-2 has-[:checked]:border-2 has-[:checked]:border-brand-strong has-[:checked]:bg-brand-soft has-[:checked]:px-[15px] has-[:checked]:text-neutral-1 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring';

function useAlert() {
  const [alert, setAlert] = useState<{ text: string; closeOnly: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  return {
    alert,
    show(failure: ActionFailure) {
      const words =
        typeof failure.details?.words === 'string' ? failure.details.words : failure.message;
      setAlert({
        text: limitWords(failure.code, words),
        closeOnly: failure.code === 'CASE_CHANGED' && failure.details?.closeOnly !== false,
      });
      requestAnimationFrame(() => ref.current?.focus());
    },
    node: (
      <div ref={ref} tabIndex={-1} className="focus:outline-none">
        {alert ? (
          <FormAlert variant="error" className="mb-4">
            {alert.text}
          </FormAlert>
        ) : null}
      </div>
    ),
  };
}

const categoryOf = (value: string | undefined): ReportCategory =>
  (['LATE', 'RUDE', 'UNSAFE_DRIVING', 'FOOD_TAMPERED', 'EXTRA_MONEY', 'OTHER'] as const).find(
    (key) => key === value,
  ) ?? 'OTHER';

// ------------------------------------------------------------------ decide a report (3.19)

export function DecideReportDialog({ view, onClose, onDone }: DialogBase) {
  const courier = view.courier;
  const courierFirst = firstName(courier?.name);
  const formRef = useRef<HTMLFormElement>(null);
  const category = categoryOf(view.report?.category);
  const [decision, setDecision] = useState<'dismiss' | 'uphold' | ''>('');
  const [dismissReason, setDismissReason] = useState('');
  const [action, setAction] = useState<'warn' | 'suspend' | 'none' | ''>(
    courier?.suspended ? 'none' : '',
  );
  const [warning, setWarning] = useState(WARNING_PREFILL[category]);
  const [suspendReason, setSuspendReason] = useState(
    category === 'EXTRA_MONEY' ? 'Asked customers for extra money' : '',
  );
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const stepUp = useStepUp(false);
  const alert = useAlert();
  const version = useQuery({
    queryKey: ['partner-version', courier?.partnerId],
    enabled: action === 'suspend' && Boolean(courier),
    queryFn: async () => {
      const outcome = await callAction(() =>
        partnerVersionAction({ partnerId: courier?.partnerId ?? '' }),
      );
      if (!outcome.ok) throw new Error(outcome.error.message);
      return outcome.data.version;
    },
  });
  const flags = (courier?.upheld30d.length ?? 0) + 1 >= 3 && decision === 'uphold';
  const outcome = [
    `${shortPerson(view.customer.name)} will see: Reviewed · We've looked into your report and taken it into account.`,
    ...(decision === 'dismiss' ? [`Nothing changes for ${courierFirst}.`] : []),
    ...(decision === 'uphold' && action === 'warn'
      ? [
          `${courierFirst} will see a warning for the week of the delivery, no sooner than 24 hours after it.`,
        ]
      : []),
    ...(decision === 'uphold' && action === 'suspend'
      ? [`${courierFirst} is taken offline at once and can't go online until reinstated.`]
      : []),
    ...(flags
      ? [
          `This makes 3 upheld reports for ${courierFirst} in 30 days. ${courierFirst} will be flagged on the partners list.`,
        ]
      : []),
  ];
  const label =
    decision === 'dismiss'
      ? 'Dismiss report'
      : action === 'warn'
        ? `Uphold and warn ${courierFirst}`
        : action === 'suspend'
          ? `Uphold and suspend ${courierFirst}`
          : 'Uphold report';
  return (
    <ActionDialog
      open
      title={`Decide ${shortPerson(view.customer.name)}'s report about ${courier?.name ?? 'the courier'}`}
      pending={pending}
      irreversible={action === 'suspend'}
      danger={action === 'suspend'}
      safeLabel="Cancel"
      actionLabel={label}
      pendingLabel="Saving…"
      closeOnly={alert.alert?.closeOnly}
      footerNote={action === 'suspend' ? 'This takes effect at once.' : undefined}
      formRef={formRef}
      onClose={onClose}
      onSubmit={() => {
        const found: Record<string, string> = {};
        if (!decision) found.decision = 'Choose dismiss or uphold.';
        if (decision === 'dismiss' && !dismissReason) found.dismiss = 'Choose a reason.';
        if (decision === 'dismiss' && dismissReason === 'other' && note.trim() === '')
          found.note = 'Add a note about why.';
        if (decision === 'uphold' && !action) found.action = 'Choose what happens next.';
        if (decision === 'uphold' && action === 'warn' && warning.trim() === '')
          found.warning = `Write a message for ${courierFirst}.`;
        setErrors(found);
        if (Object.keys(found).length > 0 || !decision) {
          focusFirstProblem(formRef.current);
          return;
        }
        if (action === 'suspend' && version.data === undefined) return;
        setPending(true);
        void callAction(() =>
          decideCourierReportAction({
            caseId: view.caseId,
            caseVersion: view.version,
            takeOver: true,
            idempotencyKey: key,
            decision,
            ...(decision === 'dismiss'
              ? { dismissReason: DISMISS_REASONS.find((value) => value === dismissReason) }
              : {}),
            ...(decision === 'uphold' && action ? { action } : {}),
            ...(decision === 'uphold' && action === 'warn' ? { warning } : {}),
            ...(decision === 'uphold' && action === 'suspend' && version.data !== undefined
              ? {
                  suspend: {
                    partnerVersion: version.data,
                    reason: suspendReason.trim() || 'Reports from customers',
                  },
                }
              : {}),
            ...(note.trim() ? { staffNote: note } : {}),
            ...(action === 'suspend' ? stepUp.payload() : {}),
          }),
        ).then((result) => {
          setPending(false);
          if (result.ok) onDone(result.data.boardNotice);
          else if (!stepUp.handle(result.error)) alert.show(result.error);
          return result.ok;
        });
      }}
    >
      {alert.node}
      <div className="rounded-xl bg-neutral-7 p-4 text-body-5 text-neutral-1">
        <p className="font-medium">{view.report?.categoryWords}</p>
        {view.report?.description ? (
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {view.report.description}
          </p>
        ) : null}
        {view.photos.length === 0 ? <p className="mt-1 text-neutral-3">No photos</p> : null}
      </div>
      <fieldset className="mt-4" aria-invalid={errors.decision ? true : undefined}>
        <legend className="text-body-4 font-medium text-neutral-1">Decision</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {(['dismiss', 'uphold'] as const).map((value) => (
            <label key={value} className={CHOICE}>
              <input
                type="radio"
                name="decision"
                className="sr-only"
                checked={decision === value}
                onChange={() => setDecision(value)}
              />
              {value === 'dismiss' ? 'Dismiss' : 'Uphold'}
            </label>
          ))}
        </div>
        {errors.decision ? (
          <p className="mt-1 text-body-5 font-medium text-destructive">{errors.decision}</p>
        ) : null}
      </fieldset>
      {decision === 'dismiss' ? (
        <div className="mt-4">
          <ReasonFieldset
            name="dismiss"
            legend="Reason (only staff see this)"
            reasons={DISMISS_REASONS}
            labels={DISMISS_LABELS}
            value={dismissReason}
            error={errors.dismiss ?? null}
            onChange={setDismissReason}
          />
        </div>
      ) : null}
      {decision === 'uphold' ? (
        <fieldset className="mt-4" aria-invalid={errors.action ? true : undefined}>
          <legend className="text-body-4 font-medium text-neutral-1">Action</legend>
          {courier?.suspended ? (
            <p className="mt-1 text-body-5 text-neutral-3">{courierFirst} is already suspended.</p>
          ) : null}
          <div className="mt-2 space-y-1">
            {(courier?.suspended
              ? (['none'] as const)
              : (['warn', 'suspend', 'none'] as const)
            ).map((value) => (
              <label
                key={value}
                className="flex min-h-12 items-center gap-3 text-body-4 text-neutral-1"
              >
                <input
                  type="radio"
                  name="action"
                  checked={action === value}
                  onChange={() => setAction(value)}
                  className="size-5 accent-brand-strong"
                />
                {value === 'warn'
                  ? `Warn ${courierFirst}`
                  : value === 'suspend'
                    ? `Suspend ${courierFirst}`
                    : 'No further action'}
              </label>
            ))}
          </div>
          {errors.action ? (
            <p className="mt-1 text-body-5 font-medium text-destructive">{errors.action}</p>
          ) : null}
        </fieldset>
      ) : null}
      {decision === 'uphold' && action === 'warn' ? (
        <div className="mt-4">
          <label className="block text-body-4 font-medium text-neutral-1">
            Message for {courierFirst}
            <textarea
              id="warning"
              value={warning}
              rows={3}
              maxLength={300}
              aria-invalid={errors.warning ? true : undefined}
              aria-describedby="warning-hint"
              onChange={(event) => setWarning(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4 font-normal"
            />
          </label>
          <p id="warning-hint" className="mt-1 text-body-5 text-neutral-3">
            {courierFirst} reads this in the app and by email, no sooner than 24 hours after the
            delivery. Leave out the customer&apos;s name, the address and the order number.
          </p>
          {errors.warning ? (
            <p className="mt-1 text-body-5 font-medium text-destructive">{errors.warning}</p>
          ) : null}
        </div>
      ) : null}
      {decision === 'uphold' && action === 'suspend' ? (
        <div className="mt-4 space-y-3">
          <label className="block text-body-4 font-medium text-neutral-1">
            Reason for {courierFirst} (optional)
            <input
              value={suspendReason}
              maxLength={300}
              onChange={(event) => setSuspendReason(event.target.value)}
              className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4 font-normal"
            />
          </label>
          <p className="text-body-5 text-neutral-3">
            {courierFirst} reads this on the suspension screen and in the email.
          </p>
          {stepUp.shown ? null : (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={stepUp.show}
            >
              Enter a code now
            </Button>
          )}
          {stepUp.field(SUSPEND_HINT)}
        </div>
      ) : null}
      <div className="mt-4">
        <StaffNoteField
          required={decision === 'dismiss' && dismissReason === 'other'}
          value={note}
          error={errors.note ?? null}
          onChange={setNote}
          onBlur={() => undefined}
        />
      </div>
      <div className="mt-4">
        <OutcomeBox lines={outcome} />
      </div>
    </ActionDialog>
  );
}

// ------------------------------------------------------------------ close a courier's report (3.20)

export function CloseReportDialog({ view, onClose, onDone }: DialogBase) {
  const courier = view.courier;
  const courierFirst = firstName(courier?.name);
  const formRef = useRef<HTMLFormElement>(null);
  const addPay = view.actions.addPay;
  const unpaidCash = view.incident?.kind === 'cash-not-paid';
  const [preset, setPreset] = useState('');
  const [text, setText] = useState('');
  const [pay, setPay] = useState(false);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const stepUp = useStepUp(false);
  const alert = useAlert();
  const ledger = useQuery({
    queryKey: ['money-dialog', courier?.partnerId, 'adjust'],
    enabled: pay && addPay === 'yes' && Boolean(courier),
    queryFn: async () => {
      const outcome = await callAction(() =>
        openMoneyDialogAction({ partnerId: courier?.partnerId ?? '', kind: 'adjust' }),
      );
      if (!outcome.ok) throw new Error(outcome.error.message);
      if (outcome.data.stepUpRequired) stepUp.show();
      return outcome.data;
    },
  });
  const cents = parseAmount(amount);
  const chosen = CLOSE_PRESETS.find((value) => value === preset);
  const presetWords =
    chosen === 'pay-added' && pay && cents
      ? `Thanks, ${courierFirst}. We've added ${formatPrice(cents)} for the wait.`
      : chosen
        ? CLOSE_PRESET_LABELS[chosen]
        : '';
  const message = [presetWords, text.trim()].filter(Boolean).join(' ');

  const askAdmin = () => {
    setPending(true);
    void callAction(() => askAdminAction({ caseId: view.caseId, caseVersion: view.version })).then(
      (outcome) => {
        setPending(false);
        if (outcome.ok) onDone(outcome.data.boardNotice, true);
        else alert.show(outcome.error);
        return outcome.ok;
      },
    );
  };

  return (
    <ActionDialog
      open
      title={`Close ${courier?.name ?? 'the courier'}'s report`}
      pending={pending}
      safeLabel="Cancel"
      actionLabel={pay && cents ? `Add ${formatPrice(cents)} and close` : 'Close report'}
      pendingLabel="Saving…"
      closeOnly={alert.alert?.closeOnly}
      formRef={formRef}
      onClose={onClose}
      onSubmit={() => {
        const found: Record<string, string> = {};
        if (!message) found.message = 'Choose a message or write one.';
        if (pay && (cents === null || cents < 1 || cents > 50_000))
          found.amount = 'Enter an amount from $0.01 to $500.00.';
        setErrors(found);
        if (Object.keys(found).length > 0) {
          focusFirstProblem(formRef.current);
          return;
        }
        if (pay && !ledger.data) return;
        setPending(true);
        void callAction(() =>
          closeIncidentAction({
            caseId: view.caseId,
            caseVersion: view.version,
            takeOver: true,
            idempotencyKey: key,
            ...(chosen ? { preset: chosen } : {}),
            ...(text.trim() ? { text } : {}),
            ...(pay && ledger.data && cents
              ? {
                  pay: {
                    amount: cents,
                    reason: unpaidCash ? ('correction' as const) : ('other' as const),
                    expectedLedgerVersion: ledger.data.version,
                    idempotencyKey: ledger.data.idempotencyKey,
                  },
                }
              : {}),
            ...(note.trim() ? { staffNote: note } : {}),
            ...(pay ? stepUp.payload() : {}),
          }),
        ).then((result) => {
          setPending(false);
          if (result.ok) onDone(result.data.boardNotice);
          else if (!stepUp.handle(result.error)) alert.show(result.error);
          return result.ok;
        });
      }}
    >
      {alert.node}
      <div className="rounded-xl bg-neutral-7 p-4 text-body-5 text-neutral-1">
        <p className="font-medium">
          {view.incident?.kindWords} · order {view.orderNumber}
        </p>
        {view.incident?.note ? (
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{view.incident.note}</p>
        ) : null}
      </div>
      <fieldset className="mt-4" aria-invalid={errors.message ? true : undefined}>
        <legend className="text-body-4 font-medium text-neutral-1">
          Message to {courierFirst}
        </legend>
        <div className="mt-2 space-y-1">
          {CLOSE_PRESETS.map((value) => (
            <label
              key={value}
              className="flex min-h-11 items-center gap-3 text-body-4 text-neutral-1"
            >
              <input
                type="radio"
                name="close-preset"
                checked={preset === value}
                onChange={() => setPreset(value)}
                className="size-5 accent-brand-strong"
              />
              {CLOSE_PRESET_LABELS[value]}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-3 block text-body-4 font-medium text-neutral-1">
        Your words (optional)
        <textarea
          id="close-text"
          value={text}
          rows={3}
          maxLength={300}
          onChange={(event) => setText(event.target.value)}
          className="mt-1 block w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4 font-normal"
        />
      </label>
      {errors.message ? (
        <p className="mt-1 text-body-5 font-medium text-destructive">{errors.message}</p>
      ) : null}
      {view.kind === 'FROM_COURIER' && view.incident?.kind === 'customer-rude' ? (
        <p className="mt-3 text-body-5 text-neutral-2">
          {firstName(view.customer.name)} is never told that a courier reported them.
        </p>
      ) : null}
      {addPay === 'yes' ? (
        <div className="mt-4 space-y-3">
          <TickRow id="add-pay" checked={pay} onChange={setPay}>
            Add pay for {courierFirst}
          </TickRow>
          {pay ? (
            <>
              <label className="block text-body-4 font-medium text-neutral-1 md:w-48">
                Amount
                <input
                  id="pay-amount"
                  inputMode="decimal"
                  value={amount}
                  aria-invalid={errors.amount ? true : undefined}
                  onChange={(event) => setAmount(event.target.value)}
                  className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4 font-normal tabular-nums"
                />
              </label>
              {errors.amount ? (
                <p className="text-body-5 font-medium text-destructive">{errors.amount}</p>
              ) : null}
              {stepUp.field(PAY_HINT)}
            </>
          ) : null}
        </div>
      ) : addPay === 'needs-admin' ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-body-5 text-neutral-1">
          <Info className="size-4" aria-hidden />
          Adding pay needs an admin.
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            onClick={askAdmin}
          >
            Ask an admin
          </Button>
        </div>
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
            ...(message ? [`${courierFirst} will see: ${message}`] : []),
            ...(pay && ledger.data && cents
              ? [
                  `After this, Foodz will owe ${courierFirst} ${formatPrice(ledger.data.owedCents + cents)}.`,
                ]
              : []),
            "It can't be edited or deleted.",
          ]}
        />
      </div>
    </ActionDialog>
  );
}
