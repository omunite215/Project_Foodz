'use client';

import { useForm, useStore } from '@tanstack/react-form';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Copy,
  Dices,
  DollarSign,
  Info,
  Lock,
  Percent,
  Power,
  PowerOff,
  TicketPercent,
  Trash2,
  Truck,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createCouponAction, updateCouponAction } from '@/server/modules/coupons/actions';
import {
  COUPON_LIMITS,
  type CouponChangePreview,
  type CouponTermsInput,
  type CouponView,
} from '@/server/modules/coupons/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { showBoardNotice } from '@/components/admin/board-notices';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import { OutcomeBox } from '@/components/board/dialogs/dialog-fields';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton } from '@/components/forms/submit-button';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { callAction } from '@/lib/action-result';
import {
  checkCoupon,
  type CouponFormValues,
  couponFieldOf,
  couponProblemsOf,
  couponValuesFrom,
  EMPTY_COUPON,
  guessable,
  normalisedWords,
  onlyDescriptionChanged,
  staleWordsWarning,
  termsOf,
} from '@/lib/admin/coupon-form';
import { campaignHref, couponHref, COUPONS_PATH } from '@/lib/admin/promotions-url';
import { fullDateTimeWords } from '@/server/modules/promotions/words';
import { previousRoute } from '@/lib/route-memory';
import { isSitePath } from '@/lib/navigation';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { isOwnEcho, ownChangeAnswered, ownChangeSent } from '@/lib/admin/own-changes';
import { markSessionEnded, useSessionEnded } from '@/lib/session-ended';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { UndoStrip } from './campaign-actions';
import { CouponStatus, FirstOrderOnlyChip } from './chips';
import { type CouponRef, useCouponActions, useStepUp } from './coupon-actions';
import { READ_ONLY_LOOK } from './read-only-look';
import { CouponHistory, CouponUses } from './coupon-uses';
import { Input, Textarea } from './fields';
import {
  outcomeOf,
  promotionKeys,
  readRoute,
  signedOutError,
  useCoupon,
  useCustomerWords,
} from './queries';
import { arriveAt, arrivedAt } from './section-arrival';
import { noteServerNow } from './server-time';

/*
 * A coupon (F12 design 6, A112 to A117): its code as the h1, the actions that take it off or put
 * it back, then Details, Uses and History. ADMIN edits the terms; every change to what customers
 * get opens a review of what changes and what happens, with the authenticator code only when it
 * gives more away. SUPPORT and the demo admin read the same page without inputs.
 */

const CARD = 'rounded-2xl border border-neutral-6 bg-white p-5 md:p-6';
const H2 = 'text-body-3 font-semibold text-neutral-1';
const LABEL = 'block text-body-4 font-medium text-neutral-1';
const HINT = 'mt-1 text-body-5 text-neutral-3';
const RADIO_ROW = 'flex min-h-12 items-center gap-3 text-body-4 text-neutral-1';
const RADIO = 'size-5 shrink-0 accent-brand-strong';

const newKey = () => crypto.randomUUID();

function backHref() {
  const previous = previousRoute();
  return previous && /^\/admin\/coupons(\?|$)/.test(previous) && isSitePath(previous)
    ? previous
    : COUPONS_PATH;
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={cn(CARD, 'space-y-4')}>
      <h2 id={id} className={H2}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function MoneyInput({
  id,
  value,
  invalid,
  describedBy,
  readOnly,
  onChange,
}: {
  id: string;
  value: string;
  invalid: boolean;
  describedBy?: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative mt-2 max-w-48">
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-body-4 text-neutral-3"
      >
        $
      </span>
      <Input
        id={id}
        inputMode="decimal"
        value={value}
        readOnly={readOnly}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => {
          const clean = value.trim().replace(/^\$/, '');
          if (/^\d+(\.\d{1,2})?$/.test(clean)) onChange(Number(clean).toFixed(2));
        }}
        className="h-12 pl-7 tabular-nums"
      />
    </div>
  );
}

function Locked({ words, children }: { words: string | null; children: ReactNode }) {
  return (
    <div className="rounded-xl bg-neutral-7 p-4">
      <p className="flex items-center gap-2 text-body-4 font-medium text-neutral-1">
        <Lock className="size-4 text-neutral-3" aria-hidden />
        {children}
      </p>
      {words ? <p className="mt-1 text-body-5 text-neutral-1">{words}</p> : null}
    </div>
  );
}

