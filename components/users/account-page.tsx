'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CircleCheck,
  Info,
  LogOut,
  Mail,
  MailQuestionMark,
  MonitorSmartphone,
  Phone,
  ShieldBan,
  ShieldCheck,
  ShieldOff,
  UserCog,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { partnerReviewAction } from '@/server/modules/partners/review-actions';
import type { PartnerReview } from '@/server/modules/partners/review-schema';
import type { HistoryPage, UserAccountView } from '@/server/modules/users/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { showBoardNotice } from '@/components/admin/board-notices';
import { useStaffShell } from '@/components/admin/staff-shell-context';
import { BLOCKED_BUTTON_CLASS } from '@/components/forms/submit-button';
import { DecisionDialog, EMPTY_DRAFT } from '@/components/partner-review/decision-dialogs';
import { OnlineLine } from '@/components/partner-review/parts';
import { partnerKeys } from '@/components/partner-review/queries';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { firstNameOf, READ_ONLY_DEMO } from '@/lib/admin/users-text';
import { accountHref, USERS_PATH } from '@/lib/admin/users-url';
import { announce } from '@/lib/announce';
import { isSitePath } from '@/lib/navigation';
import { resultText } from '@/lib/partner-review/text';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { previousRoute } from '@/lib/route-memory';
import { markSessionEnded, useSessionEnded } from '@/lib/session-ended';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { BanPanel, UndoStrip } from './ban-panel';
import { AccountMarks, AccountStatusChip, RoleChip } from './chips';
import { AccountDialog, type AccountDialogKind } from './dialogs/account-dialogs';
import { AccountHistory } from './history';
import { AccountOverview } from './overview';
import { signedOutError, useUserAccount } from './queries';

/*
 * One account (F11 design 2, A87): the person's name as the h1, their status and contact, what
 * this viewer may do, the ban panel when banned, then Overview or History as link tabs. Staff
 * copy uses names; tab titles never carry one (A87.1).
 */

/** "Back to users" returns to the list's last address (F6's route memory). */
const noSubscribe = () => () => {};
function backHrefNow(): Route {
  const previous = previousRoute();
  return previous && /^\/admin\/users(\?|$)/.test(previous) && isSitePath(previous)
    ? previous
    : USERS_PATH;
}
function useBackHref(): Route {
  return useSyncExternalStore(noSubscribe, backHrefNow, () => USERS_PATH);
}

/** A 30 s clock read from the server's time, for the undo strip's words (design 0). */
function useServerClock(asOf: string) {
  const [offset] = useState(() => Date.parse(asOf) - Date.now());
  const [now, setNow] = useState(() => Date.parse(asOf));
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() + offset), 30_000);
    return () => clearInterval(timer);
  }, [offset]);
  return now;
}

/** "Last seen yesterday", "Last seen Nov 2", "Never signed in" (design 2.2). */
function lastSeenLine(words: string): string {
  if (words === 'Never') return 'Never signed in';
  return /^(Today|Yesterday|\d)/.test(words)
    ? `Last seen ${words.charAt(0).toLowerCase()}${words.slice(1)}`
    : `Last seen ${words}`;
}

const SECTION_LINK =
  'relative inline-flex h-12 shrink-0 items-center px-3 text-body-5 font-medium text-neutral-3 hover:text-neutral-1 focus-visible:-outline-offset-2';

function SectionsNav({ userId, view }: { userId: string; view: 'overview' | 'history' }) {
  return (
    <nav
      aria-label="Account sections"
      className="mt-6 flex gap-1 overflow-x-auto border-b border-neutral-6"
    >
      {(['overview', 'history'] as const).map((section) => {
        const current = section === view;
        return (
          <Link
            key={section}
            href={accountHref(userId, section)}
            scroll={false}
            prefetch={false}
            aria-current={current ? 'page' : undefined}
            className={cn(
              SECTION_LINK,
              current &&
                'text-neutral-1 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand-strong',
            )}
          >
            {section === 'overview' ? 'Overview' : 'History'}
          </Link>
        );
      })}
    </nav>
  );
}

