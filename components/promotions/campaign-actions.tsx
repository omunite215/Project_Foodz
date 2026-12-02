'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Undo2 } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import {
  deleteCampaignDraftAction,
  duplicateCampaignAction,
  endCampaignAction,
  pauseCampaignAction,
  resumeCampaignAction,
  undoCampaignAction,
} from '@/server/modules/campaigns/actions';
import type { CampaignActionResult, CampaignUndo } from '@/server/modules/campaigns/schema';
import { dismissBoardNotice, showBoardNotice } from '@/components/admin/board-notices';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import { OutcomeBox } from '@/components/board/dialogs/dialog-fields';
import { FormAlert } from '@/components/forms/form-alert';
import { useSlowPending } from '@/components/forms/submit-button';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { type ActionFailure, callAction } from '@/lib/action-result';
import { campaignHref, CAMPAIGNS_PATH, COUPONS_PATH } from '@/lib/admin/promotions-url';
import { isSitePath } from '@/lib/navigation';
import { announce } from '@/lib/announce';
import { useMotion } from '@/lib/motion';
import { promotionKeys } from './queries';
import { toLocalMs, useUndoOpen } from './server-time';

/*
 * Pause, resume, end, delete a draft, duplicate, and the 10-second Undo (F12 design 3). The
 * page or list applies the answer first, then the notice (F11 review S3). Pause and End now give
 * one Undo for 10 s, to the person who acted only: in the notice, and inline right after the
 * control that acted. Campaign actions never ask for a code (A117.1).
 */

export interface CampaignRef {
  id: string;
  title: string;
  code: string | null;
  version: number;
}

const newKey = () => crypto.randomUUID();

/** The refusal's own words; the server's sentence is safe to show. */
const refusalText = (failure: ActionFailure) => {
  const words = failure.details?.words;
  return typeof words === 'string' ? words : failure.message;
};

const UNDO_NAMES = { pause: 'pausing', end: 'ending' } as const;

/** The answer's row with its Undo, so the inline Undo shows beside the control that acted. */
function withUndo(result: CampaignActionResult, step: 'pause' | 'end'): CampaignActionResult {
  if (!result.campaign || !result.undo) return result;
  return { ...result, campaign: { ...result.campaign, undo: { ...result.undo, step } } };
}

export interface QuickActionsOptions {
  /** After any change: refetch what the screen shows (the page applies its answer first). */
  onChanged?: (result: CampaignActionResult | null) => void | Promise<void>;
  /** After an Undo: where focus goes (the h1, or the row's menu button). */
  focusAfterUndo?: (campaignId: string) => void;
  /** After a refused Undo from the notice, when focus has nowhere to be: the control in its place. */
  focusAfterRefusal?: (campaignId: string) => void;
}

/**
 * The quick actions for a screen, with the End now and Delete draft dialogs it renders. Every
 * answer is applied (`onChanged`) before its notice.
 */
