'use client';

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Eye, EyeOff, Flag, Star } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useId, useState } from 'react';
import {
  hideReviewAction,
  publishReviewAction,
  reviewsListAction,
} from '@/server/modules/reviews/actions';
import {
  HIDE_REASONS,
  type HideReason,
  REVIEW_TABS,
  type ReviewRow,
  type ReviewsPage,
  type ReviewTab,
} from '@/server/modules/reviews/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { showBoardNotice } from '@/components/admin/board-notices';
import { ListPager, ListTabs, ResultsBox } from '@/components/admin/list-kit';
import { BusyBar } from '@/components/admin/list-parts';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton } from '@/components/forms/submit-button';
import { EmptyState } from '@/components/states/empty-state';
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
import { announce } from '@/lib/announce';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { reviewsHref, reviewsQueryFrom } from '@/lib/admin/reviews-url';
import { CHIP, staffWhen } from './chips';

/*
 * Review moderation (F14, trimmed): the reviews customers shared for the dish pages, in four
 * tabs. Waiting ones are published or hidden; published ones can be hidden; hidden ones shown
 * again. Each step sends the version it saw and the list reads again after it.
 */

const LABELS: Record<ReviewTab, string> = {
  waiting: 'Waiting',
  reported: 'Reported',
  published: 'Published',
  hidden: 'Hidden',
};

const EMPTY: Record<ReviewTab, { title: string; description: string }> = {
  waiting: {
    title: 'Nothing to decide',
    description: 'Reviews customers share for the dish pages wait here for a decision.',
  },
  reported: { title: 'No reports', description: 'Published reviews someone reported show here.' },
  published: {
    title: 'No published reviews',
    description: 'Reviews you publish show on their dish pages.',
  },
  hidden: { title: 'Nothing hidden', description: 'Reviews you hide stay here.' },
};

export const REASON_WORDS: Record<HideReason, string> = {
  offensive: 'Offensive or hateful',
  'personal-details': 'Personal details',
  'off-topic': 'Not about the dish',
  delivery: 'About the delivery, not the food',
  spam: 'Spam or advertising',
  other: 'Something else',
};

async function readReviews(query: { tab: ReviewTab; page: number }) {
  const outcome = await callAction(() => reviewsListAction(query));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.data;
}

function Stars({ count }: { count: number }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      <span className="sr-only">{`${count} out of 5 stars`}</span>
      {Array.from({ length: 5 }, (_, index) => (
        <Star
          key={index}
          aria-hidden
          className={cn(
            'size-4',
            index < count ? 'fill-current text-warning-strong' : 'text-neutral-5',
          )}
        />
      ))}
    </span>
  );
}

export function ReviewsList({ initial }: { initial: ReviewsPage }) {
  const params = useSearchParams();
  const query = reviewsQueryFrom(params);
  const client = useQueryClient();
  const same = initial.query.tab === query.tab && initial.query.page === query.page;
  const list = useQuery<ReviewsPage>({
    queryKey: ['reviews', 'list', query],
    queryFn: () => readReviews(query),
    initialData: same ? initial : undefined,
    initialDataUpdatedAt: same ? Date.parse(initial.serverNow) : undefined,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const page = list.data ?? initial;
  const [hiding, setHiding] = useState<ReviewRow | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: ['reviews', 'list'] });

  let results;
  if (list.isError && !list.data) {
    results = (
      <ResultsBox>
        <EmptyState
          illustration="warning"
          title="We couldn't load the reviews"
          description="Check your connection and try again."
          action={
            <Button type="button" size="touch" onClick={() => void list.refetch()}>
              Try again
            </Button>
          }
        />
      </ResultsBox>
    );
  } else if (page.rows.length === 0) {
    results = (
      <ResultsBox>
        <EmptyState
          illustration="noData"
          title={EMPTY[query.tab].title}
          description={EMPTY[query.tab].description}
        />
      </ResultsBox>
    );
  } else {
    results = (
      <ul className="relative space-y-3" aria-busy={list.isFetching || undefined}>
        {list.isFetching ? <BusyBar /> : null}
        {page.rows.map((row) => (
          <ReviewCard
            key={row.id}
            row={row}
            readOnly={page.readOnly}
            onHide={() => setHiding(row)}
            onDone={refresh}
          />
        ))}
      </ul>
    );
  }

  return (
    <AdminPage title="Reviews">
      <div className="space-y-6 px-4 pt-4 pb-10 lg:px-6">
        {page.readOnly ? (
          <FormAlert variant="info" icon={Eye}>
            Read-only in the demo. Publishing and hiding are off.
          </FormAlert>
        ) : (
          <p className="text-body-5 text-neutral-3">
            Reviews customers chose to share. Published ones show on the dish page with the
            author&apos;s first name and initial.
          </p>
        )}
        <section aria-label="Reviews" className="space-y-4">
          <ListTabs
            label="Review list"
            current={query.tab}
            tabs={REVIEW_TABS.map((tab) => ({
              key: tab,
              label: LABELS[tab],
              count: page.counts[tab],
              href: reviewsHref(tab, 1),
              name: `${LABELS[tab]}, ${page.counts[tab]} ${page.counts[tab] === 1 ? 'review' : 'reviews'}`,
              menuText: `${LABELS[tab]} (${page.counts[tab]})`,
            }))}
          />
          <div>{results}</div>
          <ListPager
            page={page.page}
            pageCount={page.pageCount}
            pageSize={page.pageSize}
            total={page.total}
            hrefFor={(target) => reviewsHref(query.tab, target)}
          />
        </section>
      </div>
      <HideDialog
        row={hiding}
        onClose={() => setHiding(null)}
        onHidden={async () => {
          setHiding(null);
          await refresh();
        }}
      />
    </AdminPage>
  );
}

