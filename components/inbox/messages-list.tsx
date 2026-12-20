'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Eye, WifiOff } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { messagesListAction } from '@/server/modules/contact/actions';
import type { MessageRow, MessagesPage, MessagesQueryShape } from '@/server/modules/contact/schema';
import { AdminPage } from '@/components/admin/admin-page';
import {
  ListPager,
  ListSearch,
  ListTabs,
  OFFLINE_LIST_WORDS,
  pushAddress,
  ResultsBox,
  ToolbarSelect,
} from '@/components/admin/list-kit';
import { BusyBar, useSkeletonFlag } from '@/components/admin/list-parts';
import { FormAlert } from '@/components/forms/form-alert';
import { EmptyState } from '@/components/states/empty-state';
import { DUE_EDGE, DueBlock } from '@/components/support/staff/queue/due-block';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import {
  MESSAGE_TAB_LABELS,
  messageCountWords,
  messageHref,
  messagesHref,
  messagesQueryFrom,
} from '@/lib/admin/messages-url';
import { CONTACT_TOPICS, TOPIC_LABELS } from '@/lib/contact-topics';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import {
  DemoChip,
  HolderLine,
  MessageStatusChip,
  ReplyFailedChip,
  staffWhen,
  TopicChip,
} from './chips';

/*
 * The staff inbox (F14 design 2): the address holds the list, so tabs, the topic, search and the
 * pager change it in place. Open is sorted by due time, urgent first; the server's first page
 * comes with the HTML, later ones from `messagesListAction`, refreshed on focus and every minute.
 */

const TABS = ['open', 'mine', 'closed', 'spam'] as const;

const sameQuery = (a: MessagesQueryShape, b: MessagesQueryShape) =>
  a.tab === b.tab && a.topic === b.topic && a.q === b.q && a.page === b.page;

async function readMessages(query: MessagesQueryShape) {
  const outcome = await callAction(() => messagesListAction(query));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.data;
}

const navigate = (next: MessagesQueryShape, mode: 'push' | 'replace' = 'push') =>
  pushAddress(messagesHref(next), mode);

const EMPTY: Record<MessagesQueryShape['tab'], { title: string; description: string }> = {
  open: { title: 'Nothing waiting', description: 'New messages from the contact form show here.' },
  mine: {
    title: "You're not working on any messages",
    description: 'Take a message from Open and it shows here until it is closed.',
  },
  closed: { title: 'No closed messages', description: 'Closed messages stay here for a year.' },
  spam: { title: 'No spam', description: 'Messages you move to Spam show here for 30 days.' },
};

function MessageLink({ row }: { row: MessageRow }) {
  return (
    <Link
      href={messageHref(row.id)}
      className="font-medium text-neutral-1 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
    >
      <span className="sr-only">Message {row.number} from </span>
      {row.senderName}
    </Link>
  );
}

function RowChips({ row }: { row: MessageRow }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      <MessageStatusChip status={row.status} words={row.statusWords} />
      {row.replyFailed ? <ReplyFailedChip /> : null}
      {row.demo ? <DemoChip /> : null}
    </div>
  );
}

function DueCell({ row }: { row: MessageRow }) {
  if (row.status === 'CLOSED' || row.status === 'SPAM') {
    return <p className="text-body-5 text-neutral-3">{row.due.words}</p>;
  }
  return <DueBlock due={row.due} />;
}