type HeaderButton = {
  kind: AccountDialogKind;
  label: string;
  icon: typeof LogOut;
  danger: boolean;
};

function HeaderActions({
  data,
  offline,
  onOpen,
}: {
  data: UserAccountView;
  offline: boolean;
  onOpen: (kind: AccountDialogKind, opener: HTMLElement) => void;
}) {
  const reasonId = useId();
  if (data.ban) return null;
  const a = data.actions;
  const buttons: HeaderButton[] = [];
  if (!data.you && !data.demo) {
    if (a.changeRole && data.kind !== 'partner' && data.kind !== 'applicant')
      buttons.push({ kind: 'changeRole', label: 'Change role', icon: UserCog, danger: false });
    if (a.signOut)
      buttons.push({
        kind: 'signOut',
        label: 'Sign out of all devices',
        icon: LogOut,
        danger: false,
      });
    if (a.ban) buttons.push({ kind: 'ban', label: 'Ban', icon: ShieldBan, danger: true });
  }
  const blockedReason = a.readOnly ? READ_ONLY_DEMO : offline ? "You're offline." : null;
  if (buttons.length === 0 && a.lines.length === 0) return null;
  return (
    <div className="mt-4 xl:mt-0 xl:ml-auto xl:shrink-0">
      {buttons.length > 0 ? (
        <div className="flex flex-col gap-2 md:flex-row md:flex-wrap xl:flex-nowrap xl:justify-end">
          {buttons.map((button) => (
            <Button
              key={button.kind}
              type="button"
              size="kitchen"
              variant="outline"
              aria-disabled={blockedReason ? true : undefined}
              aria-describedby={blockedReason ? reasonId : undefined}
              className={cn(
                'w-full bg-white md:w-auto',
                button.danger &&
                  'border-destructive text-destructive hover:bg-tag-4-bg hover:text-destructive',
                blockedReason && BLOCKED_BUTTON_CLASS,
              )}
              onClick={(event) => {
                if (blockedReason) announce(blockedReason);
                else onOpen(button.kind, event.currentTarget);
              }}
            >
              <button.icon className="size-5" aria-hidden />
              {button.label}
            </Button>
          ))}
        </div>
      ) : null}
      {blockedReason && buttons.length > 0 ? (
        <p id={reasonId} className="mt-2 text-body-5 text-neutral-3 xl:text-right">
          {blockedReason}
        </p>
      ) : null}
      {a.lines.map((line) => (
        <p
          key={line}
          className={cn(
            'flex items-start gap-2 text-body-5 text-neutral-3',
            buttons.length && 'mt-2',
          )}
        >
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            {line}
            {data.you ? (
              <>
                {' '}
                <Link
                  href="/account/security"
                  className="inline-flex min-h-11 items-center font-medium text-neutral-1 underline underline-offset-4"
                >
                  Account settings
                </Link>
              </>
            ) : null}
          </span>
        </p>
      ))}
    </div>
  );
}

