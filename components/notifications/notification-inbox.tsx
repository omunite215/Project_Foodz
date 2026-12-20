'use client';

import { Check, CheckCheck, Settings } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Route } from 'next';
import { type MouseEvent, type ReactNode, useRef, useState } from 'react';
import {
  listNotificationsAction,
  markAllNotificationsReadAction,
  markNotificationsReadAction,
} from '@/server/modules/notifications/actions';
import type { NoticePage, NoticeView } from '@/server/modules/notifications/service';
import { FormAlert } from '@/components/forms/form-alert';
import { useSlowPending } from '@/components/forms/submit-button';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { type ActionFailure, callAction } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { SURFACE_INBOX, type Surface } from '@/lib/notifications/categories';
import { kindOf } from '@/lib/notifications/kinds';
import {
  EMPTY_WORDS,
  END_WORDS,
  groupByDay,
  INBOX_HREF,
  noticeTime,
  SETTINGS_HREF,
} from '@/lib/notifications/text';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { cn } from '@/lib/utils';
import { KindIcon } from './kind-icon';
import { notificationsChanged } from './use-unread-count';

/*
 * One inbox for the three surfaces (F17 design 2, 6, 7): rows by day, newest first, 20 at a
 * time with "Show older notifications" (a real link, so it works before scripts), mark one or
 * all read, and new notices joining the top live. The words of a notice are text nodes, as
 * sent. The colours are the theme's, so the partner app's dark theme draws it too.
 */

function failureWords(error: ActionFailure): string {
  if (error.code === 'OFFLINE') {
    return "You're offline, so we couldn't mark that as read. Try again when you're back online.";
  }
  if (error.code === 'UNAUTHENTICATED') {
    return "You've been signed out. Sign in to see your notifications.";
  }
  return "We couldn't do that just now. Please try again.";
}

function NoticeRow({
  row,
  timeZone,
  onOpen,
  onMarkRead,
}: {
  row: NoticeView;
  timeZone: string;
  onOpen: (row: NoticeView) => void;
  onMarkRead: (row: NoticeView, button: HTMLButtonElement) => void;
}) {
  const unread = !row.read;
  const time = (
    <time
      dateTime={row.createdAt}
      className="mt-1 block text-body-5 text-muted-foreground lg:order-last lg:mt-0 lg:w-20 lg:shrink-0 lg:text-right"
    >
      {noticeTime(row.createdAt, timeZone)}
    </time>
  );
  const content = (
    <>
      <KindIcon icon={row.icon} unread={unread} />
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            'text-body-4 break-words text-strong',
            unread ? 'font-semibold' : 'font-normal',
          )}
        >
          {unread ? <span className="sr-only">Unread, </span> : null}
          {row.title}
        </p>
        <p className="mt-0.5 text-body-5 break-words whitespace-pre-line text-muted-foreground">
          {row.body}
        </p>
        <span className="lg:hidden">{time}</span>
      </div>
      <span className="hidden lg:contents">{time}</span>
    </>
  );
  const box =
    '-mx-3 flex min-h-14 min-w-0 items-start gap-3 rounded-xl px-3 py-1 md:gap-4 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring';
  return (
    <li
      data-notice={row.id}
      className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 border-b border-border py-3"
    >
      {row.link ? (
        <Link
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a site path, checked by notifyInput
          href={row.link as Route}
          data-notice-link=""
          onClick={() => onOpen(row)}
          className={cn(box, 'hover:bg-muted')}
        >
          {content}
        </Link>
      ) : (
        <div data-notice-link="" tabIndex={-1} className={box}>
          {content}
        </div>
      )}
      {unread ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-touch"
          aria-label={`Mark as read: ${row.title}`}
          onClick={(event) => onMarkRead(row, event.currentTarget)}
          className="text-muted-foreground"
        >
          <Check className="size-5" aria-hidden />
        </Button>
      ) : (
        <span aria-hidden className="size-11" />
      )}
    </li>
  );
}

