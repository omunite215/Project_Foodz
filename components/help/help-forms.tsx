'use client';

import { useForm, useStore } from '@tanstack/react-form';
import { useDebouncedValue } from '@tanstack/react-pacer';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  Check,
  CircleHelp,
  Clock,
  Info,
  Minus,
  PackageOpen,
  PackageX,
  Phone,
  Plus,
  Replace,
  Snowflake,
} from 'lucide-react';
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from 'react';
import { z } from 'zod';
import {
  askToCancelAction,
  quoteHelpAction,
  reportCourierAction,
  requestHelpAction,
  sayLateAction,
} from '@/server/modules/support/actions';
import {
  askToCancelInput,
  type CancelAskReason,
  DISH_PROBLEMS,
  type DishProblem,
  type HelpQuoteInput,
  type OrderHelpView,
  reportCourierInput,
  type ReportCategory,
  requestHelpInput,
  sayLateInput,
} from '@/server/modules/support/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { PhotoTiles, usePhotoUploads } from '@/components/support/photo-tiles';
import { Spinner } from '@/components/ui/spinner';
import { callAction, type ActionFailure } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { forgetDraft, peekDraft, saveDraft } from '@/lib/form-draft';
import { formatPrice } from '@/lib/format';
import {
  CANCEL_CHOICES,
  countName,
  countValueText,
  DANGER_CATEGORIES,
  type DishDraft,
  type FoodDraft,
  foodProblems,
  type FormProblem,
  nextCount,
  PAID_CHOICES,
  dishPrice,
  PHOTO_WORDS,
  PROBLEM_CHOICES,
  REPORT_CHOICES,
  reportProblem,
  SEND_WORDS,
} from '@/lib/help-text';
import { useMotion } from '@/lib/motion';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import {
  DemoLine,
  ErrorSummary,
  FactBox,
  HelpTextarea,
  PrivacyBox,
  RadioRows,
  SendRow,
} from './help-parts';

/*
 * The help forms (design 1.5 to 1.11, 1.16, 1.17). Each is a TanStack form checked against the
 * support module's zod input before it is sent; problems gather in one summary at the top that
 * takes focus (1.10). Figures come only from the server's quote (M1).
 */

export type SentKind = 'request' | 'report' | 'order-help';

export interface FormContext {
  help: OrderHelpView;
  orderId: string;
  /** Whose drafts these are: a draft is given back only to the account it was typed under. */
  userId: string;
  /** Sent: back to the choices with the card focused, or `already` when another tab sent first. */
  onSent: (kind: SentKind, already?: boolean) => void;
  /** The window closed or a dispute opened meanwhile: back to the choices with the alert. */
  onClosed: (words: string) => void;
}

const PROBLEM_ICONS: Record<DishProblem, typeof PackageX> = {
  missing: PackageX,
  wrong: Replace,
  damaged: PackageOpen,
  cold: Snowflake,
  other: CircleHelp,
};

// ------------------------------------------------------------------ sending

/** What a refusal means for the form (design 1.10's table). */
function useRefusals(context: FormContext, what: 'requests' | 'reports' | 'messages') {
  return (error: ActionFailure): string | null => {
    switch (error.code) {
      case 'HELP_WINDOW_CLOSED':
      case 'ORDER_DISPUTED': {
        const words =
          typeof error.details?.words === 'string' ? error.details.words : error.message;
        context.onClosed(words);
        return null;
      }
      case 'HELP_ALREADY_REQUESTED':
        context.onSent(what === 'reports' ? 'report' : 'request', true);
        return null;
      case 'RATE_LIMITED':
        return error.message;
      case 'OFFLINE':
      case 'TIMEOUT':
        return what === 'reports'
          ? "Couldn't send your report. Check your connection and try again."
          : SEND_WORDS.dropped;
      default:
        return what === 'reports' ? "Couldn't send your report. Try again." : SEND_WORDS.other;
    }
  };
}

/** Sends once; photos still uploading make the button wait and send by itself (S2.9). */
function useSend(send: (withPhotos: boolean) => Promise<string | null>, pendingPhotos: number) {
  const [sending, setSending] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  const run = async (withPhotos: boolean) => {
    setWaiting(false);
    setSending(true);
    setFailure(null);
    const problem = await send(withPhotos);
    setSending(false);
    if (problem) {
      setFailure(problem);
      announce(problem, { assertive: true });
      requestAnimationFrame(() => failureRef.current?.focus());
    }
  };
  // Photos finished while she waited: the request goes by itself (S2.9), with the newest values.
  const sendNow = useEffectEvent(() => void run(true));
  useEffect(() => {
    // The last photo finishing is what sends, and no handler of this form sees that moment.
    // oxlint-disable-next-line react/set-state-in-effect
    if (waiting && pendingPhotos === 0 && !sending) sendNow();
  }, [waiting, pendingPhotos, sending]);
  return {
    sending,
    waiting,
    failure,
    failureRef,
    start: () => {
      if (sending) return;
      if (pendingPhotos > 0) {
        setWaiting(true);
        announce(
          `Uploading ${pendingPhotos} of ${pendingPhotos} photo${pendingPhotos === 1 ? '' : 's'}.`,
        );
        return;
      }
      void run(true);
    },
    withoutPhotos: () => void run(false),
  };
}