export function useCampaignQuickActions({
  onChanged,
  focusAfterUndo,
  focusAfterRefusal,
}: QuickActionsOptions = {}) {
  const shell = useStaffShell();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{
    kind: 'end' | 'delete';
    campaign: CampaignRef;
    opener: HTMLElement | null;
  } | null>(null);
  const [dialogPending, setDialogPending] = useState(false);
  const [dialogRefusal, setDialogRefusal] = useState<{ text: string; closeOnly: boolean } | null>(
    null,
  );
  const admin = shell.user.role === 'admin';
  // Each Undo's notice, so an answer to the Undo takes its notice away with the strip.
  const undoNotices = useRef(new Map<string, number>());

  const refresh = async (result: CampaignActionResult | null) => {
    await onChanged?.(result);
    await queryClient.invalidateQueries({ queryKey: promotionKeys.campaigns });
  };

  /** True when it was undone; a refusal is shown in its own words and the screen is read again. */
  const undo = async (campaign: CampaignRef, eventId: string): Promise<boolean> => {
    const outcome = await callAction(() => undoCampaignAction({ eventId }));
    const notice = undoNotices.current.get(eventId);
    if (notice !== undefined) {
      undoNotices.current.delete(eventId);
      dismissBoardNotice(notice);
    }
    if (!outcome.ok) {
      showBoardNotice(refusalText(outcome.error), { variant: 'error' });
      await refresh(null);
      if (document.activeElement === document.body) focusAfterRefusal?.(campaign.id);
      return false;
    }
    await refresh(outcome.data);
    focusAfterUndo?.(campaign.id);
    showBoardNotice(outcome.data.noticeWords);
    return true;
  };

  const announceDone = (
    campaign: CampaignRef,
    result: CampaignActionResult,
    step: 'pause' | 'end',
  ) => {
    const until = result.undo?.until;
    const notice = showBoardNotice(result.noticeWords, {
      ...(result.noticeLink
        ? {
            link: {
              href: isSitePath(result.noticeLink.href) ? result.noticeLink.href : COUPONS_PATH,
              words: result.noticeLink.words,
            },
          }
        : {}),
      ...(result.undo && until
        ? {
            until: toLocalMs(until),
            action: {
              label: 'Undo',
              name: `Undo ${UNDO_NAMES[step]} ${campaign.title}`,
              onSelect: () => void undo(campaign, result.undo?.eventId ?? ''),
            },
          }
        : {}),
    });
    if (result.undo && until) undoNotices.current.set(result.undo.eventId, notice);
  };

  const run = async (
    campaign: CampaignRef,
    kind: 'pause' | 'resume',
  ): Promise<CampaignActionResult | null> => {
    if (pending) return null;
    setPending(campaign.id);
    const action = kind === 'pause' ? pauseCampaignAction : resumeCampaignAction;
    const outcome = await callAction(() =>
      action({ campaignId: campaign.id, idempotencyKey: newKey() }),
    );
    setPending(null);
    if (!outcome.ok) {
      showBoardNotice(refusalText(outcome.error), { variant: 'error' });
      await refresh(null);
      return null;
    }
    await refresh(kind === 'pause' ? withUndo(outcome.data, 'pause') : outcome.data);
    if (kind === 'pause') announceDone(campaign, outcome.data, 'pause');
    else showBoardNotice(outcome.data.noticeWords);
    return outcome.data;
  };

  const duplicate = async (campaign: CampaignRef) => {
    if (pending) return;
    setPending(campaign.id);
    const outcome = await callAction(() =>
      duplicateCampaignAction({ campaignId: campaign.id, idempotencyKey: newKey() }),
    );
    setPending(null);
    if (!outcome.ok) {
      showBoardNotice(refusalText(outcome.error), { variant: 'error' });
      return;
    }
    await queryClient.invalidateQueries({ queryKey: promotionKeys.campaigns });
    router.push(campaignHref(outcome.data.campaignId));
    // "The picture was left out: upload it again for the copy." and the like.
    for (const note of outcome.data.notes) showBoardNotice(note);
  };

  const submitDialog = async () => {
    if (!dialog || dialogPending) return;
    setDialogPending(true);
    setDialogRefusal(null);
    const { campaign, kind } = dialog;
    if (kind === 'end') {
      const outcome = await callAction(() =>
        endCampaignAction({ campaignId: campaign.id, idempotencyKey: newKey() }),
      );
      setDialogPending(false);
      if (!outcome.ok) {
        setDialogRefusal({
          text: refusalText(outcome.error),
          closeOnly: outcome.error.details?.closeOnly === true,
        });
        return;
      }
      setDialog(null);
      await refresh(withUndo(outcome.data, 'end'));
      announceDone(campaign, outcome.data, 'end');
      return;
    }
    const outcome = await callAction(() =>
      deleteCampaignDraftAction({ campaignId: campaign.id, expectedVersion: campaign.version }),
    );
    setDialogPending(false);
    if (!outcome.ok) {
      setDialogRefusal({ text: refusalText(outcome.error), closeOnly: true });
      return;
    }
    setDialog(null);
    await queryClient.invalidateQueries({ queryKey: promotionKeys.campaigns });
    router.push(`${CAMPAIGNS_PATH}?tab=drafts` as Route);
    showBoardNotice(outcome.data.noticeWords);
  };

  const dialogs: ReactNode = dialog ? (
    <ActionDialog
      key={`${dialog.kind}-${dialog.campaign.id}`}
      open
      title={
        dialog.kind === 'end'
          ? `End ${dialog.campaign.title} now?`
          : `Delete the draft ${dialog.campaign.title}?`
      }
      pending={dialogPending}
      irreversible={dialog.kind === 'delete'}
      safeLabel={dialog.kind === 'end' ? 'Keep it live' : 'Keep draft'}
      actionLabel={dialog.kind === 'end' ? 'End now' : 'Delete draft'}
      pendingLabel={dialog.kind === 'end' ? 'Ending…' : 'Deleting…'}
      danger
      closeOnly={dialogRefusal?.closeOnly ?? false}
      onClose={() => {
        setDialog(null);
        setDialogRefusal(null);
      }}
      onCloseFocus={() => {
        const opener = dialog.opener;
        if (opener?.isConnected) {
          opener.focus();
          return true;
        }
        return false;
      }}
      onSubmit={() => void submitDialog()}
    >
      {dialogRefusal ? <FormAlert variant="error">{dialogRefusal.text}</FormAlert> : null}
      {dialog.kind === 'end' ? (
        <>
          <p className="text-body-4 text-neutral-1">
            It comes off the site at once and can&apos;t be restarted. To take it down for a while,{' '}
            <button
              type="button"
              className="inline-flex h-11 items-center font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
              onClick={() => {
                const campaign = dialog.campaign;
                setDialog(null);
                void run(campaign, 'pause');
              }}
            >
              pause it instead
            </button>
            .
          </p>
          {dialog.campaign.code ? (
            <div className="space-y-2">
              <OutcomeBox
                lines={[
                  `${dialog.campaign.code} still works for anyone who has it.`,
                  ...(admin ? [] : ['Ask an admin to switch the code off.']),
                ]}
              />
              {admin ? (
                <Link
                  href="/admin/coupons"
                  className="inline-flex h-11 items-center text-body-5 font-medium text-neutral-1 underline underline-offset-4"
                >
                  Switch it off in Coupons
                </Link>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <p className="text-body-4 text-neutral-1">
          It has never been on the site. Deleting it removes it from the list.
        </p>
      )}
    </ActionDialog>
  ) : null;

  return {
    pending,
    readOnly: shell.readOnly,
    pause: (campaign: CampaignRef) => run(campaign, 'pause'),
    resume: (campaign: CampaignRef) => run(campaign, 'resume'),
    duplicate,
    undo,
    openEnd: (campaign: CampaignRef, opener: HTMLElement | null) => {
      setDialogRefusal(null);
      setDialog({ kind: 'end', campaign, opener });
    },
    openDelete: (campaign: CampaignRef, opener: HTMLElement | null) => {
      setDialogRefusal(null);
      setDialog({ kind: 'delete', campaign, opener });
    },
    dialogs,
  };
}

/**
 * When an inline Undo goes while it holds focus, `gone` runs (design 3.1). Only focus that moved
 * to another element counts as leaving: a focused button taken off the page may not say so.
 */
function useUndoGone(visible: boolean, ref: RefObject<HTMLElement | null>, gone: () => void) {
  const was = useRef(visible);
  const hadFocus = useRef(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const focusIn = () => {
      hadFocus.current = true;
    };
    const focusOut = (event: FocusEvent) => {
      if (event.relatedTarget) hadFocus.current = false;
    };
    element.addEventListener('focusin', focusIn);
    element.addEventListener('focusout', focusOut);
    return () => {
      element.removeEventListener('focusin', focusIn);
      element.removeEventListener('focusout', focusOut);
    };
  });
  useEffect(() => {
    if (was.current && !visible && hadFocus.current) {
      hadFocus.current = false;
      const active = document.activeElement;
      if (!active || active === document.body || ref.current?.contains(active)) gone();
    }
    was.current = visible;
  });
}

type UndoAnswer = void | boolean | Promise<void | boolean>;

/**
 * An Undo's time on screen: open until the server's deadline, and spent once the server has
 * refused it, so a late press never leaves it waiting. At the deadline focus moves to what now
 * stands in its place and "The time to undo is over." is read once; after a refusal the notice
 * says why; once it's undone the screen moves focus itself.
 */
function useUndoState(
  undo: { eventId: string; until: string } | null,
  ref: RefObject<HTMLElement | null>,
  onGone: () => void,
) {
  const open = useUndoOpen(undo?.until);
  const [spent, setSpent] = useState<string | null>(null);
  const visible = Boolean(undo && open && undo.eventId !== spent);
  useUndoGone(visible, ref, () => {
    if (!undo) return;
    if (!open) {
      onGone();
      if (undo.eventId !== spent) announce('The time to undo is over.');
    } else if (undo.eventId === spent) {
      onGone();
    }
  });
  const press = async (onUndo: (eventId: string) => UndoAnswer) => {
    if (!undo) return;
    const { eventId } = undo;
    if ((await onUndo(eventId)) === false) setSpent(eventId);
  };
  return { visible, press };
}

/**
 * Focus a row's menu button, the one on screen: the list draws a table from `lg` and cards below
 * it, and both carry the button.
 */
export function focusRowMenu(id: string) {
  const buttons = document.querySelectorAll<HTMLElement>(`[data-row-menu="${CSS.escape(id)}"]`);
  for (const button of buttons) {
    if (button.getClientRects().length > 0) {
      button.focus();
      return;
    }
  }
}

/** The list row's inline Undo, under its menu button (design 3.1): 44 px, named in full. */
export function RowUndoButton({
  title,
  undo,
  name,
  onUndo,
  onGone,
}: {
  title: string;
  undo: CampaignUndo | { eventId: string; until: string; step?: 'pause' | 'end' } | null;
  /** The button's full name when it isn't a campaign's ("Undo switching off THAI20"). */
  name?: string;
  /** False when the server refused it: the Undo goes and focus moves on (`onGone`). */
  onUndo: (eventId: string) => UndoAnswer;
  onGone: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { visible, press } = useUndoState(undo, ref, onGone);
  const step = undo && 'step' in undo && undo.step ? undo.step : 'pause';
  return (
    <div ref={ref}>
      {undo && visible ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-touch"
              className="mt-1 bg-white"
              aria-label={name ?? `Undo ${UNDO_NAMES[step]} ${title}`}
              onClick={() => void press(onUndo)}
            >
              <Undo2 className="size-5" aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Undo</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}

/** The page's and the card's undo strip (F11 2.3's look): "Paused just now." with "Undo pause". */
export function UndoStrip({
  undo,
  words,
  buttonLabel,
  name,
  onUndo,
  onGone,
  className,
}: {
  undo: { eventId: string; until: string } | null;
  words: string;
  buttonLabel: string;
  name?: string;
  /** False when the server refused it: the strip goes and focus moves on (`onGone`). */
  onUndo: (eventId: string) => UndoAnswer;
  onGone: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  // "Undoing…" only when the answer takes longer than 300 ms (design 3.1).
  const slow = useSlowPending(busy);
  const { visible, press } = useUndoState(undo, ref, onGone);
  // A strip that comes with an action fades in over 150 ms; one drawn with the page is just there.
  const drawnWith = useRef(undo && visible ? undo.eventId : null);
  const shown = undo && visible ? undo.eventId : null;
  useMotion(
    (motion) => {
      const strip = ref.current?.firstElementChild;
      if (!strip || motion.reduced || !shown || shown === drawnWith.current) return;
      motion.fromTo(
        strip,
        { opacity: 0 },
        { opacity: 1, duration: 0.15, ease: 'power1.out', clearProps: 'opacity' },
      );
    },
    { scope: ref, dependencies: [shown] },
  );
  return (
    <div ref={ref}>
      {undo && visible ? (
        <div
          className={
            className ??
            'mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tag-3-bg px-4 py-3'
          }
        >
          <p className="flex items-center gap-2 text-body-4 text-neutral-1">
            <Undo2 className="size-4 shrink-0 text-tag-3" aria-hidden />
            {words}
          </p>
          <Button
            type="button"
            variant="outline"
            size="kitchen"
            className="bg-white"
            aria-label={name}
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              setBusy(true);
              void press(onUndo).finally(() => setBusy(false));
            }}
          >
            {slow ? 'Undoing…' : buttonLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
