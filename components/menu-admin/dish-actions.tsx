'use client';

import { useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { Cuisine } from '@/server/db/enums';
import {
  changeDishPriceAction,
  deleteDishAction,
  duplicateDishAction,
  hideDishAction,
  putDishBackAction,
  putDishOnMenuAction,
  setDishSoldOutAction,
  undoDishAction,
} from '@/server/modules/dishes/actions';
import type {
  DishChange,
  DishImpact,
  DishRow,
  DishState,
  DishUndo,
} from '@/server/modules/dishes/schema';
import { DISH_LIMITS } from '@/server/modules/dishes/schema';
import { codePoints } from '@/server/modules/promotions/text-input';
import {
  dismissAfterFocus,
  dismissBoardNotice,
  noticeHasFocus,
  showBoardNotice,
} from '@/components/admin/board-notices';
import { focusListTabOnArrival } from '@/components/admin/list-kit';
import { ActionDialog, focusIfShown } from '@/components/board/dialogs/action-dialog';
import { OutcomeBox } from '@/components/board/dialogs/dialog-fields';
import { type StepUpMethod, StepUpField } from '@/components/board/dialogs/step-up-field';
import { FormAlert } from '@/components/forms/form-alert';
import { undoDeadline, undoDeadlineFrom } from '@/components/promotions/server-time';
import { Input } from '@/components/promotions/fields';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { type ActionFailure, callAction } from '@/lib/action-result';
import { failureWords, parsePriceCents, priceFieldText } from '@/lib/admin/menu-text';
import { dishHref, MENU_PATH } from '@/lib/admin/menu-url';
import { announce } from '@/lib/announce';
import { CUISINE_LABELS, formatPrice } from '@/lib/format';
import { isSitePath } from '@/lib/navigation';
import { menuKeys, readImpact } from './queries';

/*
 * Put on, hide, put back, delete, change price and mark sold out (F12.5 design 4), with the
 * 10-second Undo. Each dialog reads what the change does first (`dishImpact`) and shows the
 * server's lines as they are; a refusal is read before any button that would fail. The screen
 * applies an answer first (`onChanged`), then the notice.
 */

export interface DishRef {
  id: string;
  title: string;
  slug: string;
  cuisine: Cuisine;
  state: DishState;
  version: number;
  priceCents: number;
  soldOut: boolean;
}

export type DishDialogKind = 'put-on' | 'hide' | 'put-back' | 'delete' | 'price' | 'sold-out';

export interface DishChanged {
  dishId: string;
  row: DishRow | null;
  undo: DishUndo | null;
}

const newKey = () => crypto.randomUUID();

const refusalText = (failure: ActionFailure) => failureWords(failure, failure.message);

const andList = (items: readonly string[]) =>
  new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' }).format(items);

/** Settles once the answer applied just before has drawn, so focus follows what's shown. */
const drawn = () =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 100);
    requestAnimationFrame(() =>
      setTimeout(() => {
        clearTimeout(timer);
        resolve();
      }, 0),
    );
  });

// ------------------------------------------------------------------ what a change does

type ImpactState =
  | { kind: 'loading' }
  | { kind: 'ready'; impact: DishImpact }
  | { kind: 'failed'; text: string };

/** The changes a dialog asks about before it opens; the price dialog reads its own. */
type DialogChange = Extract<DishChange, { kind: 'put-on' | 'hide' | 'put-back' | 'delete' }>;

/** The impact read for a dialog: "Checking what this changes…" after 150 ms. */
function useImpact(dishId: string, kind: DialogChange['kind']) {
  const [state, setState] = useState<ImpactState>({ kind: 'loading' });
  const [slow, setSlow] = useState(false);
  // Another dish or change starts from "loading" again.
  const readKey = `${dishId}:${kind}`;
  const [lastReadKey, setLastReadKey] = useState(readKey);
  if (readKey !== lastReadKey) {
    setLastReadKey(readKey);
    setState({ kind: 'loading' });
    setSlow(false);
  }
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => setSlow(true), 150);
    const read = async () => {
      const outcome = await readImpact(dishId, { kind });
      if (!live) return;
      clearTimeout(timer);
      setState(
        outcome.ok
          ? { kind: 'ready', impact: outcome.data }
          : { kind: 'failed', text: refusalText(outcome.error) },
      );
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [dishId, kind]);
  return {
    state,
    slow,
    replace: (impact: DishImpact) => setState({ kind: 'ready', impact }),
  };
}

function ImpactLoading({ slow }: { slow: boolean }) {
  return (
    <div aria-busy className="space-y-2">
      {slow ? <p className="text-body-5 text-neutral-3">Checking what this changes…</p> : null}
      {[0, 1, 2].map((line) => (
        <div
          key={line}
          aria-hidden
          className="h-4 rounded bg-neutral-7 motion-safe:animate-skeleton"
          style={{ width: `${90 - line * 15}%` }}
        />
      ))}
    </div>
  );
}