export function NotificationInbox({
  surface,
  userId,
  initial,
  olderPage,
  asOf,
  timeZone,
  heading,
  emptyAction,
  tone,
}: {
  surface: Surface;
  userId: string;
  /** null: the first read failed (the head stays; the list shows "Try again"). */
  initial: NoticePage | null;
  /** True on a `?before=` page drawn without scripts. */
  olderPage: boolean;
  asOf: string;
  timeZone: string;
  /** The page's h1 and line, drawn by the page in its own style. */
  heading: ReactNode;
  emptyAction?: ReactNode;
  tone?: 'partner';
}) {
  const router = useRouter();
  const [rows, setRows] = useState<NoticeView[]>(initial?.rows ?? []);
  const [next, setNext] = useState(initial?.next ?? null);
  const [unread, setUnread] = useState(initial?.unread ?? 0);
  const [problem, setProblem] = useState<ActionFailure | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const caughtUpRef = useRef<HTMLParagraphElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const slowOlder = useSlowPending(loadingOlder);
  const slowAll = useSlowPending(markingAll);
  const inbox = SURFACE_INBOX[surface] as readonly string[];

  useChannelEvent(channels.user(userId), 'notification.created', (event) => {
    if (event.audience && !inbox.includes(event.audience)) return;
    const type = event.type ?? 'general';
    const row: NoticeView = {
      id: event.id,
      type,
      icon: kindOf(type).icon,
      title: event.title,
      body: event.body,
      link: event.link,
      read: false,
      createdAt: event.createdAt ?? new Date().toISOString(),
    };
    setRows((current) =>
      current.some((item) => item.id === row.id) ? current : [row, ...current],
    );
    setUnread((count) => count + 1);
    announce(`New notification: ${row.title}`);
  });

  useChannelEvent(channels.user(userId), 'notification.read', (event) => {
    if (event.surface !== surface) return;
    const ids = new Set(event.ids ?? []);
    const upTo = event.upTo ? Date.parse(event.upTo) : null;
    let changed = 0;
    setRows((current) =>
      current.map((row) => {
        const hit = ids.has(row.id) || (upTo !== null && Date.parse(row.createdAt) <= upTo);
        if (!hit || row.read) return row;
        changed += 1;
        return { ...row, read: true };
      }),
    );
    if (changed > 0) setUnread((count) => Math.max(0, count - changed));
  });

  const setRead = (ids: Set<string>, read: boolean) =>
    setRows((current) => current.map((row) => (ids.has(row.id) ? { ...row, read } : row)));

  async function markOne(row: NoticeView, quiet: boolean) {
    setRead(new Set([row.id]), true);
    setUnread((count) => Math.max(0, count - 1));
    const outcome = await callAction(() => markNotificationsReadAction({ surface, ids: [row.id] }));
    if (outcome.ok) {
      notificationsChanged();
      return;
    }
    if (quiet) return;
    setRead(new Set([row.id]), false);
    setUnread((count) => count + 1);
    setProblem(outcome.error);
    announce(failureWords(outcome.error));
  }

  function onMarkRead(row: NoticeView, button: HTMLButtonElement) {
    const item = button.closest('li');
    void markOne(row, false);
    // The button leaves; focus stays on the row (its link).
    requestAnimationFrame(() => item?.querySelector<HTMLElement>('[data-notice-link]')?.focus());
  }

  function onOpen(row: NoticeView) {
    if (!row.read) void markOne(row, true);
  }

  async function markAll() {
    const newest = rows[0];
    if (!newest || markingAll) return;
    setMarkingAll(true);
    setProblem(null);
    const outcome = await callAction(() =>
      markAllNotificationsReadAction({ surface, upTo: newest.createdAt }),
    );
    setMarkingAll(false);
    if (!outcome.ok) {
      setProblem(outcome.error);
      announce(failureWords(outcome.error));
      return;
    }
    const upTo = Date.parse(newest.createdAt);
    setRows((current) =>
      current.map((row) => (Date.parse(row.createdAt) <= upTo ? { ...row, read: true } : row)),
    );
    setUnread(0);
    notificationsChanged();
    announce("You're all caught up.");
    requestAnimationFrame(() => caughtUpRef.current?.focus());
  }

  async function showOlder(event: MouseEvent<HTMLAnchorElement>) {
    if (!next || loadingOlder) return;
    event.preventDefault();
    setLoadingOlder(true);
    const outcome = await callAction(() => listNotificationsAction({ surface, before: next }));
    setLoadingOlder(false);
    if (!outcome.ok) {
      setProblem(outcome.error);
      announce(outcome.error.message);
      return;
    }
    const first = outcome.data.rows[0];
    setRows((current) => [
      ...current,
      ...outcome.data.rows.filter((row) => !current.some((item) => item.id === row.id)),
    ]);
    setNext(outcome.data.next);
    if (first) {
      requestAnimationFrame(() =>
        listRef.current
          ?.querySelector<HTMLElement>(`[data-notice="${first.id}"] [data-notice-link]`)
          ?.focus(),
      );
    }
  }

  const empty = initial !== null && rows.length === 0;
  const anyUnread = unread > 0 || rows.some((row) => !row.read);
  const groups = groupByDay(rows, new Date(asOf), timeZone);
  const words = EMPTY_WORDS[surface];

  return (
    <div>
      <div className="md:flex md:items-end md:justify-between md:gap-6">
        {heading}
        <div className="mt-4 flex flex-wrap items-center gap-2 md:mt-0 md:shrink-0">
          {empty || initial === null ? null : anyUnread ? (
            <Button
              type="button"
              variant="outline"
              size="touch"
              aria-busy={markingAll || undefined}
              onClick={() => void markAll()}
            >
              <CheckCheck className="size-5 max-md:hidden" aria-hidden />
              {slowAll ? 'Marking…' : 'Mark all as read'}
            </Button>
          ) : (
            <p
              ref={caughtUpRef}
              tabIndex={-1}
              className="text-body-5 text-muted-foreground focus:outline-none"
            >
              You&apos;re all caught up.
            </p>
          )}
          <Button asChild variant="ghost" size="touch">
            <Link href={SETTINGS_HREF[surface]}>
              <Settings className="size-5 max-md:hidden" aria-hidden />
              Notification settings
            </Link>
          </Button>
        </div>
      </div>

      {problem ? (
        <FormAlert variant="error" tone={tone} className="mt-6" aria-live="polite">
          {failureWords(problem)}
        </FormAlert>
      ) : null}

      {initial === null ? (
        <div className="mt-10">
          <EmptyState
            illustration="warning"
            illustrationSize="compact"
            title="We couldn't load your notifications"
            description="Check your connection and try again."
            action={
              <Button type="button" variant="outline" size="touch" onClick={() => router.refresh()}>
                Try again
              </Button>
            }
          />
        </div>
      ) : empty ? (
        <div className="mt-10">
          <EmptyState
            illustration="notify"
            title={olderPage ? 'Nothing in the last 90 days.' : words.title}
            description={olderPage ? END_WORDS : words.description}
            action={emptyAction}
          />
        </div>
      ) : (
        <div ref={listRef} className="mt-6 md:mt-8">
          {groups.map((group) => (
            <section
              key={group.key}
              aria-labelledby={`day-${group.key}`}
              className="mt-8 first:mt-0"
            >
              <h2 id={`day-${group.key}`} className="mb-1 text-body-4 font-semibold text-strong">
                {group.heading}
              </h2>
              <ul>
                {group.rows.map((row) => (
                  <NoticeRow
                    key={row.id}
                    row={row}
                    timeZone={timeZone}
                    onOpen={onOpen}
                    onMarkRead={onMarkRead}
                  />
                ))}
              </ul>
            </section>
          ))}
          <div className="mt-6 flex flex-col items-center gap-3">
            {next ? (
              <Button
                asChild
                variant="outline"
                size="touch"
                className="w-full md:w-auto"
                aria-busy={loadingOlder || undefined}
              >
                <Link
                  href={`${INBOX_HREF[surface]}?before=${encodeURIComponent(next)}` as Route}
                  onClick={(event) => void showOlder(event)}
                >
                  {slowOlder ? 'Loading…' : 'Show older notifications'}
                </Link>
              </Button>
            ) : (
              <p className="text-center text-body-5 text-muted-foreground">{END_WORDS}</p>
            )}
            {olderPage ? (
              <Link
                href={INBOX_HREF[surface]}
                className="text-body-5 font-medium text-brand-strong underline-offset-4 hover:underline"
              >
                Back to the newest notifications
              </Link>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