/**
 * The form's problems, shown on send. With `live`, they follow her changes after the first send
 * (F2's pattern), so a fixed field's error goes at once instead of at the next send.
 */
function useProblems(live?: () => FormProblem[]) {
  const [problems, setProblems] = useState<FormProblem[]>([]);
  const [tried, setTried] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const current = tried && live ? live() : problems;
  return {
    problems: current,
    summaryRef,
    errorFor: (fieldId: string) =>
      current.find((problem) => problem.fieldId === fieldId)?.message ?? null,
    show(next: FormProblem[]) {
      setTried(true);
      setProblems(next);
      if (next.length > 0) requestAnimationFrame(() => summaryRef.current?.focus());
      return next.length === 0;
    },
    clear: () => {
      setTried(false);
      setProblems([]);
    },
  };
}

// ------------------------------------------------------------------ the food form (1.5, 1.6)

const draftSchema = z.object({
  key: z.uuid(),
  dishes: z.record(
    z.string(),
    z.object({
      ticked: z.boolean(),
      problem: z.enum(DISH_PROBLEMS).nullable(),
      count: z.int().min(1),
      gotInstead: z.string().max(100),
    }),
  ),
  note: z.string().max(1000),
  /** Photos already checked stay attached with the draft (S2.10). */
  uploads: z.array(z.uuid()).max(3).default([]),
});

/** S2.10: photos stay attached for 24 hours; the draft lives as long. */
const DRAFT_DAY_MS = 24 * 60 * 60 * 1000;

const draftPath = (orderId: string) => `/orders/${orderId}/help?kind=food`;

/** S6.4: the courier report's "Ask for a refund too" opens the form prefilled. */
export interface FoodPrefill {
  note: string;
}