/** The server's lines: info in the "What happens" box, warnings under it (never blocking). */
function ImpactLines({ impact }: { impact: DishImpact }) {
  const info = impact.lines.filter((line) => line.tone === 'info');
  const warnings = impact.lines.filter((line) => line.tone === 'warning');
  const links = impact.lines.flatMap((line) => (line.link ? [line.link] : []));
  return (
    <div className="space-y-3">
      {info.length > 0 ? (
        <div>
          <h3 className="mb-2 text-body-5 font-semibold text-neutral-1">What happens</h3>
          <OutcomeBox lines={info.map((line) => line.words)} />
        </div>
      ) : null}
      {impact.openCarts ? (
        <p className="text-body-5 text-neutral-1">{impact.openCarts.words}</p>
      ) : null}
      {warnings.length > 0 ? (
        <ul className="space-y-1.5">
          {warnings.map((line) => (
            <li key={line.words} className="flex gap-2 text-body-5 text-neutral-1">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-strong" aria-hidden />
              {line.words}
            </li>
          ))}
        </ul>
      ) : null}
      {links.length > 0 ? (
        <ul className="flex flex-wrap gap-x-4">
          {links.map((link) =>
            isSitePath(link.href) ? (
              <li key={link.href}>
                <Link
                  href={link.href}
                  target="_blank"
                  className="inline-flex min-h-11 items-center text-body-5 font-medium text-neutral-1 underline underline-offset-4"
                >
                  {link.words}
                  <span className="sr-only"> (opens in a new tab)</span>
                </Link>
              </li>
            ) : null,
          )}
        </ul>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ the dialogs

interface DialogProps {
  dish: DishRef;
  /** The editor holds unsaved changes (hide says they stay). */
  dirty: boolean;
  /** On the dish's own page: "Open Japchae" isn't offered. */
  onPage: boolean;
  onClose: (opts?: { done: boolean }) => void;
  onDone: (result: {
    row: DishRow | null;
    undo: DishUndo | null;
    notice: string;
    sentAt: number;
  }) => void;
  onDeleted: (notice: string) => void;
  /** "Hide Bulgogi instead" from a refused delete. */
  onSwitch: (kind: DishDialogKind) => void;
  onCloseFocus: () => boolean;
}

/** A dialog that only closes, with the refusal in its own words. */
function RefusalDialog({
  title,
  text,
  onClose,
  onCloseFocus,
  children,
}: {
  title: string;
  text: string;
  onClose: () => void;
  onCloseFocus: () => boolean;
  children?: ReactNode;
}) {
  return (
    <ActionDialog
      open
      title={title}
      pending={false}
      closeOnly
      safeLabel="Close"
      actionLabel="Close"
      pendingLabel="Close"
      onClose={onClose}
      onCloseFocus={onCloseFocus}
      onSubmit={onClose}
    >
      <p className="text-body-4 text-neutral-1">{text}</p>
      {children}
    </ActionDialog>
  );
}

function PutOnDialog({ dish, onPage, onClose, onDone, onCloseFocus }: DialogProps) {
  const { state, slow } = useImpact(dish.id, 'put-on');
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<{ text: string; missing: string[] } | null>(null);
  const impact = state.kind === 'ready' ? state.impact : null;
  const notReady =
    refusal ??
    (impact?.refusal
      ? {
          text: impact.refusal.words,
          missing: (impact.refusal.missing ?? []).map((item) => item.words),
        }
      : null);
  if (notReady) {
    return (
      <RefusalDialog
        title={`${dish.title} isn't ready for the menu`}
        text={notReady.text}
        onClose={() => onClose()}
        onCloseFocus={onCloseFocus}
      >
        {notReady.missing.length > 0 ? <OutcomeBox lines={notReady.missing} /> : null}
        {onPage ? null : (
          <Button asChild size="kitchen">
            <Link href={dishHref(dish.id)}>Open {dish.title}</Link>
          </Button>
        )}
      </RefusalDialog>
    );
  }
  const submit = async () => {
    if (pending) return;
    setPending(true);
    const sentAt = Date.now();
    const outcome = await callAction(() =>
      putDishOnMenuAction({ dishId: dish.id, idempotencyKey: newKey() }),
    );
    setPending(false);
    if (!outcome.ok) {
      const missing = outcome.error.details?.missing;
      setRefusal({
        text: refusalText(outcome.error),
        missing: Array.isArray(missing)
          ? missing.flatMap((item: unknown) =>
              item && typeof item === 'object' && 'words' in item && typeof item.words === 'string'
                ? [item.words]
                : [],
            )
          : [],
      });
      return;
    }
    onDone({ row: outcome.data.row, undo: outcome.data.undo, notice: outcome.data.notice, sentAt });
  };
  return (
    <ActionDialog
      open
      title={`Put ${dish.title} on the menu?`}
      pending={pending}
      blocked={state.kind !== 'ready'}
      safeLabel="Keep it as a draft"
      actionLabel="Put it on the menu"
      pendingLabel="Putting it on…"
      onClose={() => onClose()}
      onCloseFocus={onCloseFocus}
      onSubmit={() => void submit()}
    >
      <p className="text-body-4 text-neutral-1">
        It shows on the {CUISINE_LABELS[dish.cuisine]} tab, in search and on Home at the next page
        load.
      </p>
      {state.kind === 'loading' ? <ImpactLoading slow={slow} /> : null}
      {state.kind === 'failed' ? <FormAlert variant="error">{state.text}</FormAlert> : null}
      {impact ? <ImpactLines impact={impact} /> : null}
    </ActionDialog>
  );
}

function HideDialog({ dish, dirty, onClose, onDone, onCloseFocus }: DialogProps) {
  const id = useId();
  const { state, slow, replace } = useImpact(dish.id, 'hide');
  const [pending, setPending] = useState(false);
  const [reason, setReason] = useState('');
  const [kitchen, setKitchen] = useState<'yes' | 'no' | null>(null);
  const [kitchenError, setKitchenError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [changedNote, setChangedNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const questionRef = useRef<HTMLFieldSetElement>(null);
  const impact = state.kind === 'ready' ? state.impact : null;
  const unpaid = impact?.unpaidOrders ?? [];
  const numbers = andList(unpaid.map((order) => order.number));
  if (refusal || impact?.refusal) {
    return (
      <RefusalDialog
        title={`${dish.title} can't be hidden`}
        text={refusal ?? impact?.refusal?.words ?? ''}
        onClose={() => onClose()}
        onCloseFocus={onCloseFocus}
      />
    );
  }
  const submit = async () => {
    if (pending || !impact) return;
    if (unpaid.length > 0 && kitchen === null) {
      setKitchenError('Choose whether the kitchen can still make these orders.');
      requestAnimationFrame(() => questionRef.current?.querySelector('input')?.focus());
      return;
    }
    if (codePoints(reason.trim()) > DISH_LIMITS.hideReasonMax) {
      setReasonError('Keep the reason to 200 characters.');
      return;
    }
    setPending(true);
    const sentAt = Date.now();
    const outcome = await callAction(() =>
      hideDishAction({
        dishId: dish.id,
        reason: reason.trim() || null,
        kitchenCanMake: unpaid.length > 0 ? kitchen === 'yes' : null,
        expectedUnpaidOrderIds: unpaid.map((order) => order.id),
        idempotencyKey: newKey(),
      }),
    );
    setPending(false);
    if (!outcome.ok) {
      const failure = outcome.error;
      const fresh = failure.details?.impact;
      if (
        (failure.code === 'IMPACT_CHANGED' || failure.code === 'KITCHEN_ANSWER_NEEDED') &&
        fresh &&
        typeof fresh === 'object'
      ) {
        // The answer names the orders as they are now (design 4.3).
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        replace(fresh as DishImpact);
        setKitchen(null);
        setChangedNote(failure.code === 'IMPACT_CHANGED' ? refusalText(failure) : null);
        if (failure.code === 'KITCHEN_ANSWER_NEEDED') setKitchenError(refusalText(failure));
        announce(refusalText(failure));
        requestAnimationFrame(() => questionRef.current?.querySelector('input')?.focus());
        return;
      }
      if (failure.fieldErrors?.reason?.[0]) {
        setReasonError(failure.fieldErrors.reason[0]);
        return;
      }
      setRefusal(refusalText(failure));
      return;
    }
    onDone({ row: outcome.data.row, undo: outcome.data.undo, notice: outcome.data.notice, sentAt });
  };
  return (
    <ActionDialog
      open
      title={`Hide ${dish.title}?`}
      pending={pending}
      blocked={state.kind !== 'ready'}
      safeLabel="Keep it on the menu"
      actionLabel={
        kitchen === 'no' && unpaid.length > 0
          ? `Hide ${dish.title} and cancel ${unpaid.length === 1 ? '1 order' : `${unpaid.length} orders`}`
          : `Hide ${dish.title}`
      }
      pendingLabel="Hiding…"
      danger
      onClose={() => onClose()}
      onCloseFocus={onCloseFocus}
      onSubmit={() => void submit()}
    >
      <p className="text-body-4 text-neutral-1">
        It leaves the menu, search and Home at the next page load. Its orders, ratings, favorites,
        photos and address are kept for when you put it back.
      </p>
      {changedNote ? <FormAlert variant="info">{changedNote}</FormAlert> : null}
      {state.kind === 'loading' ? <ImpactLoading slow={slow} /> : null}
      {state.kind === 'failed' ? <FormAlert variant="error">{state.text}</FormAlert> : null}
      {impact ? <ImpactLines impact={impact} /> : null}
      {unpaid.length > 0 ? (
        <fieldset
          ref={questionRef}
          aria-describedby={kitchenError ? `${id}-kitchen-error` : undefined}
        >
          <legend className="text-body-4 font-semibold text-neutral-1">
            Can the kitchen still make {dish.title} for the{' '}
            {unpaid.length === 1 ? 'order' : `${unpaid.length} orders`} waiting for card payment (
            {numbers})?
          </legend>
          <div className="mt-2 space-y-1">
            {(
              [
                {
                  value: 'yes',
                  label: 'Yes, let them go through',
                  hint: "If they're paid in time, they reach the board as usual. One paid late is refunded.",
                },
                {
                  value: 'no',
                  label: 'No, cancel them now',
                  hint: `${numbers} ${unpaid.length === 1 ? 'is' : 'are'} cancelled at once. Nothing is charged, and each customer reads that ${dish.title} is no longer on our menu.`,
                },
              ] as const
            ).map((choice) => (
              // oxlint-disable-next-line jsx-a11y/label-has-associated-control -- the label wraps its radio and words
              <label key={choice.value} className="flex min-h-12 items-start gap-3 py-2">
                <input
                  type="radio"
                  name={`${id}-kitchen`}
                  value={choice.value}
                  checked={kitchen === choice.value}
                  onChange={() => {
                    setKitchen(choice.value);
                    setKitchenError(null);
                  }}
                  className="mt-0.5 size-5 shrink-0 accent-brand-strong"
                />
                <span>
                  <span className="block text-body-4 text-neutral-1">{choice.label}</span>
                  <span className="block text-body-5 text-neutral-3">{choice.hint}</span>
                </span>
              </label>
            ))}
          </div>
          <FieldError id={`${id}-kitchen-error`}>{kitchenError}</FieldError>
        </fieldset>
      ) : null}
      <div>
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={`${id}-reason`} className="block text-body-4 font-medium text-neutral-1">
            Reason (optional)
          </label>
          <span className="text-caption text-neutral-3 tabular-nums">
            {codePoints(reason)}/{DISH_LIMITS.hideReasonMax}
          </span>
        </div>
        <Input
          id={`${id}-reason`}
          value={reason}
          maxLength={DISH_LIMITS.hideReasonMax + 40}
          onChange={(event) => {
            setReason(event.target.value);
            setReasonError(null);
          }}
          aria-invalid={reasonError ? true : undefined}
          aria-describedby={`${id}-reason-hint${reasonError ? ` ${id}-reason-error` : ''}`}
          className="mt-2 h-12"
        />
        <p id={`${id}-reason-hint`} className="mt-1 text-body-5 text-neutral-3">
          For staff only. Customers never see it. For example, Beef supplier, back in spring.
        </p>
        <FieldError id={`${id}-reason-error`}>{reasonError}</FieldError>
      </div>
      {dirty ? (
        <p className="text-body-5 text-neutral-3">Your unsaved changes stay in the form.</p>
      ) : null}
    </ActionDialog>
  );
}

function PutBackDialog({ dish, onClose, onDone, onCloseFocus }: DialogProps) {
  const { state, slow } = useImpact(dish.id, 'put-back');
  const [pending, setPending] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const impact = state.kind === 'ready' ? state.impact : null;
  const question = asked ?? impact?.soldOutQuestion?.words ?? null;
  if (refusal || impact?.refusal) {
    return (
      <RefusalDialog
        title={`${dish.title} can't be put back`}
        text={refusal ?? impact?.refusal?.words ?? ''}
        onClose={() => onClose()}
        onCloseFocus={onCloseFocus}
      />
    );
  }
  const submit = async () => {
    if (pending || !impact) return;
    setPending(true);
    const sentAt = Date.now();
    const outcome = await callAction(() =>
      putDishBackAction({
        dishId: dish.id,
        keepSoldOut: question !== null,
        idempotencyKey: newKey(),
      }),
    );
    setPending(false);
    if (!outcome.ok) {
      if (outcome.error.code === 'SOLD_OUT_CONFIRM_NEEDED') {
        // A stale menu still gets the question (design 4.4).
        setAsked(refusalText(outcome.error));
        announce(refusalText(outcome.error));
        return;
      }
      setRefusal(refusalText(outcome.error));
      return;
    }
    onDone({ row: outcome.data.row, undo: outcome.data.undo, notice: outcome.data.notice, sentAt });
  };
  return (
    <ActionDialog
      open
      title={`Put ${dish.title} back on the menu?`}
      pending={pending}
      blocked={state.kind !== 'ready'}
      safeLabel={question ? 'Ask the kitchen first' : 'Keep it hidden'}
      actionLabel={question ? 'Put it back sold out' : 'Put it back'}
      pendingLabel="Putting it back…"
      onClose={() => onClose()}
      onCloseFocus={onCloseFocus}
      onSubmit={() => void submit()}
    >
      {question ? (
        <>
          <p className="text-body-4 font-medium text-neutral-1">
            {dish.title} is sold out on the board. Put it back on the menu sold out, or ask the
            kitchen first?
          </p>
          <p className="text-body-5 text-neutral-3">{question}</p>
        </>
      ) : (
        <p className="text-body-4 text-neutral-1">
          It goes at the end of the {CUISINE_LABELS[dish.cuisine]} tab and shows in search and on
          Home at the next page load.
        </p>
      )}
      {state.kind === 'loading' ? <ImpactLoading slow={slow} /> : null}
      {state.kind === 'failed' ? <FormAlert variant="error">{state.text}</FormAlert> : null}
      {impact ? <ImpactLines impact={impact} /> : null}
    </ActionDialog>
  );
}

function DeleteDialog({ dish, onClose, onDeleted, onSwitch, onCloseFocus }: DialogProps) {
  const { state, slow } = useImpact(dish.id, 'delete');
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<{ code: string; text: string } | null>(null);
  const impact = state.kind === 'ready' ? state.impact : null;
  const refused =
    refusal ?? (impact?.refusal ? { code: impact.refusal.code, text: impact.refusal.words } : null);
  if (refused) {
    const ordered = refused.code === 'DISH_WAS_ORDERED';
    return (
      <RefusalDialog
        title={
          ordered
            ? `${dish.title} can't be deleted`
            : refused.code === 'DISH_IN_CAMPAIGN'
              ? `${dish.title} can't be deleted yet`
              : `${dish.title} can't be deleted`
        }
        text={refused.text}
        onClose={() => onClose()}
        onCloseFocus={onCloseFocus}
      >
        {ordered && dish.state === 'on' ? (
          <Button type="button" variant="outline" size="kitchen" onClick={() => onSwitch('hide')}>
            Hide {dish.title} instead
          </Button>
        ) : null}
        {refused.code === 'DISH_IN_CAMPAIGN'
          ? (impact?.campaigns ?? []).map((campaign) => (
              <Link
                key={campaign.id}
                href={`/admin/campaigns/${encodeURIComponent(campaign.id)}`}
                className="inline-flex min-h-11 items-center text-body-5 font-medium text-neutral-1 underline underline-offset-4"
              >
                Open {campaign.title}
              </Link>
            ))
          : null}
      </RefusalDialog>
    );
  }
  const submit = async () => {
    if (pending || !impact) return;
    setPending(true);
    const outcome = await callAction(() =>
      deleteDishAction({ dishId: dish.id, expectedVersion: dish.version }),
    );
    setPending(false);
    if (!outcome.ok) {
      setRefusal({ code: outcome.error.code, text: refusalText(outcome.error) });
      return;
    }
    onDeleted(outcome.data.notice);
  };
  return (
    <ActionDialog
      open
      title={`Delete ${dish.title}?`}
      pending={pending}
      blocked={state.kind !== 'ready'}
      irreversible
      safeLabel="Keep it"
      actionLabel={`Delete ${dish.title}`}
      pendingLabel="Deleting…"
      danger
      onClose={() => onClose()}
      onCloseFocus={onCloseFocus}
      onSubmit={() => void submit()}
    >
      <p className="text-body-4 text-neutral-1">It has never been ordered.</p>
      {state.kind === 'loading' ? <ImpactLoading slow={slow} /> : null}
      {state.kind === 'failed' ? <FormAlert variant="error">{state.text}</FormAlert> : null}
      {impact ? <ImpactLines impact={impact} /> : null}
    </ActionDialog>
  );
}

function SoldOutDialog({ dish, onClose, onDone, onCloseFocus }: DialogProps) {
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  if (refusal) {
    return (
      <RefusalDialog
        title={`${dish.title} can't be marked sold out`}
        text={refusal}
        onClose={() => onClose()}
        onCloseFocus={onCloseFocus}
      />
    );
  }
  const submit = async () => {
    if (pending) return;
    setPending(true);
    const sentAt = Date.now();
    const outcome = await callAction(() =>
      setDishSoldOutAction({ dishId: dish.id, available: false, idempotencyKey: newKey() }),
    );
    setPending(false);
    if (!outcome.ok) {
      setRefusal(refusalText(outcome.error));
      return;
    }
    onDone({ row: outcome.data.row, undo: outcome.data.undo, notice: outcome.data.notice, sentAt });
  };
  return (
    <ActionDialog
      open
      title={`Mark ${dish.title} sold out?`}
      pending={pending}
      safeLabel="Cancel"
      actionLabel="Mark sold out"
      pendingLabel="Marking…"
      danger
      onClose={() => onClose()}
      onCloseFocus={onCloseFocus}
      onSubmit={() => void submit()}
    >
      <p className="text-body-4 text-neutral-1">
        Customers can&apos;t order it until someone turns it back on. Orders already placed
        aren&apos;t changed.
      </p>
    </ActionDialog>
  );
}

type PriceStep = 'enter' | 'check' | 'confirm';

/** When a write left, for its Undo deadline. */
const clock = () => Date.now();

function PriceDialog({ dish, onClose, onDone, onCloseFocus }: DialogProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<PriceStep>('enter');
  const [text, setText] = useState(priceFieldText(dish.priceCents));
  const [priceError, setPriceError] = useState<string | null>(null);
  const [impact, setImpact] = useState<DishImpact | null>(null);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [stepUp, setStepUp] = useState<{ shown: boolean; method: StepUpMethod; code: string }>({
    shown: false,
    method: 'totp',
    code: '',
  });
  const [codeError, setCodeError] = useState<string | null>(null);
  const cents = parsePriceCents(text);

  useEffect(() => {
    requestAnimationFrame(() => {
      if (step === 'enter') inputRef.current?.select();
      else document.querySelector<HTMLElement>('[role="dialog"] h2[tabindex="-1"]')?.focus();
    });
  }, [step]);

  const review = async () => {
    if (cents === null || cents < DISH_LIMITS.priceMinCents || cents > DISH_LIMITS.priceMaxCents) {
      setPriceError('Enter a price from $0.50 to $200.00, like 13.99.');
      inputRef.current?.focus();
      return;
    }
    if (cents === dish.priceCents) {
      setPriceError("That's the price now. Enter a different one.");
      inputRef.current?.focus();
      return;
    }
    setPending(true);
    const outcome = await readImpact(dish.id, { kind: 'price', priceCents: cents });
    setPending(false);
    if (!outcome.ok) {
      setPriceError(refusalText(outcome.error));
      inputRef.current?.focus();
      return;
    }
    if (outcome.data.refusal) {
      setRefusal(outcome.data.refusal.words);
      return;
    }
    setImpact(outcome.data);
    setStepUp((current) => ({ ...current, shown: outcome.data.stepUpRequired }));
    setStep(outcome.data.largeChange ? 'check' : 'confirm');
  };

  const change = async () => {
    if (pending || cents === null || !impact) return;
    setPending(true);
    setCodeError(null);
    const sentAt = clock();
    const outcome = await callAction(() =>
      changeDishPriceAction({
        dishId: dish.id,
        fromPriceCents: dish.priceCents,
        priceCents: cents,
        largeChangeConfirmed: impact.largeChange,
        ...(stepUp.shown ? { stepUp: { method: stepUp.method, code: stepUp.code } } : {}),
        idempotencyKey: newKey(),
      }),
    );
    setPending(false);
    if (!outcome.ok) {
      const failure = outcome.error;
      switch (failure.code) {
        case 'PRICE_CHECK_NEEDED':
          setStep('check');
          return;
        case 'STEP_UP_REQUIRED':
          setStepUp((current) => ({ ...current, shown: true }));
          announce(failure.message);
          requestAnimationFrame(() => codeRef.current?.focus());
          return;
        case 'STEP_UP_INVALID':
          setCodeError(failure.fieldErrors?.stepUp?.[0] ?? failure.message);
          requestAnimationFrame(() => codeRef.current?.focus());
          return;
        case 'IMPACT_CHANGED': {
          const fresh = failure.details?.impact;
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          if (fresh && typeof fresh === 'object') setImpact(fresh as DishImpact);
          setNote(refusalText(failure));
          announce(refusalText(failure));
          return;
        }
        default:
          if (failure.fieldErrors?.stepUp?.[0]) {
            setCodeError(failure.fieldErrors.stepUp[0]);
            return;
          }
          setRefusal(refusalText(failure));
          return;
      }
    }
    onDone({ row: outcome.data.row, undo: outcome.data.undo, notice: outcome.data.notice, sentAt });
  };

  const newPrice = cents === null ? '' : formatPrice(cents);
  const title =
    step === 'enter'
      ? `Change ${dish.title}'s price`
      : step === 'check'
        ? `Is ${newPrice} right?`
        : `Change ${dish.title} to ${newPrice}?`;
  if (refusal) {
    return (
      <RefusalDialog
        title={`${dish.title}'s price can't change`}
        text={refusal}
        onClose={() => onClose()}
        onCloseFocus={onCloseFocus}
      />
    );
  }

  return (
    <ActionDialog
      open
      size="wide"
      title={title}
      pending={pending}
      safeLabel={
        step === 'enter'
          ? 'Cancel'
          : step === 'check'
            ? 'Fix it'
            : `Keep ${formatPrice(dish.priceCents)}`
      }
      actionLabel={
        step === 'enter' ? 'Review change' : step === 'check' ? `Yes, ${newPrice}` : 'Change price'
      }
      pendingLabel={step === 'confirm' ? 'Changing…' : 'Checking…'}
      onClose={() => {
        if (step === 'check') setStep('enter');
        else onClose();
      }}
      onCloseFocus={onCloseFocus}
      onSubmit={() => {
        if (step === 'enter') void review();
        else if (step === 'check') setStep('confirm');
        else void change();
      }}
    >
      {step === 'enter' ? (
        <>
          <p className="text-body-4 text-neutral-1">
            Now {formatPrice(dish.priceCents)}, before tax.
          </p>
          <div>
            <label htmlFor={`${id}-price`} className="block text-body-4 font-medium text-neutral-1">
              New price
              <span className="sr-only">, before tax</span>
            </label>
            <div className="mt-2 flex h-12 w-48 items-stretch">
              <span
                aria-hidden
                className="flex items-center rounded-l-xl border border-r-0 border-input bg-neutral-7 px-3 text-body-4 text-neutral-3"
              >
                $
              </span>
              <Input
                ref={inputRef}
                id={`${id}-price`}
                inputMode="decimal"
                autoComplete="off"
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setPriceError(null);
                }}
                onBlur={() => {
                  const parsed = parsePriceCents(text);
                  if (parsed !== null) setText(priceFieldText(parsed));
                }}
                aria-invalid={priceError ? true : undefined}
                aria-describedby={`${id}-price-hint${priceError ? ` ${id}-price-error` : ''}`}
                className="h-12 rounded-l-none tabular-nums"
              />
            </div>
            <p id={`${id}-price-hint`} className="mt-1 text-body-5 text-neutral-3">
              Before tax
            </p>
            <FieldError id={`${id}-price-error`}>{priceError}</FieldError>
          </div>
        </>
      ) : null}
      {step === 'check' && impact ? (
        <p className="text-body-4 text-neutral-1">
          That&apos;s {Math.abs(impact.percentChange ?? 0)}%{' '}
          {(impact.percentChange ?? 0) < 0 ? 'less' : 'more'} than {formatPrice(dish.priceCents)}.
          Is {newPrice} right?
        </p>
      ) : null}
      {step === 'confirm' && impact ? (
        <>
          {note ? <FormAlert variant="info">{note}</FormAlert> : null}
          <ImpactLines impact={impact} />
          {stepUp.shown ? (
            <StepUpField
              method={stepUp.method}
              value={stepUp.code}
              error={codeError}
              disabled={false}
              inputRef={codeRef}
              hint="We ask for a code before price cuts, at most every 10 minutes."
              onChange={(code) => {
                setStepUp((current) => ({ ...current, code }));
                setCodeError(null);
              }}
              onSwap={() =>
                setStepUp((current) => ({
                  ...current,
                  method: current.method === 'totp' ? 'backup' : 'totp',
                  code: '',
                }))
              }
            />
          ) : null}
        </>
      ) : null}
    </ActionDialog>
  );
}

const DIALOGS: Record<DishDialogKind, (props: DialogProps) => ReactNode> = {
  'put-on': PutOnDialog,
  hide: HideDialog,
  'put-back': PutBackDialog,
  delete: DeleteDialog,
  price: PriceDialog,
  'sold-out': SoldOutDialog,
};

// ------------------------------------------------------------------ the hook

export interface DishActionsOptions {
  /** Draw the answer at once (a row, the page's header); everything is read again after. */
  onChanged?: (change: DishChanged) => void;
  /** Where focus goes after a dialog is done or an Undo lands: the h1, or the row's menu. */
  focusAfter?: (dishId: string) => void;
  /** Once a notice with an Undo shows: keep the row it acted on clear of it. */
  afterNotice?: (dishId: string) => void;
  /** The editor holds unsaved changes. */
  dirty?: boolean;
  /** On the dish's own page. */
  onPage?: boolean;
}

export function useDishActions({
  onChanged,
  focusAfter,
  afterNotice,
  dirty = false,
  onPage = false,
}: DishActionsOptions = {}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<{
    kind: DishDialogKind;
    dish: DishRef;
    opener: HTMLElement | null;
    serial: number;
  } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const done = useRef(false);
  const undoNotices = useRef(new Map<string, number>());
  const undoing = useRef(new Map<string, Promise<boolean>>());

  const refresh = async (change: DishChanged | null) => {
    if (change) onChanged?.(change);
    void queryClient.invalidateQueries({ queryKey: menuKeys.all });
    await drawn();
  };

  const undoOnce = async (dish: DishRef, eventId: string): Promise<boolean> => {
    const outcome = await callAction(() => undoDishAction({ eventId }));
    const notice = undoNotices.current.get(eventId);
    undoNotices.current.delete(eventId);
    const held = notice !== undefined && noticeHasFocus(notice);
    if (notice !== undefined && !held) dismissBoardNotice(notice);
    if (!outcome.ok) {
      showBoardNotice(refusalText(outcome.error), { variant: 'error' });
      await refresh(null);
      if (held) {
        focusAfter?.(dish.id);
        await dismissAfterFocus(notice);
      }
      return false;
    }
    await refresh({ dishId: dish.id, row: outcome.data.row, undo: null });
    focusAfter?.(dish.id);
    if (held) await dismissAfterFocus(notice);
    showBoardNotice(outcome.data.notice);
    return true;
  };

  /** True when it was undone; a refusal is said in its own words and the screen read again. */
  const undo = (dish: DishRef, eventId: string): Promise<boolean> => {
    const running = undoing.current.get(eventId);
    if (running) return running;
    const answer = undoOnce(dish, eventId).finally(() => undoing.current.delete(eventId));
    undoing.current.set(eventId, answer);
    return answer;
  };

  const announceDone = (dish: DishRef, notice: string, undoRef: DishUndo | null) => {
    const id = showBoardNotice(
      notice,
      undoRef
        ? {
            until: undoDeadline(undoRef.until),
            action: {
              label: 'Undo',
              name: undoRef.label,
              pendingLabel: 'Undoing…',
              onSelect: () => undo(dish, undoRef.eventId),
            },
          }
        : {},
    );
    if (undoRef) {
      undoNotices.current.set(undoRef.eventId, id);
      afterNotice?.(dish.id);
    }
  };

  /** Apply an answer that carries an Undo: the screen first, then the notice. */
  const applied = async (
    dish: DishRef,
    result: { row: DishRow | null; undo: DishUndo | null; notice: string; sentAt: number },
  ) => {
    if (result.undo) undoDeadlineFrom(result.undo, result.sentAt);
    const row = result.row && result.undo ? { ...result.row, undo: result.undo } : result.row;
    await refresh({ dishId: dish.id, row, undo: result.undo });
    announceDone(dish, result.notice, result.undo);
  };

  const backOn = async (dish: DishRef) => {
    if (pending) return;
    setPending(dish.id);
    const sentAt = Date.now();
    const outcome = await callAction(() =>
      setDishSoldOutAction({ dishId: dish.id, available: true, idempotencyKey: newKey() }),
    );
    setPending(null);
    if (!outcome.ok) {
      showBoardNotice(refusalText(outcome.error), { variant: 'error' });
      await refresh(null);
      return;
    }
    await applied(dish, { ...outcome.data, sentAt });
    focusAfter?.(dish.id);
  };

  const duplicate = async (dish: DishRef) => {
    if (pending) return;
    setPending(dish.id);
    const outcome = await callAction(() =>
      duplicateDishAction({ dishId: dish.id, idempotencyKey: newKey() }),
    );
    setPending(null);
    if (!outcome.ok) {
      showBoardNotice(refusalText(outcome.error), { variant: 'error' });
      return;
    }
    void queryClient.invalidateQueries({ queryKey: menuKeys.all });
    router.push(dishHref(outcome.data.dishId));
    showBoardNotice(outcome.data.notice);
  };

  const close = () => setDialog(null);

  const dialogs: ReactNode = dialog
    ? (() => {
        const Dialog = DIALOGS[dialog.kind];
        const { dish } = dialog;
        return (
          <Dialog
            key={`${dialog.kind}-${dish.id}-${dialog.serial}`}
            dish={dish}
            dirty={dirty}
            onPage={onPage}
            onClose={close}
            onCloseFocus={() => {
              if (done.current) {
                done.current = false;
                if (focusAfter) {
                  requestAnimationFrame(() => focusAfter(dish.id));
                  return true;
                }
              }
              return focusIfShown(dialog.opener);
            }}
            onSwitch={(kind) =>
              setDialog((current) =>
                current ? { ...current, kind, serial: current.serial + 1 } : current,
              )
            }
            onDone={(result) => {
              done.current = true;
              setDialog(null);
              void applied(dish, result);
            }}
            onDeleted={(notice) => {
              setDialog(null);
              void queryClient.invalidateQueries({ queryKey: menuKeys.all });
              if (onPage) {
                focusListTabOnArrival();
                router.push(MENU_PATH);
              } else {
                onChanged?.({ dishId: dish.id, row: null, undo: null });
              }
              showBoardNotice(notice);
            }}
          />
        );
      })()
    : null;

  return {
    pending,
    open: (kind: DishDialogKind, dish: DishRef, opener: HTMLElement | null) => {
      done.current = false;
      setDialog((current) => ({ kind, dish, opener, serial: (current?.serial ?? 0) + 1 }));
    },
    backOn,
    duplicate,
    undo,
    dialogs,
  };
}

/** A row's ref for the dialogs. */
export const dishRefOf = (row: {
  id: string;
  title: string;
  slug: string;
  cuisine: Cuisine;
  state: DishState;
  version: number;
  priceCents: number;
  soldOut: unknown;
}): DishRef => ({
  id: row.id,
  title: row.title,
  slug: row.slug,
  cuisine: row.cuisine,
  state: row.state,
  version: row.version,
  priceCents: row.priceCents,
  soldOut: row.soldOut !== null && row.soldOut !== false,
});

export const READ_ONLY_WORDS = 'Read-only in the demo';
