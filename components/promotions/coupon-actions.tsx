'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  deleteCouponAction,
  switchCouponAction,
  undoCouponSwitchAction,
} from '@/server/modules/coupons/actions';
import type { CouponSwitchResult } from '@/server/modules/coupons/schema';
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
import { type ActionFailure, callAction } from '@/lib/action-result';
import { COUPONS_PATH, newCouponHref } from '@/lib/admin/promotions-url';
import { ownChangeAnswered, ownChangeSent } from '@/lib/admin/own-changes';
import { drawn } from './campaign-actions';
import { outcomeOf, promotionKeys, readRoute } from './queries';
import { undoDeadline, undoDeadlineFrom } from './server-time';

/*
 * Switch off, switch on, delete and the 10-second Undo for coupons (F12 design 6.5, 3.1). Switching
 * off gives nothing away, so it never asks for a code; switching on asks when the server says the
 * last code is over 10 minutes old. The answer is applied first, then the notice.
 */

export interface CouponRef {
  id: string;
  code: string;
  version: number;
  /** "20% off the food", for the switch-on line. */
  givesWords: string;
  campaigns: { title: string; placementWords: string }[];
}

const newKey = () => crypto.randomUUID();
const refusalText = (failure: ActionFailure) => {
  const words = failure.details?.words;
  return typeof words === 'string' ? words : failure.message;
};

export const CODE_STEP_HINT =
  'We ask for a code before changes that give money away, at most every 10 minutes.';
const CODE_PROMPT = 'Enter a code from your authenticator app to continue.';

/** The code step's state inside a dialog (F5 3.3's field). */
export function useStepUp() {
  const [shown, setShown] = useState(false);
  const [method, setMethod] = useState<StepUpMethod>('totp');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  return {
    shown,
    input: shown && value ? { method, code: value } : undefined,
    reset: () => {
      setShown(false);
      setValue('');
      setError(null);
      setLocked(false);
    },
    /** Reads a refusal; true when it was the code step's. */
    handle: (failure: ActionFailure) => {
      if (failure.code === 'STEP_UP_REQUIRED') {
        setShown(true);
        setError(value ? CODE_PROMPT : null);
        requestAnimationFrame(() => inputRef.current?.focus());
        return true;
      }
      if (failure.code === 'STEP_UP_INVALID') {
        setShown(true);
        setError(failure.fieldErrors?.stepUp?.[0] ?? failure.message);
        requestAnimationFrame(() => inputRef.current?.focus());
        return true;
      }
      if (failure.code === 'STEP_UP_LOCKED') {
        setShown(true);
        setLocked(true);
        setError(failure.message);
        return true;
      }
      return false;
    },
    field: shown ? (
      <StepUpField
        method={method}
        value={value}
        error={error}
        disabled={locked}
        inputRef={inputRef}
        hint={CODE_STEP_HINT}
        onChange={(next) => {
          setValue(next);
          setError(null);
        }}
        onSwap={() => {
          setMethod((current) => (current === 'totp' ? 'backup' : 'totp'));
          setValue('');
        }}
      />
    ) : null,
  };
}

type Dialog = { kind: 'off' | 'on' | 'delete'; coupon: CouponRef; opener: HTMLElement | null };

const focusLost = () => document.activeElement === null || document.activeElement === document.body;

