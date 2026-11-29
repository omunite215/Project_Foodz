'use client';

import { useQuery } from '@tanstack/react-query';
import { CirclePlus, CreditCard, Info, Ticket } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  askAdminAction,
  decideRefundAction,
  openRefundDialogAction,
  refundFromOrderAction,
} from '@/server/modules/support/staff-actions';
import {
  ADDED_REASONS,
  APPROVE_PRESETS,
  DISH_PROBLEMS,
  type DishProblem,
  type RefundDialogOpening,
  REJECT_REASONS,
} from '@/server/modules/support/schema';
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
import { callAction } from '@/lib/action-result';
import {
  ADDED_REASON_LABELS,
  choiceCents,
  customerSeesWords,
  decideActionLabel,
  halfCentsOf,
  type LineChoice,
  limitWords,
  overCapWords,
  parseAmount,
  previewTotal,
  textProblem,
  withCapLine,
} from '@/lib/admin/dialog-text';
import { firstName, shortPerson } from '@/lib/admin/support-text';
import { formatPrice } from '@/lib/format';
import { PROBLEM_CHOICES } from '@/lib/help-text';
import { cn } from '@/lib/utils';
import { MONEY_HINT, useStepUp } from './use-step-up';

/*
 * Decide a refund (F10 design 3.15): per dish All, Half, None or Other with the server's figures,
 * "Add more" lines, the total in integer cents, where the money goes, and a required reason when
 * every dish is None. The same dialog closes a "didn't pay" request with a message, and, from
 * the order detail, refunds part of an order with every dish listed.
 */

export type RefundTarget =
  | {
      mode: 'case';
      caseId: string;
      caseVersion: number;
      customer: string | null;
      orderNumber: string;
      nothingOwed: boolean;
    }
  | { mode: 'order'; orderId: string; orderNumber: string; customer: string | null };

interface LineDraft {
  choice: LineChoice | null;
  other: string;
  count: number;
  problem: DishProblem | '';
}

interface AddedDraft {
  key: number;
  what: string;
  amount: string;
  why: (typeof ADDED_REASONS)[number] | '';
}

const REJECT_LABELS: Record<(typeof REJECT_REASONS)[number], string> = {
  'photos-show-as-ordered': 'The photos show the dish as ordered.',
  'order-was-complete': 'Our records show the order was complete.',
  'already-refunded': 'This was already refunded.',
  'not-refundable': "This isn't something we can refund.",
  other: 'Other',
};

const presetOf = (key: string) => APPROVE_PRESETS.find((preset) => preset === key);
const rejectOf = (key: string) => REJECT_REASONS.find((reason) => reason === key) ?? 'other';

const CHOICES: readonly {
  value: LineChoice;
  label: (line: { figureCents: number; halfCents: number }) => string;
}[] = [
  { value: 'all', label: (line) => `All · ${formatPrice(line.figureCents)}` },
  { value: 'half', label: (line) => `Half · ${formatPrice(line.halfCents)}` },
  { value: 'none', label: () => 'None' },
  { value: 'other', label: () => 'Other' },
];

export function DecideRefundDialog({
  target,
  onClose,
  onDone,
}: {
  target: RefundTarget;
  onClose: () => void;
  onDone: (boardNotice: string | null, askedAdmin?: boolean) => void;
}) {
  const opening = useQuery({
    queryKey: ['refund-dialog', target.mode === 'case' ? target.caseId : target.orderId],
    staleTime: 0,
    gcTime: 0,
    queryFn: async () => {
      const outcome = await callAction(() =>
        openRefundDialogAction(
          target.mode === 'case' ? { caseId: target.caseId } : { orderId: target.orderId },
        ),
      );
      if (!outcome.ok) throw new Error(outcome.error.message);
      return outcome.data;
    },
  });
  if (!opening.data) {
    return (
      <ActionDialog
        open
        title={titleOf(target)}
        pending={false}
        safeLabel="Cancel"
        actionLabel="Decide"
        pendingLabel="Checking for changes…"
        blocked
        blockedReason={opening.isError ? opening.error.message : 'Checking for changes…'}
        onClose={onClose}
        onSubmit={() => undefined}
      >
        <p className="text-body-5 text-neutral-3">
          {opening.isError ? opening.error.message : 'Checking for changes…'}
        </p>
      </ActionDialog>
    );
  }
  return (
    <DecideForm
      target={target}
      opening={opening.data}
      onClose={onClose}
      onDone={onDone}
      reopen={() => void opening.refetch()}
    />
  );
}