function ReviewCard({
  row,
  readOnly,
  onHide,
  onDone,
}: {
  row: ReviewRow;
  readOnly: boolean;
  onHide: () => void;
  onDone: () => Promise<void>;
}) {
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const publish = async (mode: 'publish' | 'show-again') => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const outcome = await callAction(() =>
      publishReviewAction({ reviewId: row.id, expectedVersion: row.version, mode }),
    );
    setBusy(false);
    if (outcome.ok) {
      showBoardNotice(outcome.data.notice);
      await onDone();
      return;
    }
    setError(outcome.error.message);
    announce(outcome.error.message);
    await onDone();
  };
  const canPublish = row.state === 'WAITING' && row.counted;
  const canShowAgain = row.state === 'NOT_PUBLISHED' && row.counted;
  const canHide = row.state === 'WAITING' || row.state === 'PUBLISHED';
  return (
    <li className="rounded-2xl border border-neutral-6 bg-white p-4 md:p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Stars count={row.stars} />
        <p className="font-medium text-neutral-1">{row.dish}</p>
        <p className="text-body-5 text-neutral-3">
          {row.author}
          {row.sharedAt ? ` · shared ${staffWhen(row.sharedAt)}` : ''}
        </p>
        {row.openReports > 0 ? (
          <span className={cn(CHIP, 'bg-tag-4-bg')}>
            <Flag className="size-3.5 text-destructive" aria-hidden />
            {row.openReports} {row.openReports === 1 ? 'report' : 'reports'}
          </span>
        ) : null}
        {!row.counted ? (
          <span className={cn(CHIP, 'bg-neutral-7')}>Not counted in the rating</span>
        ) : null}
      </div>
      <p className="mt-3 text-body-4 whitespace-pre-wrap text-neutral-1 [overflow-wrap:anywhere]">
        {row.comment}
      </p>
      {row.state === 'PUBLISHED' && row.publishedAt ? (
        <p className="mt-2 text-body-5 text-neutral-3">
          Published {staffWhen(row.publishedAt)}
          {row.publishedBy ? ` by ${row.publishedBy}` : ''}
        </p>
      ) : null}
      {row.state === 'NOT_PUBLISHED' && row.hiddenReason ? (
        <p className="mt-2 text-body-5 text-neutral-3">
          Hidden{row.hiddenBy ? ` by ${row.hiddenBy}` : ''} · {REASON_WORDS[row.hiddenReason]}
        </p>
      ) : null}
      {error ? (
        <FormAlert variant="error" className="mt-3">
          {error}
        </FormAlert>
      ) : null}
      {!readOnly && (canPublish || canShowAgain || canHide) ? (
        <div className="mt-4 flex flex-wrap gap-3">
          {canPublish || canShowAgain ? (
            <SubmitButton
              type="button"
              pending={busy}
              pendingLabel="Publishing…"
              blocked={!online}
              onClick={() => void publish(canPublish ? 'publish' : 'show-again')}
            >
              <CircleCheck className="size-4" aria-hidden />
              {canPublish ? 'Publish' : 'Show again'}
            </SubmitButton>
          ) : null}
          {canHide ? (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={onHide}
            >
              <EyeOff className="size-4" aria-hidden />
              Hide
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function HideDialog({
  row,
  onClose,
  onHidden,
}: {
  row: ReviewRow | null;
  onClose: () => void;
  onHidden: () => Promise<void>;
}) {
  const id = useId();
  const [reason, setReason] = useState<HideReason>('off-topic');
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hide = async () => {
    if (!row || busy) return;
    setBusy(true);
    setError(null);
    const outcome = await callAction(() =>
      hideReviewAction({
        reviewId: row.id,
        expectedVersion: row.version,
        reason,
        ...(reason === 'other' ? { message } : {}),
      }),
    );
    setBusy(false);
    if (outcome.ok) {
      showBoardNotice(outcome.data.notice);
      setMessage('');
      await onHidden();
      return;
    }
    setError(outcome.error.message);
  };
  return (
    <AlertDialog open={row !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent>
        <AlertDialogTitle>Hide this review?</AlertDialogTitle>
        <AlertDialogDescription>
          It leaves the dish page. The stars still count, and the author sees why.
        </AlertDialogDescription>
        <fieldset className="space-y-2">
          <legend className="text-body-4 font-medium text-neutral-1">Why</legend>
          {HIDE_REASONS.map((value) => (
            <label
              key={value}
              htmlFor={`${id}-${value}`}
              className="flex min-h-11 items-center gap-3 rounded-lg border border-neutral-6 px-3 text-body-4"
            >
              <input
                id={`${id}-${value}`}
                type="radio"
                name={`${id}-reason`}
                checked={reason === value}
                onChange={() => setReason(value)}
                className="size-4 accent-brand"
              />
              {REASON_WORDS[value]}
            </label>
          ))}
        </fieldset>
        {reason === 'other' ? (
          <div>
            <label
              htmlFor={`${id}-message`}
              className="block text-body-4 font-medium text-neutral-1"
            >
              What to tell the author
            </label>
            <textarea
              id={`${id}-message`}
              value={message}
              rows={3}
              onChange={(event) => setMessage(event.target.value)}
              aria-describedby={`${id}-message-hint`}
              className="mt-2 block w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4"
            />
            <p id={`${id}-message-hint`} className="mt-1 text-body-5 text-neutral-3">
              10 to 300 characters.
            </p>
          </div>
        ) : null}
        {error ? <FormAlert variant="error">{error}</FormAlert> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <SubmitButton
            type="button"
            pending={busy}
            pendingLabel="Hiding…"
            onClick={() => void hide()}
          >
            Hide review
          </SubmitButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