export function MessagesList({ initial }: { initial: MessagesPage }) {
  const params = useSearchParams();
  const query = messagesQueryFrom(params);
  const online = useOnline();
  const seed = sameQuery(initial.query, query) ? initial : undefined;
  const list = useQuery<MessagesPage>({
    queryKey: ['inbox', 'list', query],
    queryFn: () => readMessages(query),
    initialData: seed,
    initialDataUpdatedAt: seed ? Date.parse(seed.serverNow) : undefined,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
    retry: false,
  });
  const page = list.data ?? initial;
  const pending = list.isFetching && !sameQuery(page.query, query);
  const skeleton = useSkeletonFlag(pending && list.isPlaceholderData);

  const topicOptions = [
    { value: 'all', label: 'All topics' },
    ...CONTACT_TOPICS.map((topic) => ({ value: topic, label: TOPIC_LABELS[topic] })),
  ];

  let results;
  if (list.isError && !list.data) {
    results = (
      <ResultsBox>
        <EmptyState
          illustration="warning"
          title="We couldn't load the messages"
          description="Check your connection and try again."
          action={
            <Button type="button" size="touch" onClick={() => void list.refetch()}>
              Try again
            </Button>
          }
        />
      </ResultsBox>
    );
  } else if (page.rows.length === 0 && !pending) {
    const searching = query.q !== '' || query.topic !== null;
    results = (
      <ResultsBox>
        <EmptyState
          illustration={searching ? 'searching' : 'noData'}
          title={searching ? 'No messages match' : EMPTY[query.tab].title}
          description={
            searching
              ? 'Try a name, an email address, a phone number or a message number.'
              : EMPTY[query.tab].description
          }
          action={
            searching ? (
              <Button
                type="button"
                variant="outline"
                size="touch"
                onClick={() => navigate({ ...query, q: '', topic: null, page: 1 })}
              >
                Clear filters
              </Button>
            ) : undefined
          }
        />
      </ResultsBox>
    );
  } else {
    results = (
      <>
        <div className="relative hidden overflow-hidden rounded-2xl border border-neutral-6 bg-white lg:block">
          {list.isFetching && !skeleton ? <BusyBar /> : null}
          <table className="w-full table-fixed" aria-busy={skeleton || undefined}>
            <caption className="sr-only">
              {MESSAGE_TAB_LABELS[query.tab]} messages,{' '}
              {query.tab === 'open' || query.tab === 'mine' ? 'soonest due first' : 'newest first'},{' '}
              {messageCountWords(page.total)}
            </caption>
            <thead className="bg-neutral-7">
              <tr>
                {['Message', 'Topic', 'Due', 'State', 'Working on it'].map((label, index) => (
                  <th
                    key={label}
                    scope="col"
                    className={cn(
                      'h-11 px-3 text-left text-body-5 font-medium text-neutral-3',
                      ['w-[36%] pl-4', 'w-[14%]', 'w-[18%]', 'w-[18%]', 'w-[14%]'][index],
                    )}
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {skeleton
                ? Array.from({ length: 6 }, (_, index) => (
                    <tr key={index} aria-hidden className="border-t border-neutral-6">
                      {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label */}
                      <td colSpan={5} className="px-4 py-4">
                        <div className="h-6 rounded bg-neutral-7 motion-safe:animate-skeleton" />
                      </td>
                    </tr>
                  ))
                : page.rows.map((row) => (
                    <tr
                      key={row.id}
                      className={cn(
                        'border-t border-l-4 border-t-neutral-6 align-top',
                        DUE_EDGE[row.due.tone],
                      )}
                    >
                      <td className="py-4 pr-3 pl-4">
                        <p className="flex items-baseline gap-2">
                          <MessageLink row={row} />
                          <span className="text-body-5 text-neutral-3 tabular-nums">
                            #{row.number}
                          </span>
                        </p>
                        <p className="mt-1 line-clamp-2 text-body-5 text-neutral-3">
                          {row.preview}
                        </p>
                        <p className="mt-1 text-body-5 text-neutral-4">
                          {staffWhen(row.receivedAt)}
                          {row.replyCount > 0
                            ? ` · ${row.replyCount} ${row.replyCount === 1 ? 'reply' : 'replies'}`
                            : ''}
                        </p>
                      </td>
                      <td className="px-3 py-4">
                        <TopicChip topic={row.topic} urgent={row.urgent} />
                      </td>
                      <td className="px-3 py-4">
                        <DueCell row={row} />
                      </td>
                      <td className="px-3 py-4">
                        <RowChips row={row} />
                      </td>
                      <td className="px-3 py-4">
                        <HolderLine holder={row.holder} />
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
        <ul className="space-y-3 lg:hidden" aria-busy={skeleton || undefined}>
          {skeleton
            ? Array.from({ length: 4 }, (_, index) => (
                <li
                  key={index}
                  className="h-36 rounded-2xl bg-neutral-7 motion-safe:animate-skeleton"
                />
              ))
            : page.rows.map((row) => (
                <li
                  key={row.id}
                  className={cn(
                    'space-y-3 rounded-2xl border border-l-4 border-neutral-6 bg-white p-4',
                    DUE_EDGE[row.due.tone],
                  )}
                >
                  <div className="flex flex-wrap gap-1.5">
                    <TopicChip topic={row.topic} urgent={row.urgent} />
                    <RowChips row={row} />
                  </div>
                  <p className="flex items-baseline gap-2 text-body-4">
                    <MessageLink row={row} />
                    <span className="text-body-5 text-neutral-3 tabular-nums">#{row.number}</span>
                  </p>
                  <p className="line-clamp-2 text-body-5 text-neutral-3">{row.preview}</p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <DueCell row={row} />
                    <HolderLine holder={row.holder} />
                  </div>
                </li>
              ))}
        </ul>
      </>
    );
  }

  return (
    <AdminPage title="Messages">
      <div className="space-y-6 px-4 pt-4 pb-10 lg:px-6">
        {page.readOnly ? (
          <FormAlert variant="info" icon={Eye}>
            Read-only in the demo. You see the sample messages; replies and changes are off.
          </FormAlert>
        ) : (
          <p className="text-body-5 text-neutral-3">
            Messages from the contact form. Take one to answer it; replies go by email.
          </p>
        )}
        <section aria-label="Messages" className="space-y-4">
          <ListTabs
            label="Message list"
            current={query.tab}
            tabs={TABS.map((tab) => {
              const count = page.counts[tab];
              return {
                key: tab,
                label: MESSAGE_TAB_LABELS[tab],
                count,
                href: messagesHref({ ...query, tab, page: 1 }),
                name: `${MESSAGE_TAB_LABELS[tab]}, ${messageCountWords(count)}`,
                menuText: `${MESSAGE_TAB_LABELS[tab]} (${count})`,
              };
            })}
          />
          {!online && pending ? (
            <FormAlert variant="info" icon={WifiOff}>
              {OFFLINE_LIST_WORDS}
            </FormAlert>
          ) : null}
          <div className="flex flex-wrap items-end gap-3">
            <ListSearch
              label="Search messages"
              value={query.q}
              onSearch={(q) => navigate({ ...query, q, page: 1 }, 'replace')}
            />
            <ToolbarSelect
              label="Topic"
              className="w-full md:w-64"
              value={query.topic ?? 'all'}
              options={topicOptions}
              onChange={(value) =>
                navigate({
                  ...query,
                  topic: CONTACT_TOPICS.find((topic) => topic === value) ?? null,
                  page: 1,
                })
              }
            />
          </div>
          <div>{results}</div>
          <ListPager
            page={page.page}
            pageCount={page.pageCount}
            pageSize={page.pageSize}
            total={page.total}
            hrefFor={(target) => messagesHref({ ...query, page: target })}
          />
        </section>
      </div>
    </AdminPage>
  );
}