export function useCouponActions({
  onChanged,
  focusAfterUndo,
  focusAfterRefusal,
  focusAfterDone,
  afterNotice,
}: {
  /** After any change: draw the answer at once; everything shown is then read once, behind. */
  onChanged?: (result: CouponSwitchResult | null) => void;
  focusAfterUndo?: (couponId: string) => void;
  /** After a refused Undo from the notice, when focus has nowhere to be: the control in its place. */
  focusAfterRefusal?: (couponId: string) => void;
  /**
   * After Switch off or Switch on is confirmed: the page's h1 (the focus table, "Done"). Without
   * it focus goes back to the control that opened the dialog, the row's menu.
   */
  focusAfterDone?: (couponId: string) => void;
  /** Once a notice with an Undo shows: keep the row it acted on clear of it (design 3.1). */
  afterNotice?: (couponId: string) => void;
} = {}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<{ text: string; closeOnly: boolean } | null>(null);
  const [lines, setLines] = useState<string[] | null>(null);
  const stepUp = useStepUp();
  const key = useRef(newKey());
  // Each Undo's notice, so an answer to the Undo takes its notice away with the strip.
  const undoNotices = useRef(new Map<string, number>());
  // A confirmed dialog closes onto `focusAfterDone`, not onto its opener (which the answer removes).
  const confirmed = useRef(false);

  // The switch-off dialog's four lines come from the server when it opens.
  useEffect(() => {
    if (dialog?.kind !== 'off') return undefined;
    let cancelled = false;
    const read = async () => {
      const outcome = await outcomeOf(
        readRoute<{ lines: string[] }>(
          `/coupons/${encodeURIComponent(dialog.coupon.id)}/switch-off`,
        ),
      );
      if (!cancelled) setLines(outcome.ok ? outcome.data.lines : []);
    };
    void read();
    return () => {
      cancelled = true;
    };
  }, [dialog]);

  const refresh = async (result: CouponSwitchResult | null) => {
    onChanged?.(result);
    // One read of what the screen shows, never awaited; the realtime echo reads nothing more
    // (staff acceptance M1).
    void queryClient.invalidateQueries({ queryKey: promotionKeys.coupons });
    // The campaigns showing the code change with it (staff acceptance S4).
    void queryClient.invalidateQueries({ queryKey: promotionKeys.campaigns });
    await drawn();
  };

  // An Undo pressed in two places (the row, then its notice) is sent once; both wait for it.
  const undoing = useRef(new Map<string, Promise<boolean>>());

  const undoOnce = async (coupon: { id: string; code: string }, eventId: string) => {
    ownChangeSent(coupon.id);
    const outcome = await callAction(() => undoCouponSwitchAction({ eventId }));
    ownChangeAnswered(coupon.id, outcome.ok);
    const notice = undoNotices.current.get(eventId);
    undoNotices.current.delete(eventId);
    // A notice holding focus (its own Undo was pressed) stays until focus has moved on (design
    // 3.1); any other goes with the answer.
    const held = notice !== undefined && noticeHasFocus(notice);
    if (notice !== undefined && !held) dismissBoardNotice(notice);
    if (!outcome.ok) {
      showBoardNotice(refusalText(outcome.error), { variant: 'error' });
      await refresh(null);
      if (held || focusLost()) focusAfterRefusal?.(coupon.id);
      if (held) await dismissAfterFocus(notice);
      return false;
    }
    await refresh(outcome.data);
    focusAfterUndo?.(coupon.id);
    if (held) await dismissAfterFocus(notice);
    showBoardNotice(outcome.data.noticeWords);
    return true;
  };

  /** True when it was undone; a refusal is shown in its own words and the screen is read again. */
  const undo = (coupon: { id: string; code: string }, eventId: string): Promise<boolean> => {
    const running = undoing.current.get(eventId);
    if (running) return running;
    const answer = undoOnce(coupon, eventId).finally(() => undoing.current.delete(eventId));
    undoing.current.set(eventId, answer);
    return answer;
  };

  const close = () => {
    setDialog(null);
    setRefusal(null);
    setLines(null);
    stepUp.reset();
    key.current = newKey();
  };

  const submit = async () => {
    if (!dialog || pending) return;
    const { coupon, kind } = dialog;
    setPending(true);
    setRefusal(null);
    if (kind === 'delete') {
      ownChangeSent(coupon.id);
      const outcome = await callAction(() =>
        deleteCouponAction({ couponId: coupon.id, expectedVersion: coupon.version }),
      );
      ownChangeAnswered(coupon.id, outcome.ok);
      setPending(false);
      if (!outcome.ok) {
        setRefusal({ text: refusalText(outcome.error), closeOnly: true });
        return;
      }
      close();
      void queryClient.invalidateQueries({ queryKey: promotionKeys.coupons });
      // Its own page is gone: the list's tab takes focus when the list comes (design 3.5).
      if (window.location.pathname !== COUPONS_PATH) focusListTabOnArrival();
      router.push(COUPONS_PATH);
      showBoardNotice(outcome.data.noticeWords);
      return;
    }
    const on = kind === 'on';
    const sentAt = Date.now();
    ownChangeSent(coupon.id);
    const outcome = await callAction(() =>
      switchCouponAction({
        couponId: coupon.id,
        expectedVersion: coupon.version,
        idempotencyKey: key.current,
        on,
        ...(stepUp.input ? { stepUp: stepUp.input } : {}),
      }),
    );
    ownChangeAnswered(coupon.id, outcome.ok);
    setPending(false);
    if (!outcome.ok) {
      if (stepUp.handle(outcome.error)) return;
      setRefusal({
        text: refusalText(outcome.error),
        closeOnly: outcome.error.details?.closeOnly === true,
      });
      return;
    }
    const result = outcome.data;
    const until = result.undo?.until;
    // The Undo's deadline is fixed now, from the answer that brought it (lib/admin/undo-state).
    if (result.undo) undoDeadlineFrom(result.undo, sentAt);
    confirmed.current = true;
    close();
    try {
      await refresh(result);
    } finally {
      confirmed.current = false;
    }
    if (focusAfterDone && focusLost()) focusAfterDone(coupon.id);
    const notice = showBoardNotice(
      result.noticeWords,
      result.undo && until
        ? {
            until: undoDeadline(until),
            action: {
              label: 'Undo',
              name: `Undo switching off ${coupon.code}`,
              // Pressed, the notice stays with "Undoing…" until the answer (design 3.1).
              pendingLabel: 'Undoing…',
              onSelect: () => undo(coupon, result.undo?.eventId ?? ''),
            },
          }
        : {},
    );
    if (result.undo && until) {
      undoNotices.current.set(result.undo.eventId, notice);
      afterNotice?.(coupon.id);
    }
  };

  let dialogs: ReactNode = null;
  if (dialog) {
    const { coupon, kind } = dialog;
    const title =
      kind === 'off'
        ? `Switch off ${coupon.code}?`
        : kind === 'on'
          ? `Switch on ${coupon.code}?`
          : `Delete ${coupon.code}?`;
    dialogs = (
      <ActionDialog
        key={`${kind}-${coupon.id}`}
        open
        title={title}
        pending={pending}
        irreversible={kind === 'delete'}
        safeLabel={kind === 'off' ? 'Keep it on' : kind === 'on' ? 'Keep it off' : 'Keep coupon'}
        actionLabel={kind === 'off' ? 'Switch off' : kind === 'on' ? 'Switch on' : 'Delete coupon'}
        pendingLabel={
          kind === 'off' ? 'Switching off…' : kind === 'on' ? 'Switching on…' : 'Deleting…'
        }
        danger={kind !== 'on'}
        // Blocked until "What happens" has loaded (States, Dialogs: "Blocked until ready").
        blocked={kind === 'off' && lines === null}
        closeOnly={refusal?.closeOnly ?? false}
        onClose={close}
        onCloseFocus={() => {
          if (confirmed.current && focusAfterDone) {
            focusAfterDone(coupon.id);
            return true;
          }
          return focusIfShown(dialog.opener);
        }}
        onSubmit={() => void submit()}
      >
        {refusal ? <FormAlert variant="error">{refusal.text}</FormAlert> : null}
        {kind === 'off' ? (
          <div>
            <h3 className="text-body-4 font-semibold text-neutral-1">What happens</h3>
            <div className="mt-2">
              {lines === null ? (
                <p className="text-body-5 text-neutral-3">Checking…</p>
              ) : (
                <OutcomeBox lines={lines} />
              )}
            </div>
          </div>
        ) : kind === 'on' ? (
          <>
            <OutcomeBox
              lines={[
                `Customers can use ${coupon.code} from now: ${coupon.givesWords}.`,
                ...coupon.campaigns.map(
                  (campaign) =>
                    `${campaign.title} (${campaign.placementWords}) shows this code. It comes back on the site on the next page load.`,
                ),
              ]}
            />
            {stepUp.field}
          </>
        ) : (
          <p className="text-body-4 text-neutral-1">It has never been used.</p>
        )}
      </ActionDialog>
    );
  }

  return {
    undo,
    openSwitch: (coupon: CouponRef, on: boolean, opener: HTMLElement | null) => {
      key.current = newKey();
      setLines(null);
      setDialog({ kind: on ? 'on' : 'off', coupon, opener });
    },
    openDelete: (coupon: CouponRef, opener: HTMLElement | null) =>
      setDialog({ kind: 'delete', coupon, opener }),
    duplicate: (couponId: string) => router.push(newCouponHref(couponId)),
    dialogs,
  };
}