export function FoodForm({
  context,
  headingRef,
  aside,
  prefill,
}: {
  context: FormContext;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** At lg the summary and the send button sit in the aside; the page passes its slot. */
  aside: (content: ReactNode) => ReactNode;
  prefill: FoodPrefill | null;
}) {
  const { help, orderId, userId } = context;
  const id = useId();
  const online = useOnline();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const ids = {
    checkbox: (item: string) => `${id}-tick-${item}`,
    problem: (item: string) => `${id}-problem-${item}`,
    note: `${id}-note`,
  };
  // The request's idempotency key; a restored draft brings its own back. Never drawn: a ref.
  const [firstKey] = useState(() => crypto.randomUUID());
  const keyRef = useRef(firstKey);
  const initial: FoodDraft = prefill
    ? {
        note: prefill.note,
        dishes: Object.fromEntries(
          help.dishes.map((dish) => [
            dish.orderItemId,
            { ticked: true, problem: 'other' as const, count: dish.quantity, gotInstead: '' },
          ]),
        ),
      }
    : { dishes: {}, note: '' };
  const readyRef = useRef<string[]>([]);
  const uploads = usePhotoUploads({
    purpose: 'REFUND_PHOTO',
    onReadyChange: (ready) => {
      readyRef.current = ready;
      remember(form.state.values);
    },
  });
  const refusals = useRefusals(context, 'requests');

  const form = useForm({
    defaultValues: initial,
    onSubmit: () => sender.start(),
  });
  const values = useStore(form.store, (state) => state.values);
  const problems = useProblems(() => foodProblems(values, help.dishes, ids, help.demo));

  // S2.10: her ticks, counts, note and checked photos come back after a reload or Back. Read
  // after the page drew (the server has no session storage) and left in place until she sends.
  const restoredFor = useRef<string | null>(null);
  const restoreDraft = useEffectEvent((forOrder: string) => {
    if (prefill || restoredFor.current === forOrder) return;
    restoredFor.current = forOrder;
    const saved = peekDraft(draftPath(forOrder), userId, draftSchema, {
      lifetimeMs: DRAFT_DAY_MS,
    });
    if (!saved) return;
    keyRef.current = saved.key;
    readyRef.current = saved.uploads;
    // Kept defaults: otherwise the next render's defaults (empty) would undo the restore.
    form.reset({ dishes: saved.dishes, note: saved.note }, { keepDefaultValues: true });
    if (saved.uploads.length > 0) uploads.keep(saved.uploads.map((uploadId) => ({ uploadId })));
  });
  // Once per order, on arrival.
  useEffect(() => {
    restoreDraft(orderId);
  }, [orderId]);
  const dishOf = (item: string, quantity: number): DishDraft =>
    values.dishes[item] ?? { ticked: false, problem: null, count: quantity, gotInstead: '' };
  const setDish = (item: string, quantity: number, change: Partial<DishDraft>) => {
    const next = { ...values.dishes, [item]: { ...dishOf(item, quantity), ...change } };
    form.setFieldValue('dishes', next);
    remember({ ...values, dishes: next });
  };
  const remember = (next: FoodDraft) =>
    saveDraft(draftPath(orderId), userId, {
      key: keyRef.current,
      ...next,
      uploads: readyRef.current,
    });

  const lines = help.dishes.flatMap((dish) => {
    const draft = values.dishes[dish.orderItemId];
    if (!draft?.ticked || !draft.problem) return [];
    return [
      {
        orderItemId: dish.orderItemId,
        count: Math.min(draft.count, dish.quantity),
        problem: draft.problem,
        ...(draft.problem === 'wrong' && draft.gotInstead.trim()
          ? { gotInstead: draft.gotInstead }
          : {}),
      },
    ];
  });

  const sender = useSend(async (withPhotos) => {
    const payload = {
      kind: 'food' as const,
      orderId,
      idempotencyKey: keyRef.current,
      dishes: lines,
      note: help.demo || values.note.trim() === '' ? undefined : values.note,
      uploadIds: help.demo || !withPhotos ? [] : uploads.readyIds,
    };
    if (!requestHelpInput.safeParse(payload).success) return SEND_WORDS.other;
    const outcome = await callAction(() => requestHelpAction(payload));
    if (outcome.ok) {
      forgetDraft(draftPath(orderId));
      context.onSent('request');
      return null;
    }
    return refusals(outcome.error);
  }, uploads.pendingCount);

  const allTicked = help.dishes.every((dish) => values.dishes[dish.orderItemId]?.ticked);
  const someOther = help.dishes.some(
    (dish) =>
      values.dishes[dish.orderItemId]?.ticked &&
      values.dishes[dish.orderItemId]?.problem === 'other',
  );
  const noteRequired = someOther && !help.demo;

  const summary = (
    <>
      <BackSummary
        context={context}
        input={lines.length > 0 ? { kind: 'food', orderId, dishes: lines } : null}
      />
      <SendRow
        label="Send request"
        pending={sender.sending}
        online={online}
        photos={
          sender.waiting ? { pending: uploads.pendingCount, sendable: uploads.sendableCount } : null
        }
        onSendWithout={sender.withoutPhotos}
        failure={sender.failure}
        failureRef={sender.failureRef}
      />
    </>
  );

  return (
    <form
      aria-labelledby="help-title"
      noValidate
      inert={sender.sending || undefined}
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (!online) {
          announce(SEND_WORDS.offline);
          return;
        }
        if (!problems.show(foodProblems(values, help.dishes, ids, help.demo))) return;
        void form.handleSubmit();
      }}
    >
      <div className="min-w-0">
        <FormHeading headingRef={headingRef} title="Something's wrong with my food" />
        <p className="mt-2 text-body-4 text-neutral-2">
          Tick the dishes that were wrong and tell us how.
        </p>
        <ErrorSummary problems={problems.problems} summaryRef={problems.summaryRef} />
        <fieldset className="mt-6 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <legend className="float-left text-body-3 font-semibold text-neutral-1">
              Which dishes?
            </legend>
            <button
              type="button"
              className="h-11 text-button-2 font-medium text-neutral-1 underline underline-offset-4"
              onClick={() => {
                const next = Object.fromEntries(
                  help.dishes.map((dish) => [
                    dish.orderItemId,
                    { ...dishOf(dish.orderItemId, dish.quantity), ticked: !allTicked },
                  ]),
                );
                form.setFieldValue('dishes', next);
                remember({ ...values, dishes: next });
              }}
            >
              {allTicked ? 'Clear all' : 'Select all dishes'}
            </button>
          </div>
          <ul className="mt-3 clear-both space-y-3">
            {help.dishes.map((dish) => (
              <DishRow
                key={dish.orderItemId}
                dish={dish}
                draft={dishOf(dish.orderItemId, dish.quantity)}
                ids={ids}
                problemError={problems.errorFor(ids.problem(dish.orderItemId))}
                onChange={(change) => setDish(dish.orderItemId, dish.quantity, change)}
              />
            ))}
          </ul>
        </fieldset>
        {help.demo ? (
          <DemoLine />
        ) : (
          <>
            <div className="mt-8">
              <HelpTextarea
                id={ids.note}
                label={noteRequired ? 'Tell us more' : 'Tell us more (optional)'}
                value={values.note}
                onChange={(note) => {
                  form.setFieldValue('note', note);
                  remember({ ...values, note });
                }}
                max={1000}
                required={noteRequired}
                hint="Up to 1,000 characters."
                error={problems.errorFor(ids.note)}
                inputRef={noteRef}
              />
            </div>
            <PhotoTiles
              uploads={uploads}
              tone="storefront"
              title={PHOTO_WORDS.title}
              hint={PHOTO_WORDS.hint}
              disabled={!online}
              className="mt-8"
            />
          </>
        )}
      </div>
      {aside(summary)}
    </form>
  );
}

