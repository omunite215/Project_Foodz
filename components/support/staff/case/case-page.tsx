'use client';

import {
  Bike,
  Flag,
  HandCoins,
  Info,
  LifeBuoy,
  MessageCircleQuestion,
  Scale,
  ShieldCheck,
  ShieldBan,
  Siren,
  UserRound,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  caseAction,
  releaseCaseAction,
  takeCaseAction,
} from '@/server/modules/support/staff-actions';
import { AdminPage } from '@/components/admin/admin-page';
import { showBoardNotice } from '@/components/admin/board-notices';
import { AccountDialog } from '@/components/users/dialogs/account-dialogs';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { BackLink } from '@/components/account/back-link';
import { CustomerFeedbackSection } from '@/components/board/detail/customer-feedback';
import { StaffTimeline } from '@/components/board/detail/staff-timeline';
import { FormAlert } from '@/components/forms/form-alert';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { caseStatusChipText } from '@/lib/admin/case-history';
import {
  caseTitle,
  firstName,
  holderWords,
  isOpenStatus,
  KIND_CHIPS,
  STATUS_CHIPS,
} from '@/lib/admin/support-text';
import { announce } from '@/lib/announce';
import { clockOf } from '@/lib/help-text';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { useMinuteClock } from '@/lib/use-minute-clock';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { type CasePageView, type FullCaseView, isFullCase } from '../case-types';
import { type CaseDialogKind, CaseDialogs } from '../dialogs/case-dialogs';
import { CaseHistory } from './case-history';
import { DueBlock } from '../queue/due-block';
import {
  CARD,
  CourierPanel,
  CustomerPanel,
  IncidentBlock,
  MessagesBlock,
  MoneyBlock,
  NotesBlock,
  OrderHelpBlock,
  OtherCases,
  ReportBlock,
  RequestBlock,
  route,
  TimesBlock,
} from './case-blocks';

/*
 * The case page (F10 design 3.6 to 3.14): the header with its holder line and decision bar, the
 * claim and conversation on the left, the evidence on the right from xl, one column below in
 * A84.1's order. Live on `support.changed` for this case; a real case read by the demo admin
 * keeps only kind, status, due and order number.
 */

const KIND_ICONS = {
  REFUND: HandCoins,
  ORDER_HELP: LifeBuoy,
  ABOUT_COURIER: Flag,
  FROM_COURIER: Bike,
};
const CHIP =
  'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-body-5 font-medium text-neutral-1';

export function CasePage({ initial }: { initial: CasePageView }) {
  const shell = useStaffShell();
  // The server's render is the first view, and every fresh render (a router refresh) replaces it.
  const [shown, setShown] = useState({ from: initial, view: initial });
  if (shown.from !== initial) setShown({ from: initial, view: initial });
  const view = shown.view;
  const caseId = initial.caseId;
  // Each read stands alone: one held up in Next's action queue never delays the next. A read
  // started later wins, so an older answer arriving last can't put back a stale case.
  const started = useRef(0);
  const applied = useRef(0);
  const readOnce = async () => {
    started.current += 1;
    const mine = started.current;
    const outcome = await callAction(() => caseAction({ caseId }));
    if (!outcome.ok || mine < applied.current) return;
    applied.current = mine;
    setShown((current) => ({ ...current, view: outcome.data }));
  };
  const readOnceRef = useRef(readOnce);
  useEffect(() => {
    readOnceRef.current = readOnce;
  });
  const read = () => readOnceRef.current();
  // The badge and queue refresh on the action's own `support.changed`; reading them again here
  // only queues more work in front of the case read.
  const refetch = () => read();
  useChannelEvent(
    shell.readOnly ? channels.supportDemo : channels.support,
    'support.changed',
    (event) => {
      if (event.caseId === caseId) void read();
    },
  );
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void read();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
    // The read lives in a ref.
    // oxlint-disable-next-line react/exhaustive-deps
  }, []);

  return (
    <AdminPage title={`Case ${view.number}`}>
      <div className="px-4 pt-4 pb-10 lg:px-6">
        <BackLink href="/admin/support">Support</BackLink>
        {isFullCase(view) ? <FullCase view={view} refetch={refetch} /> : <MaskedCase view={view} />}
      </div>
    </AdminPage>
  );
}