/** "What customers see" (design 6.3): F3's own sentences, worked out on the server. */
function CustomerSees({
  couponId,
  values,
  enabled,
}: {
  couponId: string | null;
  values: CouponFormValues;
  enabled: boolean;
}) {
  const [terms, setTerms] = useState<unknown>(() => termsOf(values));
  useEffect(() => {
    const timer = setTimeout(() => setTerms(termsOf(values)), 300);
    return () => clearTimeout(timer);
  }, [values]);
  const words = useCustomerWords(couponId, terms, enabled);
  const data = words.data;
  // An answer with nothing in it is never drawn as a bare heading (design 6.3).
  const nothing =
    data &&
    !data.offerWords &&
    !data.cartLineWords &&
    !data.freeDeliveryWords &&
    data.refusals.length === 0;
  return (
    <aside aria-labelledby="sees-title" className={CARD}>
      <h2 id="sees-title" className={H2}>
        What customers see
      </h2>
      {(!data && words.isError) || nothing ? (
        <p className="mt-4 text-body-5 text-neutral-3">
          We couldn&apos;t check what customers see. Your changes are fine.
        </p>
      ) : !data ? (
        <p className="mt-4 text-body-5 text-neutral-3">Checking…</p>
      ) : (
        <>
          <h3 className="mt-4 text-body-5 font-medium text-neutral-3">In the cart</h3>
          {data.offerWords ? (
            <div className="mt-2 flex items-start gap-3 rounded-lg border border-neutral-6 p-3">
              <span
                aria-hidden
                className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft"
              >
                <TicketPercent className="size-5 text-brand-strong" />
              </span>
              <div className="min-w-0">
                <p className="text-body-4 font-semibold tracking-wider text-neutral-1 [overflow-wrap:anywhere]">
                  {data.offerWords.code}
                </p>
                {data.offerWords.description ? (
                  <p className="text-body-5 text-neutral-3">{data.offerWords.description}</p>
                ) : null}
                {data.offerWords.endsWords ? (
                  <p className="mt-1 text-body-5 font-semibold text-brand-strong">
                    {data.offerWords.endsWords}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
          {data.cartLineWords ? (
            <p className="mt-2 text-body-5 text-neutral-1">{data.cartLineWords}</p>
          ) : null}
          {data.freeDeliveryWords ? (
            <p className="mt-2 flex gap-2 text-body-5 text-neutral-2">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              {data.freeDeliveryWords}
            </p>
          ) : null}
          {data.refusals.length > 0 ? (
            <>
              <h3 className="mt-4 text-body-5 font-medium text-neutral-3">
                When it doesn&apos;t apply
              </h3>
              {data.exampleWords ? (
                <p className="text-caption text-neutral-3">{data.exampleWords}</p>
              ) : null}
              <ul className="mt-2 space-y-2">
                {data.refusals.map((line) => (
                  <li key={line} className="flex gap-2 text-body-5 text-neutral-1">
                    <Info className="mt-0.5 size-3.5 shrink-0 text-neutral-3" aria-hidden />
                    {line}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </aside>
  );
}

/** "Fri, Dec 4, 2026, 6:00 pm (Boston time)" from a saved wall clock. */
function wallWords(wall: { date: string; time: string; at: string }, zone: string) {
  const at = Date.parse(wall.at);
  return Number.isFinite(at)
    ? `${fullDateTimeWords(new Date(at), zone)} (Boston time)`
    : `${wall.date} ${wall.time} (Boston time)`;
}

function ReadOnlyTerms({ coupon }: { coupon: CouponView }) {
  const rows: [string, string][] = [
    ['What customers read', coupon.description ?? '—'],
    ['Who can use it', coupon.firstOrderOnly ? 'First order only' : 'Everyone'],
  ];
  const t = coupon.terms;
  const discount =
    t.discount.kind === 'percent'
      ? `${t.discount.percent}% off the food${t.discount.maxCents ? `, up to $${(t.discount.maxCents / 100).toFixed(2)}` : ''}`
      : t.discount.kind === 'amount'
        ? `$${(t.discount.cents / 100).toFixed(2)} off the food`
        : 'Free delivery';
  rows.push(
    ['Discount', discount],
    [
      'Dishes it covers',
      t.cuisines.length
        ? t.cuisines.map((c) => c.charAt(0) + c.slice(1).toLowerCase()).join(', ')
        : 'Every dish',
    ],
    ['Minimum order', `$${(t.minSubtotalCents / 100).toFixed(2)}`],
    ['Uses in total', t.usageLimit === null ? 'No limit' : String(t.usageLimit)],
    ['Uses per customer', t.perUserLimit === null ? 'No limit' : String(t.perUserLimit)],
    ['Starts', wallWords(t.starts, coupon.timeZone)],
    ['Ends', t.ends ? wallWords(t.ends, coupon.timeZone) : 'No end'],
  );
  return (
    <dl className={cn(CARD, 'grid gap-x-6 gap-y-3 text-body-4 md:grid-cols-[200px_1fr]')}>
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-neutral-3">{label}</dt>
          <dd className="text-neutral-1 [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface CouponPageProps {
  initial: CouponView | null;
  /** New from "Duplicate": the copied terms and the line that says so. */
  copied: { values: CouponFormValues; words: string } | null;
  view: 'details' | 'uses' | 'history';
}

export function CouponPage(props: CouponPageProps) {
  const ended = useSessionEnded();
  if (props.initial) return <Existing {...props} initial={props.initial} ended={ended} />;
  return <Editor {...props} current={null} ended={ended} refetch={null} />;
}

function Existing(props: CouponPageProps & { initial: CouponView; ended: boolean }) {
  const query = useCoupon(props.initial, !props.ended);
  if (signedOutError(query.error) && !props.ended) markSessionEnded();
  return (
    <Editor {...props} current={query.data ?? props.initial} refetch={() => query.refetch()} />
  );
}

interface Review {
  terms: CouponTermsInput;
  preview: CouponChangePreview | null;
  error: string | null;
}

function Editor({
  current,
  copied,
  view,
  ended,
  refetch,
}: CouponPageProps & {
  current: CouponView | null;
  ended: boolean;
  refetch: null | (() => Promise<{ data: CouponView | undefined }>);
}) {
  const id = useId();
  const shell = useStaffShell();
  const router = useRouter();
  const queryClient = useQueryClient();
  const online = useOnline();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Opened from its section link, Uses or History gives focus to the panel's heading, and Details
  // to the h1 (F11 2.1); the page mounts afresh for each view, so the link leaves the note.
  useEffect(() => {
    if (!arrivedAt(view)) return;
    if (view === 'details') headingRef.current?.focus();
    else document.querySelector<HTMLElement>('[data-panel-title]')?.focus();
  }, [view]);
  const conflictRef = useRef<HTMLDivElement>(null);
  const isNew = current === null;
  const canWrite = !shell.readOnly && (isNew || current.actions.save);
  // The values the form opened with; later answers are applied on purpose (save, discard).
  const [initialValues] = useState<CouponFormValues>(() =>
    current ? couponValuesFrom(current.terms, 'existing') : (copied?.values ?? EMPTY_COUPON),
  );
  const [saved, setSaved] = useState<CouponFormValues>(initialValues);
  const form = useForm({ defaultValues: initialValues });
  const values = useStore(form.store, (state) => state.values);
  const set = (patch: Partial<CouponFormValues>) =>
    form.reset({ ...form.state.values, ...patch }, { keepDefaultValues: true });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [formAlert, setFormAlert] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [campaignAlert, setCampaignAlert] = useState<{ campaignId: string; words: string } | null>(
    null,
  );
  const [codeNote, setCodeNote] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const stepUp = useStepUp();
  const key = useRef(newKey());
  const dirty = JSON.stringify(values) !== JSON.stringify(saved);
  // Words that still name the amount or minimum being changed are warned about (lead decision Q1).
  const staleWords = review && !isNew ? staleWordsWarning(saved, values) : null;

  useEffect(() => {
    if (current) noteServerNow(current.serverNow);
  }, [current]);

  useChannelEvent(ended || !current ? null : channels.coupons, 'coupons.changed', (event) => {
    // Her own change was drawn from its answer and is being read already (staff acceptance M1).
    if (event.id === current?.id && !isOwnEcho(event)) void refetch?.();
  });

  // A refused or spent Undo gives focus to the first action in its place ("Switch on").
  const actionsRef = useRef<HTMLDivElement>(null);
  const focusFirstAction = () => {
    const first = actionsRef.current?.querySelector<HTMLElement>('button');
    if (first) first.focus();
    else headingRef.current?.focus();
  };
  const actions = useCouponActions({
    // The answer is the coupon as its page shows it: drawn at once, then read again behind.
    onChanged: (result) => {
      if (result) queryClient.setQueryData(promotionKeys.coupon(result.coupon.id), result.coupon);
    },
    focusAfterUndo: () => headingRef.current?.focus(),
    focusAfterRefusal: () => focusFirstAction(),
    // Switch off or on confirmed: the h1 (the focus table, "Done"); the next Tab reaches the
    // header's actions, then the strip's Undo.
    focusAfterDone: () => headingRef.current?.focus(),
  });
  const ref: CouponRef | null = current
    ? {
        id: current.id,
        code: current.code,
        version: current.version,
        givesWords: current.description ?? current.code,
        campaigns: current.campaigns.map((campaign) => ({
          title: campaign.title,
          placementWords: campaign.placementWords,
        })),
      }
    : null;

  const focusField = (field: string) =>
    requestAnimationFrame(() => {
      const box = formRef.current?.querySelector<HTMLElement>(`[data-field="${field}"]`);
      const target =
        box?.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea') ?? box;
      target?.focus();
    });

  const showFields = (next: Record<string, string>) => {
    setFields(next);
    const first = couponProblemsOf(next)[0];
    if (first) focusField(first.field);
  };

  // Where focus goes as the review closes: the h1 after a save; nowhere when a refusal has sent it
  // to a field or the conflict; otherwise back to the button that opened it.
  const reviewCloseTo = useRef<'heading' | 'moved' | null>(null);

  const save = async (terms: CouponTermsInput) => {
    setPending(true);
    if (current) ownChangeSent(current.id);
    const outcome = current
      ? await callAction(() =>
          updateCouponAction({
            couponId: current.id,
            expectedVersion: current.version,
            idempotencyKey: key.current,
            terms,
            ...(stepUp.input ? { stepUp: stepUp.input } : {}),
          }),
        )
      : await callAction(() =>
          createCouponAction({
            idempotencyKey: key.current,
            terms,
            on: values.on,
            ...(stepUp.input ? { stepUp: stepUp.input } : {}),
          }),
        );
    if (current) ownChangeAnswered(current.id, outcome.ok);
    setPending(false);
    if (!outcome.ok) {
      const failure = outcome.error;
      if (stepUp.handle(failure)) return;
      reviewCloseTo.current = failure.code === 'STALE_VERSION' ? 'moved' : null;
      setReview(null);
      stepUp.reset();
      if (failure.code === 'STALE_VERSION') {
        setConflict(failure.message);
        requestAnimationFrame(() => conflictRef.current?.focus());
        return;
      }
      if (failure.fieldErrors && Object.keys(failure.fieldErrors).length > 0) {
        const next: Record<string, string> = {};
        for (const [field, messages] of Object.entries(failure.fieldErrors)) {
          if (messages[0]) next[couponFieldOf(field)] ??= messages[0];
        }
        reviewCloseTo.current = 'moved';
        showFields(next);
        return;
      }
      if (failure.code === 'CODE_TAKEN' || failure.code === 'CODE_RESERVED') {
        reviewCloseTo.current = 'moved';
        showFields({ code: failure.message });
        return;
      }
      if (failure.code === 'LIMIT_BELOW_USES') {
        reviewCloseTo.current = 'moved';
        showFields({ usageLimit: failure.message });
        return;
      }
      setFormAlert(failure.message);
      return;
    }
    reviewCloseTo.current = 'heading';
    setReview(null);
    stepUp.reset();
    key.current = newKey();
    const answer = outcome.data.coupon;
    const next = couponValuesFrom(answer.terms, 'existing');
    form.reset(next, { keepDefaultValues: true });
    setSaved(next);
    setFields({});
    setConflict(null);
    setCampaignAlert(outcome.data.campaignAlert);
    setCodeNote(outcome.data.codeNote);
    queryClient.setQueryData(['coupons', 'one', answer.id], answer);
    void queryClient.invalidateQueries({ queryKey: ['coupons'] });
    if (isNew) router.replace(couponHref(answer.id));
    else void refetch?.();
    headingRef.current?.focus();
    showBoardNotice(outcome.data.noticeWords);
  };

  const submit = async () => {
    if (pending || !canWrite) return;
    setFormAlert(null);
    if (!online) {
      setFormAlert("You're offline. Your changes stay on this page until you're back online.");
      return;
    }
    const checked = checkCoupon(values, { usedCount: current?.usedCount ?? 0 });
    if (!checked.ok) {
      showFields(checked.fields);
      return;
    }
    setFields({});
    // Edits to the description alone save straight away (lead decision).
    if (!isNew && onlyDescriptionChanged(values, saved)) {
      await save(checked.terms);
      return;
    }
    setReview({ terms: checked.terms, preview: null, error: null });
    const preview = await outcomeOf(
      readRoute<CouponChangePreview>(
        '/coupons/review',
        {
          ...(current ? { couponId: current.id, expectedVersion: current.version } : {}),
          terms: checked.terms,
        },
        { method: 'POST' },
      ),
    );
    setReview((open) =>
      open
        ? preview.ok
          ? { ...open, preview: preview.data }
          : { ...open, error: preview.error.message }
        : open,
    );
  };

  const suggest = async () => {
    setSuggesting(true);
    const outcome = await outcomeOf(readRoute<{ code: string }>('/coupons/suggestion'));
    setSuggesting(false);
    if (outcome.ok) set({ code: outcome.data.code, generated: true });
    else setFields({ ...fields, code: outcome.error.message });
  };

  const error = (field: string) =>
    fields[field] ? <FieldError id={`${id}-${field}-error`}>{fields[field]}</FieldError> : null;
  const describedBy = (field: string, ...more: string[]) =>
    [...more, fields[field] ? `${id}-${field}-error` : ''].filter(Boolean).join(' ') || undefined;
  const lockedCode = current?.locked.code ?? false;
  const lockedType = current?.locked.type ?? false;
  const readOnly = !canWrite;
  const problems = couponProblemsOf(fields);

  // ---------------------------------------------------------------- the editor

  const editor = (
    <form
      ref={formRef}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="space-y-6"
    >
      {problems.length > 0 ? (
        <FormAlert variant="error">
          <h2 className="text-body-4 font-semibold">
            {problems.length === 1
              ? 'Fix 1 thing to save'
              : `Fix ${problems.length} things to save`}
          </h2>
          <ul className="mt-1 space-y-1">
            {problems.map((item) => (
              <li key={item.field}>
                <a
                  href={`#${id}-${item.field}`}
                  className="underline underline-offset-4"
                  onClick={(event) => {
                    event.preventDefault();
                    focusField(item.field);
                  }}
                >
                  {item.label}: {item.words}
                </a>
              </li>
            ))}
          </ul>
        </FormAlert>
      ) : null}
      {formAlert ? <FormAlert variant="error">{formAlert}</FormAlert> : null}
      {conflict ? (
        <div ref={conflictRef} tabIndex={-1} className="outline-none">
          <FormAlert
            variant="error"
            action={
              <Button
                type="button"
                variant="ghost"
                size="touch"
                onClick={() => {
                  void (async () => {
                    const fresh = await refetch?.();
                    if (!fresh?.data) return;
                    const next = couponValuesFrom(fresh.data.terms, 'existing');
                    form.reset(next, { keepDefaultValues: true });
                    setSaved(next);
                    setConflict(null);
                  })();
                }}
              >
                Discard mine and load theirs
              </Button>
            }
          >
            {conflict}
          </FormAlert>
        </div>
      ) : null}
      {copied && isNew ? <FormAlert variant="info">{copied.words}</FormAlert> : null}

      <Section id={`${id}-s-code`} title="Code">
        {lockedCode && current ? (
          <Locked words={current.locked.words}>{current.code}</Locked>
        ) : (
          <div data-field="code">
            <label htmlFor={`${id}-code`} className={LABEL}>
              Code
            </label>
            <div className="mt-2 flex flex-wrap items-start gap-2">
              <Input
                id={`${id}-code`}
                value={values.code}
                maxLength={40}
                autoCapitalize="characters"
                spellCheck={false}
                aria-invalid={fields.code ? true : undefined}
                aria-describedby={describedBy('code', `${id}-code-hint`)}
                onChange={(event) => set({ code: event.target.value, generated: false })}
                className="h-12 max-w-xs flex-1 tracking-wider uppercase"
              />
              <Button
                type="button"
                variant="outline"
                size="touch"
                aria-describedby={`${id}-dice`}
                aria-disabled={suggesting || undefined}
                onClick={() => void suggest()}
              >
                <Dices className="size-4" aria-hidden />
                Make one up
              </Button>
              <span id={`${id}-dice`} className="sr-only">
                8 letters and digits, without 0, O, 1 or I.
              </span>
            </div>
            {normalisedWords(values.code) ? (
              <p className="mt-1 text-body-5 text-neutral-3">{normalisedWords(values.code)}</p>
            ) : null}
            <p id={`${id}-code-hint`} className={HINT}>
              Anyone with this code can use it. Use limits to control how far it goes.
            </p>
            {error('code')}
            {codeNote ? <p className="mt-1 text-body-5 text-neutral-1">{codeNote}</p> : null}
          </div>
        )}
        {guessable(values) && !lockedCode ? (
          <FormAlert variant="warning">
            Short codes are easy to guess or share. Add a per-customer limit, a total limit, or use
            a longer code.
          </FormAlert>
        ) : null}
      </Section>

      <Section id={`${id}-s-read`} title="What customers read">
        <div data-field="description">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={`${id}-description`} className={LABEL}>
              What customers read
            </label>
            <span
              className={cn(
                'text-caption tabular-nums',
                Array.from(values.description).length > COUPON_LIMITS.description
                  ? 'font-medium text-destructive'
                  : 'text-neutral-3',
              )}
            >
              {Array.from(values.description).length}/{COUPON_LIMITS.description}
            </span>
          </div>
          <Textarea
            id={`${id}-description`}
            rows={2}
            value={values.description}
            maxLength={COUPON_LIMITS.description + 40}
            aria-invalid={fields.description ? true : undefined}
            aria-describedby={describedBy('description', `${id}-description-hint`)}
            onChange={(event) => set({ description: event.target.value })}
            className="mt-2"
          />
          <p id={`${id}-description-hint`} className={HINT}>
            Shown in the cart and in the campaign code picker.
          </p>
          {error('description')}
        </div>
      </Section>

      <Section id={`${id}-s-discount`} title="Discount">
        {lockedType && current ? (
          <Locked words={null}>
            {values.kind === 'percent'
              ? '% off the food'
              : values.kind === 'amount'
                ? '$ off the food'
                : 'Free delivery'}
          </Locked>
        ) : (
          <fieldset>
            <legend className="sr-only">Discount type</legend>
            <div className="grid gap-3 md:grid-cols-3">
              {(
                [
                  ['percent', '% off the food', Percent],
                  ['amount', '$ off the food', DollarSign],
                  ['freeDelivery', 'Free delivery', Truck],
                ] as const
              ).map(([kind, label, Icon]) => (
                <label
                  key={kind}
                  className="flex min-h-20 cursor-pointer items-center gap-3 rounded-xl border border-neutral-5 p-4 has-[:checked]:border-2 has-[:checked]:border-brand-strong has-[:checked]:bg-brand-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid"
                >
                  <input
                    type="radio"
                    name={`${id}-kind`}
                    className="sr-only"
                    checked={values.kind === kind}
                    onChange={() => set({ kind })}
                  />
                  <Icon className="size-5 text-neutral-3" aria-hidden />
                  <span className="text-body-4 font-semibold text-neutral-1">{label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {values.kind === 'percent' ? (
          <div className="grid gap-4 md:grid-cols-2">
            <div data-field="percent">
              <label htmlFor={`${id}-percent`} className={LABEL}>
                Percent off
              </label>
              <div className="relative mt-2 max-w-40">
                <Input
                  id={`${id}-percent`}
                  inputMode="numeric"
                  value={values.percent}
                  aria-invalid={fields.percent ? true : undefined}
                  aria-describedby={describedBy('percent')}
                  onChange={(event) => set({ percent: event.target.value })}
                  className="h-12 pr-8 tabular-nums"
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-body-4 text-neutral-3"
                >
                  %
                </span>
              </div>
              {error('percent')}
            </div>
            <div data-field="upTo">
              <label htmlFor={`${id}-upTo`} className={LABEL}>
                Up to
              </label>
              <MoneyInput
                id={`${id}-upTo`}
                value={values.upTo}
                invalid={Boolean(fields.upTo)}
                describedBy={describedBy('upTo', `${id}-upTo-hint`)}
                readOnly={false}
                onChange={(upTo) => set({ upTo })}
              />
              <p id={`${id}-upTo-hint`} className={HINT}>
                Required at 50% or more.
              </p>
              {error('upTo')}
            </div>
          </div>
        ) : values.kind === 'amount' ? (
          <div data-field="amount">
            <label htmlFor={`${id}-amount`} className={LABEL}>
              Amount off
            </label>
            <MoneyInput
              id={`${id}-amount`}
              value={values.amount}
              invalid={Boolean(fields.amount)}
              describedBy={describedBy('amount')}
              readOnly={false}
              onChange={(amount) => set({ amount })}
            />
            {error('amount')}
          </div>
        ) : (
          <p className="text-body-5 text-neutral-1">
            The customer&apos;s delivery fee is waived. Your courier is still paid in full.
          </p>
        )}
      </Section>

      <Section id={`${id}-s-dishes`} title="Dishes it covers">
        <fieldset data-field="cuisines" aria-describedby={describedBy('cuisines')}>
          <legend className="sr-only">Dishes it covers</legend>
          <label className={RADIO_ROW}>
            <input
              type="radio"
              name={`${id}-cuisines`}
              className={RADIO}
              checked={values.cuisineMode === 'every'}
              onChange={() => set({ cuisineMode: 'every' })}
            />
            Every dish
          </label>
          <label className={RADIO_ROW}>
            <input
              type="radio"
              name={`${id}-cuisines`}
              className={RADIO}
              checked={values.cuisineMode === 'chosen'}
              onChange={() => set({ cuisineMode: 'chosen' })}
            />
            Chosen cuisines
          </label>
          {values.cuisineMode === 'chosen' ? (
            <div className="pl-8">
              {(['KOREAN', 'THAI', 'VIETNAMESE'] as const).map((cuisine) => (
                <label key={cuisine} className={RADIO_ROW}>
                  <input
                    type="checkbox"
                    className={RADIO}
                    checked={values.cuisines.includes(cuisine)}
                    onChange={(event) =>
                      set({
                        cuisines: event.target.checked
                          ? [...values.cuisines, cuisine]
                          : values.cuisines.filter((item) => item !== cuisine),
                      })
                    }
                  />
                  {cuisine.charAt(0) + cuisine.slice(1).toLowerCase()}
                </label>
              ))}
            </div>
          ) : null}
          {error('cuisines')}
        </fieldset>
      </Section>

      <Section id={`${id}-s-minimum`} title="Minimum order">
        <div data-field="minimum">
          <label htmlFor={`${id}-minimum`} className={LABEL}>
            Minimum order
          </label>
          <MoneyInput
            id={`${id}-minimum`}
            value={values.minimum}
            invalid={Boolean(fields.minimum)}
            describedBy={describedBy('minimum', `${id}-minimum-hint`)}
            readOnly={false}
            onChange={(minimum) => set({ minimum })}
          />
          <p id={`${id}-minimum-hint`} className={HINT}>
            The food subtotal of covered dishes, before tax, delivery and tip. $0 for none.
          </p>
          {error('minimum')}
        </div>
      </Section>

      <Section id={`${id}-s-who`} title="Who can use it">
        <fieldset>
          <legend className="sr-only">Who can use it</legend>
          <label className={RADIO_ROW}>
            <input
              type="radio"
              name={`${id}-who`}
              className={RADIO}
              checked={values.who === 'everyone'}
              onChange={() => set({ who: 'everyone' })}
            />
            Everyone
          </label>
          <label className={RADIO_ROW}>
            <input
              type="radio"
              name={`${id}-who`}
              className={RADIO}
              checked={values.who === 'firstOrder'}
              aria-describedby={`${id}-first-line`}
              onChange={() => set({ who: 'firstOrder', perUserLimit: '1' })}
            />
            First order only
          </label>
          <p id={`${id}-first-line`} className="pl-8 text-body-5 text-neutral-3">
            Customers sign in, and it works only if they&apos;ve never ordered with us. Cancelled
            and unpaid orders don&apos;t count.
          </p>
        </fieldset>
      </Section>

      <Section id={`${id}-s-limits`} title="Limits">
        <div className="grid gap-4 md:grid-cols-2">
          <div data-field="usageLimit">
            <label htmlFor={`${id}-usage`} className={LABEL}>
              Uses in total
            </label>
            <Input
              id={`${id}-usage`}
              inputMode="numeric"
              value={values.usageLimit}
              aria-invalid={fields.usageLimit ? true : undefined}
              aria-describedby={describedBy('usageLimit', `${id}-usage-hint`)}
              onChange={(event) => set({ usageLimit: event.target.value })}
              className="mt-2 h-12 max-w-40 tabular-nums"
            />
            <p id={`${id}-usage-hint`} className={HINT}>
              Leave empty for no limit.
            </p>
            {error('usageLimit')}
          </div>
          <div data-field="perUserLimit">
            <label htmlFor={`${id}-per`} className={LABEL}>
              Uses per customer
            </label>
            {values.who === 'firstOrder' ? (
              <p className="mt-2 flex items-center gap-2 text-body-4 text-neutral-1">
                <Lock className="size-3.5 text-neutral-3" aria-hidden />1 · Set to 1 by First order
                only.
              </p>
            ) : (
              <>
                <Input
                  id={`${id}-per`}
                  inputMode="numeric"
                  value={values.perUserLimit}
                  aria-invalid={fields.perUserLimit ? true : undefined}
                  aria-describedby={describedBy('perUserLimit', `${id}-per-hint`)}
                  onChange={(event) => set({ perUserLimit: event.target.value })}
                  className="mt-2 h-12 max-w-40 tabular-nums"
                />
                <p id={`${id}-per-hint`} className={HINT}>
                  Any number needs the customer signed in.
                </p>
              </>
            )}
            {error('perUserLimit')}
          </div>
        </div>
      </Section>

      <Section id={`${id}-s-dates`} title="Dates">
        <p className="text-body-5 text-neutral-3">Times are Boston time.</p>
        <fieldset data-field="starts">
          <legend className={LABEL}>Starts</legend>
          {values.startKind === 'keep' && current ? (
            <p className="mt-2 flex items-center gap-2 text-body-4 text-neutral-1">
              <Lock className="size-4 text-neutral-3" aria-hidden />
              {wallWords(current.terms.starts, current.timeZone)}
            </p>
          ) : (
            <>
              {(['now', 'at'] as const).map((kind) => (
                <label key={kind} className={RADIO_ROW}>
                  <input
                    type="radio"
                    name={`${id}-starts`}
                    className={RADIO}
                    checked={values.startKind === kind}
                    onChange={() => set({ startKind: kind })}
                  />
                  {kind === 'now' ? 'Now' : 'At a date and time'}
                </label>
              ))}
              {values.startKind === 'at' ? (
                <div className="mt-2 grid max-w-md grid-cols-2 gap-3">
                  <DateField
                    id={`${id}-sd`}
                    label="Start date (Boston time)"
                    type="date"
                    value={values.startDate}
                    onChange={(startDate) => set({ startDate })}
                  />
                  <DateField
                    id={`${id}-st`}
                    label="Start time (Boston time)"
                    type="time"
                    value={values.startTime}
                    onChange={(startTime) => set({ startTime })}
                  />
                </div>
              ) : null}
            </>
          )}
          {error('starts')}
        </fieldset>
        <fieldset data-field="ends">
          <legend className={LABEL}>Ends</legend>
          {(['none', 'at'] as const).map((kind) => (
            <label key={kind} className={RADIO_ROW}>
              <input
                type="radio"
                name={`${id}-ends`}
                className={RADIO}
                checked={values.endKind === kind}
                onChange={() => set({ endKind: kind })}
              />
              {kind === 'none' ? 'No end' : 'At a date and time'}
            </label>
          ))}
          {values.endKind === 'at' ? (
            <div className="mt-2 grid max-w-md grid-cols-2 gap-3">
              <DateField
                id={`${id}-ed`}
                label="End date (Boston time)"
                type="date"
                value={values.endDate}
                onChange={(endDate) => set({ endDate })}
              />
              <DateField
                id={`${id}-et`}
                label="End time (Boston time)"
                type="time"
                value={values.endTime}
                onChange={(endTime) => set({ endTime })}
              />
            </div>
          ) : null}
          {values.endKind === 'at' && values.endTime === '00:00' && values.endDate ? (
            <p className={HINT}>
              The last day is{' '}
              {new Intl.DateTimeFormat('en-US', {
                timeZone: 'UTC',
                weekday: 'short',
                month: 'short',
                day: 'numeric',
              }).format(new Date(Date.parse(`${values.endDate}T12:00:00Z`) - 86_400_000))}
              .
            </p>
          ) : null}
          {error('ends')}
        </fieldset>
      </Section>

      {isNew ? (
        <Section id={`${id}-s-status`} title="Status">
          <fieldset>
            <legend className="sr-only">Status</legend>
            {([true, false] as const).map((on) => (
              <label key={String(on)} className={RADIO_ROW}>
                <input
                  type="radio"
                  name={`${id}-on`}
                  className={RADIO}
                  checked={values.on === on}
                  onChange={() => set({ on })}
                />
                {on ? 'On' : 'Off'}
              </label>
            ))}
          </fieldset>
        </Section>
      ) : null}
    </form>
  );

  // ---------------------------------------------------------------- header

  const demo = shell.readOnly;
  const admin = shell.user.role === 'admin';
  const a = current?.actions;
  const demoProps = demo ? { 'aria-disabled': true, 'aria-describedby': `${id}-demo` } : {};
  const headerActions =
    current && ref && admin ? (
      <div
        ref={actionsRef}
        className="flex flex-col gap-2 md:flex-row md:flex-wrap xl:flex-nowrap xl:justify-end"
      >
        {a?.switchOn || (demo && current.status === 'off') ? (
          <Button
            type="button"
            size="kitchen"
            className={READ_ONLY_LOOK.filled}
            {...demoProps}
            onClick={(event) => !demo && actions.openSwitch(ref, true, event.currentTarget)}
          >
            <Power className="size-5" aria-hidden />
            Switch on
          </Button>
        ) : null}
        {a?.duplicate || demo ? (
          <Button
            type="button"
            variant={
              current.status === 'ended' || current.status === 'used-up' ? 'default' : 'outline'
            }
            size="kitchen"
            className={
              current.status === 'ended' || current.status === 'used-up'
                ? READ_ONLY_LOOK.filled
                : READ_ONLY_LOOK.outline
            }
            {...demoProps}
            onClick={() => !demo && actions.duplicate(current.id)}
          >
            <Copy className="size-5" aria-hidden />
            Duplicate
          </Button>
        ) : null}
        {a?.switchOff || (demo && (current.status === 'on' || current.status === 'scheduled')) ? (
          <Button
            type="button"
            variant="outline"
            size="kitchen"
            className={READ_ONLY_LOOK.destructive}
            {...demoProps}
            onClick={(event) => !demo && actions.openSwitch(ref, false, event.currentTarget)}
          >
            <PowerOff className="size-5" aria-hidden />
            Switch off
          </Button>
        ) : null}
        {a?.delete ? (
          <Button
            type="button"
            variant="outline"
            size="kitchen"
            className={READ_ONLY_LOOK.destructive}
            {...demoProps}
            onClick={(event) => !demo && actions.openDelete(ref, event.currentTarget)}
          >
            <Trash2 className="size-5" aria-hidden />
            Delete
          </Button>
        ) : null}
        {demo ? (
          <p id={`${id}-demo`} className="text-body-5 text-neutral-3 xl:self-center">
            Read-only in the demo
          </p>
        ) : null}
      </div>
    ) : current?.readOnlyWords && !demo ? (
      <p className="flex items-start gap-2 text-body-5 text-neutral-3 xl:max-w-sm">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        {current.readOnlyWords}
      </p>
    ) : null;

  const sections = current ? (
    <nav
      aria-label="Coupon sections"
      className="mt-6 flex gap-1 overflow-x-auto border-b border-neutral-6"
    >
      {(['details', 'uses', 'history'] as const).map((section) => {
        const isCurrent = section === view;
        return (
          <Link
            key={section}
            href={couponHref(current.id, section)}
            scroll={false}
            prefetch={false}
            aria-current={isCurrent ? 'page' : undefined}
            onClick={() => {
              if (!isCurrent) arriveAt(section);
            }}
            className={cn(
              'relative inline-flex h-12 shrink-0 items-center px-3 text-body-5 font-medium text-neutral-3 hover:text-neutral-1 focus-visible:-outline-offset-2',
              isCurrent &&
                'text-neutral-1 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand-strong',
            )}
          >
            {section === 'details' ? 'Details' : section === 'uses' ? 'Uses' : 'History'}
          </Link>
        );
      })}
    </nav>
  ) : null;

  const preview = review?.preview;
  return (
    <AdminPage title="Coupons" titleAs="p">
      <div className="mx-auto w-full max-w-[1440px] px-4 pb-28 lg:px-6">
        <div className="pt-6">
          <Button asChild variant="ghost" size="touch" className="-ml-3 text-neutral-1">
            <Link href={backHref()}>
              <ArrowLeft className="size-5" aria-hidden />
              Back to coupons
            </Link>
          </Button>
        </div>
        <header className="mt-4 flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="font-heading text-title-1 tracking-wide text-neutral-2 outline-none [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid xl:text-h4"
              >
                {current?.code ?? 'New coupon'}
              </h1>
              {current ? (
                <CouponStatus status={current.status} words={current.statusWords} />
              ) : null}
              {current?.firstOrderOnly ? <FirstOrderOnlyChip /> : null}
            </div>
            {current?.description ? (
              <p className="mt-2 text-body-4 text-neutral-1">{current.description}</p>
            ) : null}
            {current ? (
              <p className="mt-1 text-body-5 text-neutral-3">{current.headerWords}</p>
            ) : null}
            {current?.endedWords ? (
              <p className="mt-2 text-body-5 text-neutral-1">{current.endedWords}</p>
            ) : null}
          </div>
          {headerActions}
        </header>
        {current && ref ? (
          <UndoStrip
            undo={current.undo}
            words="Switched off just now."
            buttonLabel="Undo switch-off"
            onUndo={(eventId) => actions.undo(ref, eventId)}
            onGone={focusFirstAction}
          />
        ) : null}
        {campaignAlert ? (
          <FormAlert
            variant="info"
            className="mt-4"
            action={
              <>
                <Button asChild variant="outline" size="touch" className="bg-white">
                  <Link href={campaignHref(campaignAlert.campaignId)}>Open campaign</Link>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="touch"
                  onClick={() => setCampaignAlert(null)}
                >
                  Dismiss
                </Button>
              </>
            }
          >
            {campaignAlert.words}
          </FormAlert>
        ) : null}
        {sections}
        <div className="mt-6">
          {view === 'uses' && current ? (
            <CouponUses couponId={current.id} enabled={!ended} />
          ) : view === 'history' && current ? (
            <CouponHistory couponId={current.id} enabled={!ended} />
          ) : readOnly && current ? (
            <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_400px]">
              <ReadOnlyTerms coupon={current} />
              <CustomerSees couponId={current.id} values={values} enabled={!ended} />
            </div>
          ) : (
            <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_400px]">
              {editor}
              <div className="xl:sticky xl:top-[4.5rem]">
                <CustomerSees couponId={current?.id ?? null} values={values} enabled={!ended} />
              </div>
            </div>
          )}
        </div>
        {canWrite && view === 'details' ? (
          <div className="sticky bottom-0 z-20 -mx-4 mt-8 flex flex-wrap items-center gap-3 border-t border-neutral-6 bg-white px-4 py-3 shadow-raised lg:-mx-6 lg:px-6">
            <p className="hidden text-body-5 text-neutral-3 md:block">
              {dirty ? 'Unsaved changes' : current ? `All changes saved · v${current.version}` : ''}
            </p>
            <div
              className={cn(
                'ml-auto grid w-full gap-2 md:flex md:w-auto',
                isNew ? 'grid-cols-2' : 'grid-cols-1',
              )}
            >
              {isNew ? (
                <Button asChild variant="outline" size="kitchen">
                  <Link href={COUPONS_PATH}>Cancel</Link>
                </Button>
              ) : null}
              <SubmitButton
                type="button"
                size="kitchen"
                pending={pending && !review}
                pendingLabel="Saving…"
                blocked={!isNew && !dirty}
                aria-describedby={!isNew && !dirty ? `${id}-nothing` : undefined}
                onClick={() => void submit()}
              >
                {isNew ? 'Create coupon' : 'Save changes'}
              </SubmitButton>
            </div>
            {!isNew && !dirty ? (
              <p id={`${id}-nothing`} className="w-full text-body-5 text-neutral-3 md:w-auto">
                No changes to save.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      {review ? (
        <ActionDialog
          open
          size="wide"
          title={
            isNew ? `Create ${review.terms.code.value}?` : `Save changes to ${current?.code ?? ''}?`
          }
          pending={pending}
          safeLabel="Keep editing"
          actionLabel={isNew ? 'Create coupon' : 'Save changes'}
          pendingLabel={isNew ? 'Creating…' : 'Saving…'}
          blocked={!preview && !review.error}
          onClose={() => {
            reviewCloseTo.current = null;
            setReview(null);
            stepUp.reset();
          }}
          onCloseFocus={() => {
            const to = reviewCloseTo.current;
            reviewCloseTo.current = null;
            if (to === 'heading') headingRef.current?.focus();
            return to !== null;
          }}
          onSubmit={() => void save(review.terms)}
        >
          {review.error ? <FormAlert variant="error">{review.error}</FormAlert> : null}
          {!preview && !review.error ? (
            <p className="text-body-5 text-neutral-3">Checking for changes…</p>
          ) : preview ? (
            <>
              <div>
                <h3 className="text-body-4 font-semibold text-neutral-1">What changes</h3>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-body-4">
                  {preview.changes.map((change) => (
                    <div key={change.label} className="contents">
                      <dt className="text-neutral-3">{change.label}</dt>
                      <dd className="text-neutral-1 [overflow-wrap:anywhere]">
                        {change.from ? `${change.from} → ${change.to}` : change.to}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
              {preview.effects.length > 0 || staleWords ? (
                <div>
                  <h3 className="text-body-4 font-semibold text-neutral-1">What happens</h3>
                  <div className="mt-2">
                    {/* The effects name the campaigns showing the code already (S3); words that
                        still name an old value are warned about, not refused (lead decision Q1). */}
                    <OutcomeBox lines={[...preview.effects, ...(staleWords ? [staleWords] : [])]} />
                  </div>
                </div>
              ) : null}
              {preview.stepUpRequired || stepUp.shown ? <StepUpPrompt stepUp={stepUp} /> : null}
            </>
          ) : null}
        </ActionDialog>
      ) : null}
      {actions.dialogs}
    </AdminPage>
  );
}

/** The code field asked for in the review when the change gives more away. */
function StepUpPrompt({ stepUp }: { stepUp: ReturnType<typeof useStepUp> }) {
  const shown = stepUp.shown;
  const { handle } = stepUp;
  useEffect(() => {
    if (!shown) handle({ code: 'STEP_UP_REQUIRED', message: '' });
  }, [shown, handle]);
  return stepUp.field;
}

function DateField({
  id,
  label,
  type,
  value,
  onChange,
}: {
  id: string;
  label: string;
  type: 'date' | 'time';
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-body-5 font-medium text-neutral-2">
        {label}
      </label>
      <Input
        id={id}
        type={type}
        step={type === 'time' ? 60 : undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1.5 h-12"
      />
    </div>
  );
}