function FormHeading({
  headingRef,
  title,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  title: string;
}) {
  return (
    <h1
      id="help-title"
      ref={headingRef}
      tabIndex={-1}
      className="font-heading text-h3 text-neutral-1 focus:outline-none md:text-h2"
    >
      {title}
    </h1>
  );
}

function DishRow({
  dish,
  draft,
  ids,
  problemError,
  onChange,
}: {
  dish: OrderHelpView['dishes'][number];
  draft: DishDraft;
  ids: { checkbox: (item: string) => string; problem: (item: string) => string };
  problemError: string | null;
  onChange: (change: Partial<DishDraft>) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const errorId = `${ids.problem(dish.orderItemId)}-error`;
  useMotion(
    (motion) => {
      if (draft.ticked)
        motion.from(bodyRef.current, { y: 4, opacity: 0, duration: 0.2, ease: 'power2.out' });
    },
    { scope: bodyRef, dependencies: [draft.ticked] },
  );
  return (
    <li
      className={cn(
        'rounded-2xl border bg-white',
        draft.ticked ? 'border-2 border-brand-strong' : 'border-neutral-6 p-px',
      )}
    >
      <label className="flex min-h-18 cursor-pointer items-center gap-3 p-4">
        <span className="relative flex size-6 shrink-0">
          <input
            id={ids.checkbox(dish.orderItemId)}
            type="checkbox"
            checked={draft.ticked}
            aria-label={`${dish.title} × ${dish.quantity}, ${dishPrice(dish.priceWords)}`}
            onChange={(event) => onChange({ ticked: event.target.checked })}
            className="peer size-6 cursor-pointer appearance-none rounded-md border-2 border-neutral-4 bg-white checked:border-brand-strong checked:bg-brand-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          />
          <Check
            className="pointer-events-none absolute inset-1 hidden size-4 text-white peer-checked:block"
            strokeWidth={3}
            aria-hidden
          />
        </span>
        {dish.imageUrl ? (
          // Menu photos are public; a 48 px square needs no optimizer round trip.
          // oxlint-disable-next-line nextjs/no-img-element
          <img
            src={dish.imageUrl}
            alt=""
            className="size-12 shrink-0 rounded-lg bg-neutral-7 object-cover"
          />
        ) : (
          <span className="size-12 shrink-0 rounded-lg bg-neutral-7" aria-hidden />
        )}
        <span className="min-w-0 flex-1" aria-hidden>
          <span className="block text-body-4 font-medium text-neutral-1 [overflow-wrap:anywhere]">
            {dish.title} × {dish.quantity}
          </span>
          <span className="block text-body-5 text-neutral-3 tabular-nums">
            {dishPrice(dish.priceWords)}
          </span>
        </span>
      </label>
      {draft.ticked ? (
        <div ref={bodyRef} className="space-y-5 border-t border-neutral-6 px-4 pt-4 pb-5">
          <fieldset
            id={ids.problem(dish.orderItemId)}
            tabIndex={-1}
            aria-invalid={problemError ? true : undefined}
            aria-describedby={problemError ? errorId : undefined}
            className="min-w-0 focus:outline-none"
          >
            <legend className="text-body-4 font-medium text-neutral-1">
              What was wrong with {dish.title}?
            </legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {PROBLEM_CHOICES.map((choice) => {
                const Icon = PROBLEM_ICONS[choice.value];
                return (
                  <label
                    key={choice.value}
                    className="group relative inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg border border-neutral-4 bg-white px-4 text-body-4 text-neutral-2 has-[:checked]:border-2 has-[:checked]:border-brand-strong has-[:checked]:bg-brand-soft has-[:checked]:px-[15px] has-[:checked]:text-neutral-1 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid"
                  >
                    <input
                      type="radio"
                      name={`problem-${dish.orderItemId}`}
                      value={choice.value}
                      checked={draft.problem === choice.value}
                      onChange={() => onChange({ problem: choice.value })}
                      className="sr-only"
                    />
                    <Icon className="size-4" aria-hidden />
                    {choice.label}
                    <Check
                      className="hidden size-4 text-brand-strong group-has-[:checked]:block"
                      aria-hidden
                    />
                  </label>
                );
              })}
            </div>
            {problemError ? (
              <p id={errorId} className="mt-2 text-body-5 font-medium text-destructive">
                {problemError}
              </p>
            ) : null}
          </fieldset>
          {dish.quantity > 1 ? (
            <CountSpinbutton
              title={dish.title}
              problem={draft.problem}
              count={Math.min(draft.count, dish.quantity)}
              quantity={dish.quantity}
              onChange={(count) => onChange({ count })}
            />
          ) : null}
          {draft.problem === 'wrong' ? (
            <div>
              <label
                htmlFor={`instead-${dish.orderItemId}`}
                className="block text-body-4 font-medium text-neutral-1"
              >
                What did you get instead? (optional)
              </label>
              <input
                id={`instead-${dish.orderItemId}`}
                value={draft.gotInstead}
                maxLength={100}
                onChange={(event) => onChange({ gotInstead: event.target.value })}
                className="mt-2 h-12 w-full rounded-lg border border-neutral-4 bg-white px-3 text-body-4 text-neutral-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/* oxlint-disable jsx-a11y/prefer-tag-over-role -- the design's APG spinbutton (1.6): a number input would spin by wheel and accept typing past the quantity */
/** "How many?" (design 1.6): one Tab stop, the WAI-ARIA spinbutton pattern. */
export function CountSpinbutton({
  title,
  problem,
  count,
  quantity,
  onChange,
}: {
  title: string;
  problem: DishProblem | null;
  count: number;
  quantity: number;
  onChange: (count: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <p className="text-body-5 font-medium text-neutral-2" aria-hidden>
        How many?
      </p>
      <div className="inline-flex items-center rounded-lg border border-neutral-4 bg-white">
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className={cn(
            'flex size-11 items-center justify-center',
            count <= 1 ? 'text-neutral-5' : 'text-neutral-1',
          )}
          onClick={() => onChange(Math.max(1, count - 1))}
        >
          <Minus className="size-4" />
        </button>
        <div
          role="spinbutton"
          tabIndex={0}
          aria-label={countName(title, problem)}
          aria-valuenow={count}
          aria-valuemin={1}
          aria-valuemax={quantity}
          aria-valuetext={countValueText(count, quantity)}
          onKeyDown={(event) => {
            const next = nextCount(event.key, count, quantity);
            if (next === null) return;
            event.preventDefault();
            onChange(next);
          }}
          className="min-w-18 px-2 text-center text-body-4 font-semibold text-neutral-1 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
        >
          {countValueText(count, quantity)}
        </div>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className={cn(
            'flex size-11 items-center justify-center',
            count >= quantity ? 'text-neutral-5' : 'text-neutral-1',
          )}
          onClick={() => onChange(Math.min(quantity, count + 1))}
        >
          <Plus className="size-4" />
        </button>
      </div>
    </div>
  );
}

/* oxlint-enable jsx-a11y/prefer-tag-over-role */

// ------------------------------------------------------------------ "What you could get back" (1.9)

export function BackSummary({
  context,
  input,
  fixed,
}: {
  context: FormContext;
  input: HelpQuoteInput | null;
  /** Late and never arrived: one total and no lines. */
  fixed?: boolean;
}) {
  const [debounced] = useDebouncedValue(input, { wait: 300 });
  const query = useQuery({
    queryKey: ['help-quote', debounced],
    enabled: debounced !== null,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async () => {
      if (!debounced) return null;
      const outcome = await callAction(() => quoteHelpAction(debounced));
      if (!outcome.ok) throw new Error(outcome.error.message);
      return outcome.data;
    },
  });
  const quote = input ? query.data : null;
  const updating = input !== null && (query.isFetching || input !== debounced);
  const kitchenClosed = context.help.kitchenClosed;
  return (
    <section
      aria-labelledby="back-title"
      className="rounded-2xl border border-neutral-6 bg-neutral-8 p-5 lg:bg-white"
    >
      <h2 id="back-title" className="text-body-3 font-semibold text-neutral-1">
        What you could get back
      </h2>
      {!input && !fixed ? (
        <p className="mt-2 text-body-5 text-neutral-3">
          Tick a dish to see what you could get back.
        </p>
      ) : null}
      {quote && !fixed && quote.lines.length > 0 ? (
        <ul className={cn('mt-3 space-y-2', updating && 'text-neutral-3')}>
          {quote.lines.map((line) => (
            <li
              key={`${line.orderItemId}-${line.words}`}
              className="flex items-baseline justify-between gap-4 text-body-4 tabular-nums transition-colors duration-150"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{line.words}</span>
              <span className="shrink-0">{formatPrice(line.cents)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {input ? (
        <div className="mt-4 min-h-8 border-t border-neutral-6 pt-4">
          {query.isError && !updating ? (
            <p className="text-body-4 text-neutral-1">
              We couldn&apos;t work out the amount just now. We&apos;ll check it when you send.{' '}
              <button
                type="button"
                className="font-medium underline underline-offset-4"
                onClick={() => void query.refetch()}
              >
                Try again
              </button>
            </p>
          ) : (
            <p
              className={cn(
                'flex flex-wrap items-center gap-2 text-body-2 font-semibold tabular-nums',
                updating ? 'text-neutral-3' : 'text-neutral-1',
              )}
            >
              {quote?.totalWords ?? ''}
              {updating && query.isFetching ? (
                <span className="inline-flex items-center gap-1.5 text-body-5 font-normal text-neutral-3">
                  <Spinner className="size-4 motion-reduce:animate-none" />
                  Updating…
                </span>
              ) : null}
            </p>
          )}
          {quote?.whereWords ? (
            <p className="mt-1 text-body-5 text-neutral-3">{quote.whereWords}</p>
          ) : null}
        </div>
      ) : null}
      <p className="mt-3 text-body-5 text-neutral-3">
        {quote?.smallWords ??
          (kitchenClosed
            ? `Includes tax. ${kitchenClosed.words}`
            : "Includes tax. We'll tell you what we can approve, usually within 30 minutes while the kitchen is open.")}
      </p>
    </section>
  );
}

// ------------------------------------------------------------------ late and never arrived (1.11)

export function LateOrNeverForm({
  context,
  kind,
  headingRef,
  aside,
}: {
  context: FormContext;
  kind: 'late' | 'never-arrived';
  headingRef: RefObject<HTMLHeadingElement | null>;
  aside: (content: ReactNode) => ReactNode;
}) {
  const { help, orderId } = context;
  const id = useId();
  const online = useOnline();
  const [key] = useState(() => crypto.randomUUID());
  const problems = useProblems();
  const uploads = usePhotoUploads({ purpose: 'REFUND_PHOTO' });
  const refusals = useRefusals(context, 'requests');
  const form = useForm({
    defaultValues: { note: '', paid: null as 'yes' | 'no' | null },
    onSubmit: () => sender.start(),
  });
  const values = useStore(form.store, (state) => state.values);
  const cash = help.paidWith === 'cash';
  const paidId = `${id}-paid`;
  const paidCourier =
    kind === 'never-arrived' && cash && values.paid ? values.paid === 'yes' : undefined;

  const sender = useSend(
    async (withPhotos) => {
      const note = help.demo || values.note.trim() === '' ? undefined : values.note;
      const payload =
        kind === 'late'
          ? {
              kind: 'late' as const,
              orderId,
              idempotencyKey: key,
              note,
              uploadIds: help.demo || !withPhotos ? [] : uploads.readyIds,
            }
          : { kind: 'never-arrived' as const, orderId, idempotencyKey: key, note, paidCourier };
      if (!requestHelpInput.safeParse(payload).success) return SEND_WORDS.other;
      const outcome = await callAction(() => requestHelpAction(payload));
      if (outcome.ok) {
        context.onSent('request');
        return null;
      }
      return refusals(outcome.error);
    },
    kind === 'late' ? uploads.pendingCount : 0,
  );

  const didntPay = kind === 'never-arrived' && cash && values.paid === 'no';
  const quoteInput: HelpQuoteInput | null =
    kind === 'late'
      ? { kind: 'late', orderId }
      : cash && values.paid === null
        ? null
        : { kind: 'never-arrived', orderId, ...(paidCourier === undefined ? {} : { paidCourier }) };

  const summary = (
    <>
      {didntPay ? (
        <section
          aria-labelledby="back-title"
          className="rounded-2xl border border-neutral-6 bg-neutral-8 p-5 lg:bg-white"
        >
          <h2 id="back-title" className="text-body-3 font-semibold text-neutral-1">
            What happens next
          </h2>
          <p className="mt-2 text-body-4 text-neutral-1">
            You don&apos;t owe anything for food you didn&apos;t get. We&apos;ll look into it.
          </p>
        </section>
      ) : (
        <BackSummary context={context} input={quoteInput} fixed />
      )}
      <SendRow
        label="Send request"
        pending={sender.sending}
        online={online}
        photos={
          sender.waiting ? { pending: uploads.pendingCount, sendable: uploads.sendableCount } : null
        }
        onSendWithout={sender.withoutPhotos}
        failure={sender.failure}
        failureRef={sender.failureRef}
      />
    </>
  );

  return (
    <form
      aria-labelledby="help-title"
      noValidate
      inert={sender.sending || undefined}
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (!online) {
          announce(SEND_WORDS.offline);
          return;
        }
        const found: FormProblem[] =
          kind === 'never-arrived' && cash && values.paid === null
            ? [{ fieldId: paidId, message: 'Tell us if you paid the courier.' }]
            : [];
        if (!problems.show(found)) return;
        void form.handleSubmit();
      }}
    >
      <div className="min-w-0">
        <FormHeading
          headingRef={headingRef}
          title={kind === 'late' ? 'My order was late' : 'My order never arrived'}
        />
        <ErrorSummary problems={problems.problems} summaryRef={problems.summaryRef} />
        {kind === 'late' && help.lateWords ? (
          <FactBox icon={Clock}>{help.lateWords}</FactBox>
        ) : null}
        {kind === 'never-arrived' && cash ? (
          <div className="mt-6">
            <RadioRows
              id={paidId}
              name="paid"
              legend="Did you pay the courier?"
              choices={PAID_CHOICES}
              value={values.paid}
              onChange={(paid) => form.setFieldValue('paid', paid)}
              error={problems.errorFor(paidId)}
            />
          </div>
        ) : null}
        {help.demo ? (
          <DemoLine />
        ) : (
          <>
            <div className="mt-8">
              <HelpTextarea
                id={`${id}-note`}
                label="Tell us more (optional)"
                value={values.note}
                onChange={(note) => form.setFieldValue('note', note)}
                max={1000}
                hint="Up to 1,000 characters."
              />
            </div>
            {kind === 'late' ? (
              <PhotoTiles
                uploads={uploads}
                tone="storefront"
                title={PHOTO_WORDS.title}
                hint={PHOTO_WORDS.hint}
                disabled={!online}
                className="mt-8"
              />
            ) : null}
          </>
        )}
      </div>
      {aside(summary)}
    </form>
  );
}

// ------------------------------------------------------------------ the courier report (1.16)

export function CourierForm({
  context,
  headingRef,
}: {
  context: FormContext;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { help, orderId } = context;
  const id = useId();
  const online = useOnline();
  const [key] = useState(() => crypto.randomUUID());
  const problems = useProblems();
  const uploads = usePhotoUploads({ purpose: 'REFUND_PHOTO' });
  const refusals = useRefusals(context, 'reports');
  const courier = help.courierFirstName ?? 'the courier';
  const form = useForm({
    defaultValues: { category: null as ReportCategory | null, text: '' },
    onSubmit: () => sender.start(),
  });
  const values = useStore(form.store, (state) => state.values);
  const categoryId = `${id}-what`;
  const textId = `${id}-text`;

  const sender = useSend(async (withPhotos) => {
    if (!values.category) return null;
    const payload = {
      orderId,
      idempotencyKey: key,
      category: values.category,
      description: help.demo && values.text.trim() === '' ? 'Sent from the demo.' : values.text,
      uploadIds: help.demo || !withPhotos ? [] : uploads.readyIds,
    };
    if (!reportCourierInput.safeParse(payload).success)
      return "Couldn't send your report. Try again.";
    const outcome = await callAction(() => reportCourierAction(payload));
    if (outcome.ok) {
      context.onSent('report');
      return null;
    }
    return refusals(outcome.error);
  }, uploads.pendingCount);

  return (
    <form
      aria-labelledby="help-title"
      noValidate
      inert={sender.sending || undefined}
      className="min-w-0"
      onSubmit={(event) => {
        event.preventDefault();
        if (!online) {
          announce(SEND_WORDS.offline);
          return;
        }
        const found: FormProblem[] = [];
        if (!values.category) found.push({ fieldId: categoryId, message: 'Choose what happened.' });
        const textProblem = help.demo ? null : reportProblem(values.text);
        if (textProblem) found.push({ fieldId: textId, message: textProblem });
        if (!problems.show(found)) return;
        void form.handleSubmit();
      }}
    >
      <FormHeading headingRef={headingRef} title={`Report a problem with ${courier}`} />
      <PrivacyBox>
        {`${capital(courier)} won't see your name or your message. If we act on your report, ${pronoun(help.courierFirstName)} only hears what kind of problem was reported.`}
      </PrivacyBox>
      <ErrorSummary problems={problems.problems} summaryRef={problems.summaryRef} />
      <div className="mt-6">
        <RadioRows
          id={categoryId}
          name="category"
          legend="What happened?"
          choices={REPORT_CHOICES}
          value={values.category}
          onChange={(category) => form.setFieldValue('category', category)}
          error={problems.errorFor(categoryId)}
        />
      </div>
      {values.category && DANGER_CATEGORIES.includes(values.category) ? (
        <FormAlert variant="warning" icon={Phone} className="mt-4">
          If you&apos;re in danger,{' '}
          <a
            href="tel:911"
            className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
          >
            call 911
          </a>
          .
        </FormAlert>
      ) : null}
      {help.demo ? (
        <DemoLine />
      ) : (
        <>
          <div className="mt-6">
            <HelpTextarea
              id={textId}
              label="Tell us what happened"
              value={values.text}
              onChange={(text) => form.setFieldValue('text', text)}
              max={1000}
              required
              error={problems.errorFor(textId)}
            />
          </div>
          <PhotoTiles
            uploads={uploads}
            tone="storefront"
            title={PHOTO_WORDS.title}
            hint={PHOTO_WORDS.reportHint}
            disabled={!online}
            className="mt-8"
          />
        </>
      )}
      <SendRow
        label="Send report"
        pending={sender.sending}
        online={online}
        photos={
          sender.waiting ? { pending: uploads.pendingCount, sendable: uploads.sendableCount } : null
        }
        onSendWithout={sender.withoutPhotos}
        failure={sender.failure}
        failureRef={sender.failureRef}
      />
    </form>
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** Staff and customer copy never assumes a courier's pronoun when the name is missing. */
const pronoun = (first: string | null) => first ?? 'the courier';

// ------------------------------------------------------------------ while it's coming (1.17)

export function OrderHelpForm({
  context,
  kind,
  headingRef,
  promisedWords,
}: {
  context: FormContext;
  kind: 'cancel' | 'late-now';
  headingRef: RefObject<HTMLHeadingElement | null>;
  promisedWords: string | null;
}) {
  const { help, orderId } = context;
  const id = useId();
  const online = useOnline();
  const [key] = useState(() => crypto.randomUUID());
  const problems = useProblems();
  const refusals = useRefusals(context, 'requests');
  const form = useForm({
    defaultValues: { reason: null as CancelAskReason | null, note: '' },
    onSubmit: () => sender.start(),
  });
  const values = useStore(form.store, (state) => state.values);
  const reasonId = `${id}-why`;

  const sender = useSend(async () => {
    const note = help.demo || values.note.trim() === '' ? undefined : values.note;
    let outcome;
    if (kind === 'cancel') {
      if (!values.reason) return null;
      const payload = { orderId, idempotencyKey: key, reason: values.reason, note };
      if (!askToCancelInput.safeParse(payload).success) return SEND_WORDS.other;
      outcome = await callAction(() => askToCancelAction(payload));
    } else {
      const payload = { orderId, idempotencyKey: key, note };
      if (!sayLateInput.safeParse(payload).success) return SEND_WORDS.other;
      outcome = await callAction(() => sayLateAction(payload));
    }
    if (outcome.ok) {
      context.onSent('order-help');
      return null;
    }
    return refusals(outcome.error);
  }, 0);

  return (
    <form
      aria-labelledby="help-title"
      noValidate
      inert={sender.sending || undefined}
      className="min-w-0"
      onSubmit={(event) => {
        event.preventDefault();
        if (!online) {
          announce(SEND_WORDS.offline);
          return;
        }
        const found: FormProblem[] =
          kind === 'cancel' && !values.reason
            ? [{ fieldId: reasonId, message: 'Choose a reason.' }]
            : [];
        if (!problems.show(found)) return;
        void form.handleSubmit();
      }}
    >
      <FormHeading
        headingRef={headingRef}
        title={kind === 'cancel' ? 'Ask us to cancel' : 'My order is late'}
      />
      <ErrorSummary problems={problems.problems} summaryRef={problems.summaryRef} />
      {kind === 'late-now' && promisedWords ? (
        <FactBox icon={Clock}>We promised it by {promisedWords}.</FactBox>
      ) : null}
      {kind === 'cancel' ? (
        <div className="mt-6">
          <RadioRows
            id={reasonId}
            name="reason"
            legend="Why do you want to cancel?"
            choices={CANCEL_CHOICES}
            value={values.reason}
            onChange={(reason) => form.setFieldValue('reason', reason)}
            error={problems.errorFor(reasonId)}
          />
        </div>
      ) : null}
      {help.demo ? (
        <DemoLine />
      ) : (
        <div className="mt-6">
          <HelpTextarea
            id={`${id}-note`}
            label="Anything else? (optional)"
            value={values.note}
            onChange={(note) => form.setFieldValue('note', note)}
            max={300}
            rows={3}
          />
        </div>
      )}
      {kind === 'cancel' ? (
        <FactBox icon={Info}>
          {help.paidWith === 'card' && help.cardWords
            ? `The kitchen may already be cooking. If we can cancel, you'll get a full refund to ${help.cardWords}.`
            : 'The kitchen may already be cooking. Nothing has been charged.'}
        </FactBox>
      ) : null}
      <SendRow
        label={kind === 'cancel' ? 'Ask to cancel' : 'Tell us'}
        pending={sender.sending}
        online={online}
        photos={null}
        failure={sender.failure}
        failureRef={sender.failureRef}
      />
    </form>
  );
}