function MaskedCase({ view }: { view: Exclude<CasePageView, FullCaseView> }) {
  return (
    <div className="mt-6 space-y-6">
      <header className={CARD}>
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn(CHIP, 'bg-neutral-7')}>{KIND_CHIPS[view.kind]}</span>
          <span className={cn(CHIP, 'bg-neutral-7')}>{STATUS_CHIPS[view.status]}</span>
        </div>
        <p className="mt-3 font-heading text-title-2 text-neutral-1">Order {view.orderNumber}</p>
        <DueBlock due={view.due} className="mt-4" />
        <p className="mt-4 text-body-5 text-neutral-3">Read-only in the demo</p>
      </header>
      <section aria-label="Case details" className={CARD}>
        <p className="text-body-5 text-neutral-3">Hidden for demo staff</p>
      </section>
    </div>
  );
}

function FullCase({ view, refetch }: { view: FullCaseView; refetch: () => Promise<void> }) {
  const shell = useStaffShell();
  const online = useOnline();
  const [dialog, setDialog] = useState<CaseDialogKind | null>(null);
  const [undoBan, setUndoBan] = useState<{ userId: string; name: string } | null>(null);
  const [couponId, setCouponId] = useState<string | null>(null);
  const [race, setRace] = useState<string | null>(null);
  const [takeOver, setTakeOver] = useState<{ name: string; next: CaseDialogKind | null } | null>(
    null,
  );
  const [holding, setHolding] = useState(false);
  // Between a done action and the case read after it: the bar can't be pressed (design 3.15).
  const [settling, setSettling] = useState(false);
  const focusOutcome = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const outcomeRef = useRef<HTMLHeadingElement>(null);
  const statusRef = useRef<HTMLSpanElement>(null);
  const raceRef = useRef<HTMLDivElement>(null);
  const timeZone = shell.timeZone;
  const clock = (iso: string) => clockOf(iso, timeZone);
  const actions = view.actions;
  const readOnly = actions.readOnly;
  const inert = readOnly || !online || settling;
  const open = isOpenStatus(view.status);
  const mine =
    view.holder?.name !== undefined &&
    view.holder?.id !== undefined &&
    !actions.take &&
    actions.release;
  const heldByOther = view.holder !== null && !mine;
  const first = firstName(view.customer.name);
  const sentAt = view.history[0]?.at ?? null;
  // The timeline and feedback word times from the minute clock (never Date during render).
  const now = new Date(useMinuteClock());

  // The case read back after an action: a refund decision's heading takes focus; a report's
  // decision, a close or a question focuses the status.
  const decided = Boolean(view.money.decision);
  useEffect(() => {
    if (settling || !focusOutcome.current) return;
    focusOutcome.current = false;
    requestAnimationFrame(() => ((decided && outcomeRef.current) || statusRef.current)?.focus());
  }, [settling, decided]);

  const take = async (force: boolean) => {
    if (holding) return false;
    setHolding(true);
    const outcome = await callAction(() =>
      takeCaseAction({ caseId: view.caseId, caseVersion: view.version, takeOver: force }),
    );
    setHolding(false);
    if (outcome.ok) {
      if (outcome.data.boardNotice) showBoardNotice(outcome.data.boardNotice);
      setRace(null);
      await refetch();
      return true;
    }
    const error = outcome.error;
    if (error.code === 'CASE_HELD' && typeof error.details?.holderName === 'string') {
      setTakeOver({ name: error.details.holderName, next: null });
      return false;
    }
    const words = typeof error.details?.words === 'string' ? error.details.words : error.message;
    setRace(words);
    announce(words);
    requestAnimationFrame(() => raceRef.current?.focus());
    await refetch();
    return false;
  };

  const release = async () => {
    if (holding) return;
    setHolding(true);
    const outcome = await callAction(() =>
      releaseCaseAction({ caseId: view.caseId, caseVersion: view.version }),
    );
    setHolding(false);
    if (outcome.ok) showBoardNotice(outcome.data.boardNotice ?? `Released case ${view.number}.`);
    else setRace(outcome.error.message);
    await refetch();
  };

  /** Deciding on someone else's case asks to take it over first (A71.2), unless they're idle. */
  const openDialog = (kind: CaseDialogKind, element: HTMLElement | null) => {
    opener.current = element;
    if (heldByOther && view.holder && !view.holder.idle) {
      setTakeOver({ name: view.holder.name, next: kind });
      return;
    }
    setDialog(kind);
  };

  const button = (
    kind: CaseDialogKind,
    label: string,
    icon: typeof Scale | null,
    variant: 'default' | 'outline' | 'danger-outline' = 'default',
  ) => {
    const Icon = icon;
    return (
      <Button
        key={kind}
        type="button"
        size="kitchen"
        variant={variant === 'default' ? 'default' : 'outline'}
        aria-disabled={inert || undefined}
        className={cn(
          variant !== 'default' && 'bg-white',
          variant === 'danger-outline' &&
            'border-destructive text-destructive hover:text-destructive',
          inert && 'cursor-not-allowed opacity-60',
        )}
        onClick={(event) => {
          if (readOnly || settling) return;
          if (!online) {
            announce("You're offline.");
            return;
          }
          openDialog(kind, event.currentTarget);
        }}
      >
        {Icon ? <Icon className="size-5" aria-hidden /> : null}
        {label}
      </Button>
    );
  };

  const neverPaid = view.request?.kind === 'never-arrived' && view.request.paidCourier === false;
  const barButtons = (() => {
    if (actions.ownCase) return [];
    const list = [];
    if (actions.decide)
      list.push(button(neverPaid ? 'nothing-owed' : 'decide-refund', 'Decide', Scale));
    if (actions.ask)
      list.push(button('ask-customer', 'Ask the customer', MessageCircleQuestion, 'outline'));
    if (actions.cancelOrder)
      list.push(button('cancel-order', 'Cancel the order', null, 'danger-outline'));
    if (actions.cantCancel) list.push(button('cant-cancel', "Can't cancel", null, 'outline'));
    if (actions.replyAndClose && !actions.cancelOrder)
      list.push(button('reply-and-close', 'Reply and close', null));
    if (actions.decideReport) list.push(button('decide-report', 'Decide', Scale));
    if (actions.closeReport) list.push(button('close-report', 'Close', null));
    return list;
  })();
  const bar = (
    <div className="flex flex-wrap items-center gap-3">
      {actions.ownCase ? (
        <FormAlert variant="info" icon={Info}>
          You filed this case, so someone else decides it.
        </FormAlert>
      ) : null}
      {barButtons}
      {view.status === 'NEEDS_INFO' ? (
        <p className="text-body-5 text-neutral-3">
          Waiting for {first}&apos;s answer. You can still reply below.
        </p>
      ) : null}
      {settling ? <output className="text-body-5 text-neutral-3">Updating the case…</output> : null}
      {readOnly ? <p className="text-body-5 text-neutral-3">Read-only in the demo</p> : null}
      {!online && barButtons.length > 0 ? (
        <p className="text-body-5 text-neutral-3">You&apos;re offline.</p>
      ) : null}
    </div>
  );
  const hasBar = barButtons.length > 0 || view.status === 'NEEDS_INFO' || actions.ownCase;
  const barBelow = hasBar ? (
    <div className="mt-5 border-t border-neutral-6 pt-5 xl:hidden">{bar}</div>
  ) : null;
  const retry = actions.retry && !readOnly ? () => openDialog('retry-refund', null) : null;
  const creditInstead =
    actions.creditInstead && !readOnly ? () => openDialog('credit-instead', null) : null;

  const left = (
    <>
      <RequestBlock
        view={view}
        timeZone={timeZone}
        outcomeRef={outcomeRef}
        bar={barBelow}
        onRetry={retry}
        onCreditInstead={creditInstead}
      />
      <ReportBlock view={view} timeZone={timeZone} bar={barBelow} />
      <IncidentBlock view={view} timeZone={timeZone} bar={barBelow} />
      <OrderHelpBlock view={view} bar={barBelow} />
      <MessagesBlock view={view} timeZone={timeZone} canReply={actions.reply} onChanged={refetch} />
      <NotesBlock view={view} timeZone={timeZone} canNote={actions.note} onChanged={refetch} />
    </>
  );
  const evidence = (
    <>
      <MoneyBlock view={view} />
      <TimesBlock view={view} timeZone={timeZone} />
      {/* A72.1: F5's timeline for the order, always (its own h2 names it). */}
      <div className={CARD}>
        {view.timeline.length > 0 ? (
          <StaffTimeline entries={view.timeline} now={now} timeZone={timeZone} headingLevel="h2" />
        ) : (
          <>
            <h2 className="text-body-3 font-semibold text-neutral-1">Timeline</h2>
            <p className="mt-2 text-body-5 text-neutral-3">Nothing recorded on this order yet.</p>
          </>
        )}
        {/* F11 (A95.1): the case's own lines, such as a release when its holder lost access. */}
        <CaseHistory history={view.history} now={now} timeZone={timeZone} />
      </div>
      {view.feedback ? (
        <section className={CARD} aria-label="Customer feedback">
          <CustomerFeedbackSection
            feedback={view.feedback}
            level="h2"
            timeZone={timeZone}
            now={now}
            offline={!online}
            onChanged={() => void refetch()}
            onSignedOut={() => undefined}
          />
        </section>
      ) : null}
      <CourierPanel view={view} timeZone={timeZone} />
      <CustomerPanel
        view={view}
        timeZone={timeZone}
        canRemoveCredit={shell.user.role === 'admin' && !readOnly}
        onRemoveCredit={(id) => {
          setCouponId(id);
          openDialog('remove-credit', null);
        }}
        onBan={readOnly ? null : (trigger) => openDialog('ban-customer', trigger)}
      />
      <OtherCases view={view} />
    </>
  );

  const Icon = KIND_ICONS[view.kind];
  const refund = view.money.refund;
  return (
    <>
      <header className={cn(CARD, 'mt-6')}>
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn(CHIP, 'bg-neutral-7')}>
            <Icon className="size-3.5" aria-hidden />
            {KIND_CHIPS[view.kind]}
          </span>
          <span
            ref={statusRef}
            tabIndex={-1}
            className={cn(
              CHIP,
              'bg-neutral-7 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            )}
          >
            {/* F11 A92.1: a report upheld with a ban reads "Upheld · banned". */}
            {caseStatusChipText(view.status, view.history)}
          </span>
          {refund && view.money.paidWith === 'card' ? (
            <span className={cn(CHIP, refund.state === 'failed' ? 'bg-tag-4-bg' : 'bg-neutral-7')}>
              {refund.state === 'failed'
                ? 'Refund failed'
                : refund.state === 'succeeded'
                  ? 'Refunded'
                  : 'Refund pending'}
            </span>
          ) : null}
          {view.urgent ? (
            <span className={cn(CHIP, 'bg-tag-4-bg')}>
              <Siren className="size-3.5 text-destructive" aria-hidden />
              Urgent
            </span>
          ) : null}
          {view.customer.banned ? (
            // F11 4.2 (X6.1): filed by a customer whose account is banned.
            <span className={cn(CHIP, 'bg-tag-4-bg')}>
              <ShieldBan className="size-3 text-destructive" aria-hidden />
              Account banned
            </span>
          ) : null}
        </div>
        <h2 className="mt-3 font-heading text-title-2 leading-tight text-neutral-1">
          {caseTitle(view.kind, {
            customer: view.customer.name,
            courier: view.courier?.name ?? null,
            orderNumber: view.orderNumber,
            incident: view.incident?.kindWords ?? null,
            cancel: view.orderHelp?.kind === 'cancel',
          })}
        </h2>
        <p className="mt-1 text-body-5 text-neutral-3 tabular-nums">
          {sentAt ? `Sent ${clock(sentAt)} · ` : ''}
          <Link
            href={route(`/admin/orders/${view.orderId}`, '/admin/orders')}
            className="underline underline-offset-4"
          >
            Order {view.orderNumber}
          </Link>
        </p>
        <DueBlock due={view.due} className="mt-4" failed={refund?.state === 'failed'} />
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-body-4 text-neutral-1">
          {view.needsAdmin ? (
            <span className={cn(CHIP, 'bg-tag-3-bg')}>
              <ShieldCheck className="size-3.5 text-tag-3" aria-hidden />
              Needs an admin
            </span>
          ) : null}
          {view.holder ? null : <UserRound className="size-4 text-neutral-3" aria-hidden />}
          <span>{holderWords(view.holder ? { ...view.holder, mine } : null, clock)}</span>
          {open && !readOnly ? (
            mine ? (
              <Button
                type="button"
                variant="outline"
                size="touch"
                className="bg-white"
                onClick={() => void release()}
              >
                Release
              </Button>
            ) : heldByOther && view.holder ? (
              <Button
                type="button"
                variant="outline"
                size="touch"
                className="bg-white"
                onClick={() => {
                  if (view.holder?.idle) void take(true);
                  else setTakeOver({ name: view.holder?.name ?? '', next: null });
                }}
              >
                Take over
              </Button>
            ) : actions.take ? (
              <Button type="button" size="kitchen" onClick={() => void take(false)}>
                Take
              </Button>
            ) : null
          ) : null}
        </div>
        <div ref={raceRef} tabIndex={-1} className="focus:outline-none">
          {race ? (
            <FormAlert variant="info" className="mt-3">
              {race}
            </FormAlert>
          ) : null}
        </div>
        {hasBar ? (
          <div className="mt-5 hidden border-t border-neutral-6 pt-5 xl:block">{bar}</div>
        ) : null}
      </header>
      <div className="mt-6 xl:grid xl:grid-cols-[minmax(0,1fr)_400px] xl:items-start xl:gap-8">
        <div className="mx-auto w-full max-w-[760px] space-y-6 xl:mx-0 xl:max-w-none">{left}</div>
        <div className="mx-auto mt-6 w-full max-w-[760px] space-y-6 xl:mx-0 xl:mt-0 xl:max-w-none">
          <h2 className="sr-only">Evidence</h2>
          {evidence}
        </div>
      </div>
      <CaseDialogs
        view={view}
        open={dialog}
        couponId={couponId}
        timeZone={timeZone}
        onClose={() => {
          setDialog(null);
          requestAnimationFrame(() => opener.current?.focus());
        }}
        onDone={(done) => {
          // Focus stays on the pressed button, which can't be pressed again, until the case
          // reads back; then it moves to the outcome (design 3.15). The notice waits for the read
          // too, so "Report upheld" never sits over a case still "In review" (F11 review S3).
          setSettling(true);
          setDialog(null);
          requestAnimationFrame(() => opener.current?.focus());
          const undo = done.undoBan;
          void refetch().finally(() => {
            focusOutcome.current = true;
            setSettling(false);
            if (done.boardNotice) {
              showBoardNotice(
                done.boardNotice,
                undo ? { action: { label: 'Undo', onSelect: () => setUndoBan(undo) } } : {},
              );
            }
          });
        }}
      />
      {undoBan ? (
        <AccountDialog
          kind="undo"
          userId={undoBan.userId}
          name={undoBan.name}
          initial={null}
          timeZone={timeZone}
          onClose={() => setUndoBan(null)}
          onDone={(done) => {
            void refetch()
              .catch(() => undefined)
              .then(() => {
                setUndoBan(null);
                showBoardNotice(done.notice);
                return undefined;
              });
          }}
        />
      ) : null}
      <AlertDialog
        open={takeOver !== null}
        onOpenChange={(next) => {
          if (!next) setTakeOver(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>{takeOver?.name} has this case. Take it over?</AlertDialogTitle>
          <AlertDialogDescription>{takeOver?.name} will be told.</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              type="button"
              size="touch"
              onClick={() => {
                const after = takeOver?.next ?? null;
                setTakeOver(null);
                void take(true).then((ok) => {
                  if (ok && after) setDialog(after);
                  return ok;
                });
              }}
            >
              Take over
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