function Header({
  data,
  headingRef,
  offline,
  onOpen,
}: {
  data: UserAccountView;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  offline: boolean;
  onOpen: (kind: AccountDialogKind, opener: HTMLElement) => void;
}) {
  const h = data.header;
  return (
    <header className="mt-6 xl:sticky xl:top-14 xl:z-20 xl:-mx-6 xl:flex xl:items-start xl:gap-6 xl:border-b xl:border-neutral-6 xl:bg-white xl:px-6 xl:py-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="font-heading text-title-1 text-neutral-2 outline-none [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid xl:text-h4"
          >
            {h.name}
          </h1>
          <RoleChip kind={h.roleKind} words={h.roleWords} />
          <AccountStatusChip kind={h.statusKind} words={h.statusWords} />
          <AccountMarks demo={data.demo} sample={data.sample} you={data.you} />
        </div>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-body-5 text-neutral-3">
          {h.email ? (
            <span className="inline-flex items-center gap-1.5 [overflow-wrap:anywhere]">
              <Mail className="size-3.5 shrink-0" aria-hidden />
              {h.email}
              {data.masked ? null : h.emailConfirmed ? (
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <CircleCheck className="size-3.5 text-brand-strong" aria-hidden />
                  Confirmed
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <MailQuestionMark className="size-3.5" aria-hidden />
                  Not confirmed
                </span>
              )}
            </span>
          ) : null}
          {data.masked ? null : (
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <Phone className="size-3.5" aria-hidden />
              {h.phoneWords ?? 'No phone'}
            </span>
          )}
        </p>
        <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-body-5 text-neutral-3">
          <span>{h.joinedWords}</span>
          {h.activeNow ? (
            <OnlineLine state="online" words={h.lastSeenWords} />
          ) : (
            <span>{lastSeenLine(h.lastSeenWords)}</span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <MonitorSmartphone className="size-3.5" aria-hidden />
            {h.devicesWords}
          </span>
          {h.twoFactor === null ? null : h.twoFactor ? (
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="size-3.5" aria-hidden />
              Two-factor on
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-neutral-1">
              <ShieldOff className="size-3.5 text-warning-strong" aria-hidden />
              No two-factor
            </span>
          )}
        </p>
      </div>
      <HeaderActions data={data} offline={offline} onOpen={onOpen} />
    </header>
  );
}

interface OpenDialog {
  kind: AccountDialogKind;
  opener: HTMLElement | null;
}

/** F6's suspend dialog, hosted here for "Suspend instead" (A88.6). */
function SuspendInstead({
  partnerId,
  timeZone,
  offline,
  onClose,
  onDone,
}: {
  partnerId: string;
  timeZone: string;
  offline: boolean;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const review = useQuery<PartnerReview>({
    queryKey: partnerKeys.review(partnerId),
    queryFn: async () => {
      const outcome = await callAction(() => partnerReviewAction({ partnerId }));
      if (!outcome.ok) throw new Error(outcome.error.message);
      return outcome.data;
    },
    retry: false,
  });
  if (!review.data) return null;
  const data = review.data;
  return (
    <DecisionDialog
      action="suspend"
      review={data}
      timeZone={timeZone}
      offline={offline}
      draft={draft}
      onDraft={setDraft}
      onClose={onClose}
      onFinished={(action, result) =>
        onDone(resultText(action, data.name, data.firstName, result.wasOnline))
      }
      onSignedOut={markSessionEnded}
      onCheckChanges={() => void review.refetch()}
      onBackToList={onClose}
    />
  );
}

export function AccountPage({
  initial,
  view,
  history,
}: {
  initial: UserAccountView;
  view: 'overview' | 'history';
  history: HistoryPage | null;
}) {
  const shell = useStaffShell();
  const queryClient = useQueryClient();
  const ended = useSessionEnded();
  const online = useOnline();
  const account = useUserAccount(initial, !ended);
  const data = account.data ?? initial;
  const nowMs = useServerClock(data.asOf);
  const backHref = useBackHref();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const banHeadingRef = useRef<HTMLHeadingElement>(null);
  const panelRef = useRef<HTMLHeadingElement>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [suspending, setSuspending] = useState(false);
  const focusNext = useRef<'panel' | 'heading' | null>(null);
  const [appeared, setAppeared] = useState(false);
  const first = firstNameOf(data.header.name);

  if (signedOutError(account.error) && !ended) markSessionEnded();

  const refetch = () => void account.refetch();
  useChannelEvent(
    ended ? null : data.kind === 'staff' ? channels.usersStaff : channels.users,
    'users.changed',
    (event) => {
      if (event.id === data.id) refetch();
    },
  );

  // After a ban the panel's h2 takes focus; after an end, the h1 (design 3.1).
  const hasBan = data.ban !== null;
  useEffect(() => {
    const next = focusNext.current;
    if (!next || dialog) return;
    if (next === 'panel' && !hasBan) return;
    if (next === 'heading' && hasBan) return;
    (next === 'panel' ? banHeadingRef.current : headingRef.current)?.focus();
    focusNext.current = null;
  }, [dialog, hasBan]);

  // Switching section moves focus to the panel's heading (design 2.1).
  const lastView = useRef(view);
  useEffect(() => {
    if (lastView.current === view) return;
    lastView.current = view;
    (view === 'history' ? panelRef.current : document.getElementById('overview-title'))?.focus();
  }, [view]);

  const open = (kind: AccountDialogKind, opener: HTMLElement | null) => setDialog({ kind, opener });
  const lastUpdated = online
    ? null
    : new Date(account.dataUpdatedAt || Date.parse(data.asOf))
        .toLocaleTimeString('en-US', {
          timeZone: shell.timeZone,
          hour: 'numeric',
          minute: '2-digit',
        })
        .replace(' AM', ' am')
        .replace(' PM', ' pm');

  return (
    <AdminPage title="Users" titleAs="p">
      {/* Review P6: below xl the header, panel, nav and Overview share one 760 px column. */}
      <div className="mx-auto w-full max-w-[792px] px-4 pb-12 lg:px-6 xl:max-w-[1200px]">
        <div className="pt-6">
          <Button asChild variant="outline" size="touch" className="bg-white">
            <Link href={backHref}>
              <ArrowLeft className="size-4" aria-hidden />
              Back to users
            </Link>
          </Button>
        </div>
        <Header data={data} headingRef={headingRef} offline={!online} onOpen={open} />
        {data.ban ? (
          <>
            <BanPanel
              ban={data.ban}
              firstName={first}
              readOnly={data.actions.readOnly}
              canLift={data.actions.lift}
              canChange={data.actions.change}
              canCancel={data.actions.cancelPending}
              headingRef={banHeadingRef}
              appeared={appeared}
              offline={!online}
              lastUpdated={lastUpdated}
              onOpen={open}
            />
            {data.actions.readOnly ? null : (
              <UndoStrip
                ban={data.ban}
                firstName={first}
                nowMs={nowMs}
                headingRef={banHeadingRef}
                onUndo={(opener) => open('undo', opener)}
              />
            )}
          </>
        ) : null}
        <SectionsNav userId={data.id} view={view} />
        <div className="mt-6">
          {view === 'history' ? (
            <AccountHistory
              userId={data.id}
              initial={history}
              enabled={!ended}
              headingRef={panelRef}
            />
          ) : (
            <section aria-labelledby="overview-title">
              <h2 id="overview-title" tabIndex={-1} className="sr-only">
                Overview
              </h2>
              <AccountOverview view={data} />
            </section>
          )}
        </div>
      </div>
      {dialog && !ended ? (
        <AccountDialog
          key={dialog.kind}
          kind={dialog.kind}
          userId={data.id}
          name={data.header.name}
          initial={data}
          timeZone={shell.timeZone}
          from="account"
          onSuspendInstead={
            data.kind === 'partner' && data.overview.deliveries
              ? () => {
                  setDialog(null);
                  setSuspending(true);
                }
              : null
          }
          onClose={() => setDialog(null)}
          onCloseFocus={() => {
            const opener = dialog.opener;
            if (opener?.isConnected) {
              opener.focus();
              return true;
            }
            return false;
          }}
          onDone={(done) => {
            setDialog(null);
            focusNext.current = done.focus;
            if (done.ban) setAppeared(true);
            void account.refetch();
            void queryClient.invalidateQueries({ queryKey: ['users', 'history', data.id] });
            showBoardNotice(
              done.notice,
              done.ban
                ? {
                    action: {
                      label: 'Undo',
                      onSelect: () => setDialog({ kind: 'undo', opener: null }),
                    },
                  }
                : {},
            );
          }}
        />
      ) : null}
      {suspending && data.overview.deliveries && !ended ? (
        <SuspendInstead
          partnerId={data.overview.deliveries.partnerId}
          timeZone={shell.timeZone}
          offline={!online}
          onClose={() => setSuspending(false)}
          onDone={(text) => {
            setSuspending(false);
            showBoardNotice(text);
            refetch();
          }}
        />
      ) : null}
    </AdminPage>
  );
}