function titleOf(target: RefundTarget): string {
  if (target.mode === 'order') return `Refund part of order ${target.orderNumber}`;
  if (target.nothingOwed) return `Close ${shortPerson(target.customer)}'s request`;
  return `Decide ${shortPerson(target.customer)}'s request about order ${target.orderNumber}`;
}

function DecideForm({
  target,
  opening,
  onClose,
  onDone,
  reopen,
}: {
  target: RefundTarget;
  opening: RefundDialogOpening;
  onClose: () => void;
  onDone: (boardNotice: string | null, askedAdmin?: boolean) => void;
  reopen: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const first = firstName(target.customer);
  const orderMode = target.mode === 'order';
  const nothingOwed = target.mode === 'case' && target.nothingOwed;
  const [lines, setLines] = useState<LineDraft[]>(() =>
    opening.lines.map((line) => ({
      choice: null,
      other: '',
      count: Math.max(1, line.perCountCents.length),
      problem: '',
    })),
  );
  const [added, setAdded] = useState<AddedDraft[]>([]);
  const [creditInstead, setCreditInstead] = useState(false);
  const [reject, setReject] = useState('');
  const [presetKey, setPresetKey] = useState('');
  const [message, setMessage] = useState(
    nothingOwed ? "We've checked with the courier. You don't owe anything for this order." : '',
  );
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [alert, setAlert] = useState<{
    variant: 'warning' | 'info' | 'error';
    text: string;
    closeOnly: boolean;
  } | null>(null);
  const [key] = useState(opening.idempotencyKey);
  const stepUp = useStepUp(opening.stepUpRequired);

  /** A line's figures for its chosen count (order mode refreshes them per count). */
  const figuresOf = (index: number) => {
    const line = opening.lines[index];
    const draft = lines[index];
    if (!line || !draft) return { figureCents: 0, halfCents: 0 };
    if (!orderMode || line.perCountCents.length === 0)
      return { figureCents: line.figureCents, halfCents: line.halfCents };
    const figure = line.perCountCents[draft.count - 1] ?? line.figureCents;
    return { figureCents: figure, halfCents: halfCentsOf(figure) };
  };
  const lineCents = lines.map((draft, index) =>
    orderMode && draft.choice === null
      ? 0
      : choiceCents(figuresOf(index), draft.choice, draft.other),
  );
  const addedCap = (what: string) => {
    if (what === 'delivery-fee') return opening.addable.deliveryFeeCents;
    if (what === 'tip') return opening.addable.tipCents;
    return opening.addable.dishes.find((dish) => dish.orderItemId === what)?.figureCents ?? 0;
  };
  const addedCents = added.map((line) => {
    const cents = parseAmount(line.amount);
    return cents !== null && cents > 0 && cents <= addedCap(line.what) ? cents : null;
  });
  const total = nothingOwed ? 0 : previewTotal([...lineCents, ...addedCents]);
  const asked = opening.lines.reduce((sum, line) => sum + line.figureCents, 0);
  const rejecting =
    !orderMode &&
    !nothingOwed &&
    total === 0 &&
    lines.every((line) => line.choice === 'none') &&
    added.length === 0;
  const overCap = opening.capCents !== null && total !== null && total > opening.capCents;
  const overRefundable = total !== null && total > opening.refundableNowCents;
  const incomplete = !nothingOwed && !orderMode && lines.some((line) => line.choice === null);
  const presetWords = opening.presets.find((preset) => preset.key === presetKey)?.words ?? '';
  const customerMessage = [presetWords, message.trim()].filter(Boolean).join(' ');

  const blockedReason = incomplete
    ? 'Choose All, Half, None or Other for each dish.'
    : overRefundable
      ? `That's more than the ${formatPrice(opening.refundableNowCents)} left to refund on this order.`
      : opening.whyNot;

  const validate = (): Record<string, string> => {
    const found: Record<string, string> = {};
    lines.forEach((draft, index) => {
      const line = opening.lines[index];
      if (!line) return;
      if (draft.choice === 'other' && lineCents[index] === null) {
        found[`line-${index}`] =
          parseAmount(draft.other) === null
            ? 'Enter an amount like 6.50.'
            : `${line.title}'s figure is ${formatPrice(figuresOf(index).figureCents)}, so enter ${formatPrice(figuresOf(index).figureCents)} or less.`;
      }
      if (orderMode && draft.choice && draft.choice !== 'none' && !draft.problem) {
        found[`problem-${index}`] = `Choose the problem for ${line.title}.`;
      }
    });
    added.forEach((line, index) => {
      if (!line.what) found[`added-what-${index}`] = 'Choose what to add.';
      else if (addedCents[index] === null) {
        found[`added-amount-${index}`] =
          parseAmount(line.amount) === null
            ? 'Enter an amount like 2.64.'
            : `That's more than ${formatPrice(addedCap(line.what))}, so enter less.`;
      }
      if (!line.why) found[`added-why-${index}`] = 'Choose why.';
    });
    if (rejecting && !reject) found.reject = 'Choose a reason.';
    const messageRequired = nothingOwed || (rejecting && reject === 'other');
    const messageProblem = textProblem(
      message,
      { required: messageRequired, max: 500 },
      { empty: `Write a message for ${first}.` },
    );
    if (messageProblem) found.message = messageProblem;
    if (creditInstead && note.trim() === '')
      found.note = 'Add a note about why the customer wants credit.';
    if (orderMode && note.trim() === '') found.note = 'Add a staff note.';
    return found;
  };

  async function submit() {
    if (pending) return;
    if (overCap) {
      await askAdmin();
      return;
    }
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) {
      focusFirstProblem(formRef.current);
      return;
    }
    setPending(true);
    setAlert(null);
    const messageInput = customerMessage
      ? {
          message: {
            ...(presetOf(presetKey) ? { preset: presetOf(presetKey) } : {}),
            ...(message.trim() ? { text: message } : {}),
          },
        }
      : {};
    const addedInput = added.map((line, index) => ({
      kind: line.what === 'delivery-fee' || line.what === 'tip' ? line.what : ('dish' as const),
      ...(line.what !== 'delivery-fee' && line.what !== 'tip' ? { orderItemId: line.what } : {}),
      cents: addedCents[index] ?? 0,
      reason: line.why || 'goodwill',
    })) as {
      kind: 'delivery-fee' | 'tip' | 'dish';
      orderItemId?: string;
      cents: number;
      reason: (typeof ADDED_REASONS)[number];
    }[];
    const outcome =
      target.mode === 'case'
        ? await callAction(() =>
            decideRefundAction({
              caseId: target.caseId,
              caseVersion: target.caseVersion,
              takeOver: true,
              idempotencyKey: key,
              expectedRefundableCents: opening.refundableNowCents,
              mode: nothingOwed ? 'nothing-owed' : 'decide',
              lines: nothingOwed
                ? []
                : opening.lines.flatMap((line, index) => {
                    const draft = lines[index];
                    if (!line.lineId || !draft?.choice) return [];
                    return [
                      {
                        lineId: line.lineId,
                        choice: draft.choice,
                        ...(draft.choice === 'other' ? { otherCents: lineCents[index] ?? 0 } : {}),
                      },
                    ];
                  }),
              added: rejecting || nothingOwed ? [] : addedInput,
              ...(creditInstead ? { creditInstead: { note } } : {}),
              ...(rejecting ? {} : messageInput),
              ...(rejecting
                ? {
                    rejectReason: rejectOf(reject),
                    ...(message.trim() ? { rejectMessage: message } : {}),
                  }
                : {}),
              ...(note.trim() && !creditInstead ? { staffNote: note } : {}),
              ...(rejecting || nothingOwed ? {} : stepUp.payload()),
            }),
          )
        : await callAction(() =>
            refundFromOrderAction({
              orderId: target.orderId,
              idempotencyKey: key,
              expectedRefundableCents: opening.refundableNowCents,
              lines: opening.lines.flatMap((line, index) => {
                const draft = lines[index];
                if (
                  !line.orderItemId ||
                  !draft?.choice ||
                  draft.choice === 'none' ||
                  !draft.problem
                )
                  return [];
                return [
                  {
                    orderItemId: line.orderItemId,
                    count: draft.count,
                    problem: draft.problem,
                    choice: draft.choice,
                    ...(draft.choice === 'other' ? { otherCents: lineCents[index] ?? 0 } : {}),
                  },
                ];
              }),
              added: addedInput,
              ...messageInput,
              staffNote: note,
              ...(creditInstead ? { creditInstead: { note } } : {}),
              ...stepUp.payload(),
            }),
          );
    setPending(false);
    if (outcome.ok) {
      onDone(outcome.data.boardNotice);
      return;
    }
    const failure = outcome.error;
    if (stepUp.handle(failure)) return;
    const words =
      typeof failure.details?.words === 'string' ? failure.details.words : failure.message;
    if (failure.code === 'MONEY_CHANGED') {
      setAlert({ variant: 'warning', text: words, closeOnly: false });
      reopen();
    } else if (failure.code === 'CASE_CHANGED') {
      setAlert({ variant: 'info', text: words, closeOnly: failure.details?.closeOnly === true });
    } else if (failure.code === 'LIMIT_SUPPORT_REFUND') {
      setAlert({
        variant: 'info',
        text: overCapWords(opening.capCents ?? 10_000),
        closeOnly: false,
      });
    } else if (failure.code === 'INVALID_INPUT') {
      setAlert({
        variant: 'error',
        text: Object.values(failure.fieldErrors ?? {})[0]?.[0] ?? failure.message,
        closeOnly: false,
      });
    } else {
      setAlert({
        variant: 'error',
        text: limitWords(failure.code, failure.message),
        closeOnly: false,
      });
    }
    requestAnimationFrame(() => alertRef.current?.focus());
  }

  async function askAdmin() {
    if (target.mode !== 'case') return;
    setPending(true);
    const outcome = await callAction(() =>
      askAdminAction({ caseId: target.caseId, caseVersion: target.caseVersion }),
    );
    setPending(false);
    if (outcome.ok) onDone(outcome.data.boardNotice, true);
    else setAlert({ variant: 'error', text: outcome.error.message, closeOnly: false });
  }

  const where =
    opening.route === 'card' && !creditInstead ? (
      <p className="flex items-center gap-2 text-body-4 text-neutral-1">
        <CreditCard className="size-4" aria-hidden />
        {opening.whereWords}
      </p>
    ) : opening.route === 'sample' ? (
      <p className="flex items-center gap-2 text-body-4 text-neutral-1">
        <Info className="size-4" aria-hidden />
        Sample order: there&apos;s no card payment to refund.
      </p>
    ) : (
      <p className="flex items-center gap-2 text-body-4 text-neutral-1">
        <Ticket className="size-4" aria-hidden />
        {opening.creditExpiresOnWords
          ? `As Foodz credit, expires ${opening.creditExpiresOnWords}`
          : opening.whereWords}
      </p>
    );

  const actionLabel = nothingOwed
    ? 'Close with a message'
    : overCap
      ? 'Ask an admin'
      : orderMode && total !== null
        ? decideActionLabel(
            total,
            opening.route === 'demo' ? 'credit' : opening.route,
            creditInstead,
          ).replace('Reject request', 'Refund')
        : decideActionLabel(
            total,
            opening.route === 'demo' ? 'credit' : opening.route,
            creditInstead,
          );
  const baseLines = nothingOwed
    ? [`${first} will see: We looked into it · You don't owe anything for this order.`]
    : rejecting
      ? [
          `${first} will see: Not approved${reject && reject !== 'other' ? ` · ${REJECT_LABELS[rejectOf(reject)]}` : ''}`,
          'A decision can’t be changed. A further refund is a new refund from the order.',
        ]
      : total !== null
        ? [
            ...(orderMode
              ? []
              : [`${first} will see: ${customerSeesWords(total, asked, customerMessage)}`]),
            opening.route === 'card' && !creditInstead
              ? `We'll refund ${formatPrice(total)} to ${opening.whereWords.replace(/^Back to /, '')} once. The bank takes 5 to 10 business days to show it.`
              : opening.route === 'sample'
                ? "Sample order: there's no card payment to refund."
                : `${first} gets ${formatPrice(total)} Foodz credit${opening.creditExpiresOnWords ? `, expiring ${opening.creditExpiresOnWords}` : ''}, with one email and a notice.`,
            'A decision can’t be changed. A further refund is a new refund from the order.',
          ]
        : ['Choose an amount for each dish to see the outcome.'];
  // A73.6: over SUPPORT's cap the dialog says so first; the button asks an admin.
  const outcomeLines = withCapLine(baseLines, opening.capCents, overCap);

  return (
    <ActionDialog
      open
      title={titleOf(target)}
      pending={pending}
      irreversible={!overCap}
      safeLabel="Cancel"
      actionLabel={actionLabel}
      pendingLabel={rejecting ? 'Rejecting…' : nothingOwed ? 'Closing…' : 'Approving…'}
      danger={rejecting}
      blocked={Boolean(blockedReason) && !overCap}
      blockedReason={overCap ? null : blockedReason}
      closeOnly={alert?.closeOnly}
      formRef={formRef}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div ref={alertRef} tabIndex={-1} className="focus:outline-none">
        {alert ? (
          <FormAlert variant={alert.variant} className="mb-4">
            {alert.text}
          </FormAlert>
        ) : null}
      </div>
      {nothingOwed ? (
        <p className="rounded-lg border-l-4 border-l-warning-strong bg-tag-6-bg px-3 py-2 text-body-5 text-neutral-1">
          {first} says they didn&apos;t pay the courier.
        </p>
      ) : (
        <>
          {!orderMode ? (
            <div className="flex flex-wrap gap-4">
              {(['all', 'none'] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="h-11 text-button-2 font-medium text-neutral-1 underline underline-offset-4"
                  onClick={() =>
                    setLines((current) => current.map((line) => ({ ...line, choice })))
                  }
                >
                  All dishes: {choice === 'all' ? 'All' : 'None'}
                </button>
              ))}
            </div>
          ) : null}
          {opening.lines.map((line, index) => {
            const draft = lines[index];
            if (!draft) return null;
            const figures = figuresOf(index);
            const update = (change: Partial<LineDraft>) =>
              setLines((current) =>
                current.map((item, at) => (at === index ? { ...item, ...change } : item)),
              );
            return (
              <fieldset
                key={line.lineId ?? line.orderItemId ?? index}
                className="mt-4 space-y-3 rounded-xl border border-neutral-6 p-4"
              >
                <legend className="px-1 text-body-4 font-semibold text-neutral-1">
                  {orderMode ? line.title : `${line.title} · ${line.problemWords}`}
                </legend>
                {orderMode && line.perCountCents.length > 1 ? (
                  <label className="block text-body-5 text-neutral-2">
                    Count
                    <select
                      value={draft.count}
                      onChange={(event) => update({ count: Number(event.target.value) })}
                      className="mt-1 h-11 rounded-lg border border-neutral-4 bg-white px-2 text-body-4"
                    >
                      {line.perCountCents.map((cents, count) => (
                        <option key={`${count + 1}-${cents}`} value={count + 1}>
                          {count + 1} of {line.perCountCents.length}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {orderMode ? (
                  <label className="block text-body-5 text-neutral-2">
                    Problem
                    <select
                      id={`problem-${index}`}
                      value={draft.problem}
                      aria-invalid={errors[`problem-${index}`] ? true : undefined}
                      onChange={(event) => {
                        const problem =
                          DISH_PROBLEMS.find((value) => value === event.target.value) ?? '';
                        update({ problem });
                      }}
                      className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-2 text-body-4"
                    >
                      <option value="">Choose</option>
                      {PROBLEM_CHOICES.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                    {errors[`problem-${index}`] ? (
                      <span className="mt-1 block font-medium text-destructive">
                        {errors[`problem-${index}`]}
                      </span>
                    ) : null}
                  </label>
                ) : (
                  <p className="text-body-5 text-neutral-3 tabular-nums">
                    Asked {formatPrice(line.figureCents)}
                  </p>
                )}
                <div
                  role="radiogroup"
                  aria-label={`Amount for ${line.title}`}
                  className="flex flex-wrap gap-2"
                >
                  {CHOICES.filter((choice) => !orderMode || choice.value !== 'none').map(
                    (choice) => (
                      <label
                        key={choice.value}
                        className="inline-flex h-11 cursor-pointer items-center rounded-lg border border-neutral-4 bg-white px-4 text-body-4 text-neutral-2 tabular-nums has-[:checked]:border-2 has-[:checked]:border-brand-strong has-[:checked]:bg-brand-soft has-[:checked]:px-[15px] has-[:checked]:text-neutral-1 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring"
                      >
                        <input
                          type="radio"
                          name={`choice-${index}`}
                          className="sr-only"
                          checked={draft.choice === choice.value}
                          onChange={() => update({ choice: choice.value })}
                        />
                        {choice.label(figures)}
                      </label>
                    ),
                  )}
                </div>
                {draft.choice === 'other' ? (
                  <label className="block text-body-5 text-neutral-2 md:w-40">
                    Amount for {line.title}
                    <input
                      id={`line-${index}`}
                      inputMode="decimal"
                      value={draft.other}
                      aria-invalid={errors[`line-${index}`] ? true : undefined}
                      onChange={(event) => update({ other: event.target.value })}
                      className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4 tabular-nums"
                    />
                    <span className="mt-1 block text-neutral-3">
                      Up to {formatPrice(figures.figureCents)}.
                    </span>
                    {errors[`line-${index}`] ? (
                      <span className="mt-1 block font-medium text-destructive">
                        {errors[`line-${index}`]}
                      </span>
                    ) : null}
                  </label>
                ) : null}
              </fieldset>
            );
          })}
          {added.map((line, index) => (
            <fieldset
              key={line.key}
              className="mt-4 space-y-3 rounded-xl border border-dashed border-neutral-4 p-4"
            >
              <legend className="px-1 text-body-4 font-semibold text-neutral-1">
                Added line {index + 1}
              </legend>
              <label className="block text-body-5 text-neutral-2">
                What
                <select
                  id={`added-what-${index}`}
                  value={line.what}
                  onChange={(event) =>
                    setAdded((current) =>
                      current.map((item) =>
                        item.key === line.key ? { ...item, what: event.target.value } : item,
                      ),
                    )
                  }
                  className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-2 text-body-4"
                >
                  <option value="">Choose</option>
                  {opening.addable.deliveryFeeCents > 0 ? (
                    <option value="delivery-fee">
                      Delivery fee (up to {formatPrice(opening.addable.deliveryFeeCents)})
                    </option>
                  ) : null}
                  {opening.addable.tipCents > 0 ? (
                    <option value="tip">Tip (up to {formatPrice(opening.addable.tipCents)})</option>
                  ) : null}
                  {opening.addable.dishes.map((dish) => (
                    <option key={dish.orderItemId} value={dish.orderItemId}>
                      {dish.title} (up to {formatPrice(dish.figureCents)})
                    </option>
                  ))}
                </select>
                {errors[`added-what-${index}`] ? (
                  <span className="mt-1 block font-medium text-destructive">
                    {errors[`added-what-${index}`]}
                  </span>
                ) : null}
              </label>
              <label className="block text-body-5 text-neutral-2 md:w-40">
                Amount
                <input
                  id={`added-amount-${index}`}
                  inputMode="decimal"
                  value={line.amount}
                  onChange={(event) =>
                    setAdded((current) =>
                      current.map((item) =>
                        item.key === line.key ? { ...item, amount: event.target.value } : item,
                      ),
                    )
                  }
                  className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4 tabular-nums"
                />
                {errors[`added-amount-${index}`] ? (
                  <span className="mt-1 block font-medium text-destructive">
                    {errors[`added-amount-${index}`]}
                  </span>
                ) : null}
              </label>
              <label className="block text-body-5 text-neutral-2">
                Why
                <select
                  id={`added-why-${index}`}
                  value={line.why}
                  onChange={(event) => {
                    const why = ADDED_REASONS.find((reason) => reason === event.target.value) ?? '';
                    setAdded((current) =>
                      current.map((item) => (item.key === line.key ? { ...item, why } : item)),
                    );
                  }}
                  className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-2 text-body-4"
                >
                  <option value="">Choose</option>
                  {ADDED_REASONS.map((reason) => (
                    <option key={reason} value={reason}>
                      {ADDED_REASON_LABELS[reason]}
                    </option>
                  ))}
                </select>
                {errors[`added-why-${index}`] ? (
                  <span className="mt-1 block font-medium text-destructive">
                    {errors[`added-why-${index}`]}
                  </span>
                ) : null}
              </label>
              <Button
                type="button"
                variant="ghost"
                size="touch"
                onClick={() =>
                  setAdded((current) => current.filter((item) => item.key !== line.key))
                }
              >
                Remove line
              </Button>
            </fieldset>
          ))}
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="mt-4 bg-white"
            onClick={() =>
              setAdded((current) => [
                ...current,
                { key: Date.now(), what: '', amount: '', why: '' },
              ])
            }
          >
            <CirclePlus className="size-4" aria-hidden />
            Add more
          </Button>
          <div
            className={cn(
              'mt-4 rounded-xl bg-neutral-7 p-4 text-body-5 text-neutral-1 tabular-nums',
            )}
          >
            <p className="text-body-4 font-semibold">
              Total {total === null ? '—' : formatPrice(total)}
            </p>
            <p>Refundable now {formatPrice(opening.refundableNowCents)}</p>
            {total !== null ? (
              <p>Left after this {formatPrice(Math.max(0, opening.refundableNowCents - total))}</p>
            ) : null}
          </div>
          {overRefundable ? (
            <p className="mt-2 text-body-5 font-medium text-destructive">
              That&apos;s more than the {formatPrice(opening.refundableNowCents)} left to refund on
              this order.
            </p>
          ) : null}
          <div className="mt-4 space-y-2">
            {where}
            {opening.creditInsteadOffered && opening.route === 'card' ? (
              <TickRow id="credit-instead" checked={creditInstead} onChange={setCreditInstead}>
                Give Foodz credit instead (the customer asked)
              </TickRow>
            ) : null}
          </div>
          {rejecting ? (
            <div className="mt-4">
              <ReasonFieldset
                name="reject"
                legend={`Reason ${first} sees`}
                reasons={REJECT_REASONS}
                labels={REJECT_LABELS}
                value={reject}
                error={errors.reject ?? null}
                onChange={setReject}
              />
            </div>
          ) : null}
        </>
      )}
      <div className="mt-4 space-y-2">
        {!nothingOwed && !rejecting && opening.presets.length > 0 ? (
          <label className="block text-body-5 text-neutral-2">
            Start with
            <select
              value={presetKey}
              onChange={(event) => setPresetKey(event.target.value)}
              className="mt-1 h-11 w-full rounded-lg border border-neutral-4 bg-white px-2 text-body-4"
            >
              <option value="">None</option>
              {opening.presets.map((preset) => (
                <option key={preset.key} value={preset.key}>
                  {preset.words}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="block text-body-4 font-medium text-neutral-1">
          Message to {first}
          {nothingOwed || (rejecting && reject === 'other') ? '' : ' (optional)'}
          <textarea
            id="message"
            value={message}
            rows={3}
            maxLength={500}
            aria-invalid={errors.message ? true : undefined}
            onChange={(event) => setMessage(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4 font-normal"
          />
        </label>
        {errors.message ? (
          <p className="text-body-5 font-medium text-destructive">{errors.message}</p>
        ) : null}
      </div>
      <div className="mt-4">
        <StaffNoteField
          required={creditInstead || orderMode}
          value={note}
          error={errors.note ?? null}
          onChange={setNote}
          onBlur={() => undefined}
        />
        {orderMode ? (
          <p className="mt-1 text-body-5 text-neutral-3">
            For example: Customer called about the missing Gimbap.
          </p>
        ) : null}
      </div>
      <div className="mt-4">
        <OutcomeBox lines={outcomeLines} />
      </div>
      {/* No code step for an approval SUPPORT can't make (A73.6). */}
      {!rejecting && !nothingOwed && !overCap ? (
        <div className="mt-4">{stepUp.field(MONEY_HINT)}</div>
      ) : null}
    </ActionDialog>
  );
}
