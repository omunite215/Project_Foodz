'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Plus, Tags, WifiOff } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { postsListAction } from '@/server/modules/blog/actions';
import type { PostRow, PostsPage, PostsQuery } from '@/server/modules/blog/schema';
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
import { TagBadge } from '@/components/blog/tag-badge';
import { FormAlert } from '@/components/forms/form-alert';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { BLOG_TAB_LABELS, blogHref, blogQueryFrom, postCountWords } from '@/lib/admin/blog-url';
import { isSitePath } from '@/lib/navigation';
import { useOnline } from '@/lib/use-online';
import { FeaturedChip, PostStateChip, staffWhen } from './chips';

/*
 * The blog's posts (F13 design 1, A142): the address holds the list, so tabs, search, the tag
 * filter and the pager change it in place; the server's first page comes with the HTML, later
 * ones from `postsListAction`, refreshed on focus.
 */

const TABS = ['all', 'draft', 'scheduled', 'published', 'unpublished', 'deleted'] as const;

const sameQuery = (a: PostsQuery, b: PostsQuery) =>
  a.tab === b.tab && a.q === b.q && a.tag === b.tag && a.page === b.page;

async function readPosts(query: PostsQuery) {
  const outcome = await callAction(() => postsListAction(query));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.data;
}

function editHref(row: { id: string }): Route {
  const href = `/admin/blog/${row.id}`;
  return isSitePath(href) ? href : '/admin/blog';
}

const navigate = (next: PostsQuery, mode: 'push' | 'replace' = 'push') =>
  pushAddress(blogHref(next), mode);
const titleWords = (row: PostRow) => row.title ?? 'Untitled post';

function WhenLine({ row }: { row: PostRow }) {
  if (row.state === 'scheduled' && row.scheduledFor) {
    return <>Goes live {staffWhen(row.scheduledFor)}</>;
  }
  return (
    <>
      Edited {staffWhen(row.editedAt)}
      {row.editedBy ? ` by ${row.editedBy}` : ''}
    </>
  );
}

function RowTags({ row }: { row: PostRow }) {
  if (row.tags.length === 0) return <span className="text-body-5 text-neutral-4">No tags</span>;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Tags">
      {row.tags.map((tag) => (
        <li key={tag.id}>
          <TagBadge name={tag.name} color={tag.color} />
        </li>
      ))}
    </ul>
  );
}

function PostLink({ row }: { row: PostRow }) {
  return (
    <Link
      href={editHref(row)}
      className="font-medium text-neutral-1 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
    >
      {titleWords(row)}
    </Link>
  );
}

export function PostsList({ initial }: { initial: PostsPage }) {
  const params = useSearchParams();
  const query = blogQueryFrom(params);
  const online = useOnline();
  const seed = sameQuery(initial.query, query) ? initial : undefined;
  const list = useQuery<PostsPage>({
    queryKey: ['blog', 'list', query],
    queryFn: () => readPosts(query),
    initialData: seed,
    initialDataUpdatedAt: seed ? Date.parse(seed.serverNow) : undefined,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const page = list.data ?? initial;
  const pending = list.isFetching && !sameQuery(page.query, query);
  const skeleton = useSkeletonFlag(pending && list.isPlaceholderData);

  const tagOptions = [
    { value: 'all', label: 'All tags' },
    ...page.tags.map((tag) => ({ value: tag.id, label: tag.name })),
  ];

  let results;
  if (list.isError && !list.data) {
    results = (
      <ResultsBox>
        <EmptyState
          illustration="warning"
          title="We couldn't load the posts"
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
    const searching = query.q !== '' || query.tag !== null;
    results = (
      <ResultsBox>
        <EmptyState
          illustration={searching ? 'searching' : 'noData'}
          title={
            searching
              ? 'No posts match'
              : query.tab === 'all'
                ? 'No posts yet'
                : `No ${BLOG_TAB_LABELS[query.tab].toLowerCase()} posts`
          }
          description={
            searching
              ? 'Try another title, or clear the filters.'
              : query.tab === 'deleted'
                ? 'Deleted drafts show here so you can restore them.'
                : 'Posts you write show here.'
          }
          action={
            searching ? (
              <Button
                type="button"
                variant="outline"
                size="touch"
                onClick={() => navigate({ ...query, q: '', tag: null, page: 1 })}
              >
                Clear filters
              </Button>
            ) : page.canCreate && query.tab === 'all' ? (
              <Button asChild size="touch">
                <Link href="/admin/blog/new">Write a post</Link>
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
              {BLOG_TAB_LABELS[query.tab]}, newest edit first, {postCountWords(page.total)}
            </caption>
            <thead className="bg-neutral-7">
              <tr>
                {['Post', 'State', 'Tags', 'Last change'].map((label, index) => (
                  <th
                    key={label}
                    scope="col"
                    className={
                      [
                        'h-11 w-[38%] px-4 text-left text-body-5 font-medium text-neutral-3',
                        'h-11 w-[18%] px-3 text-left text-body-5 font-medium text-neutral-3',
                        'h-11 w-[20%] px-3 text-left text-body-5 font-medium text-neutral-3',
                        'h-11 w-[24%] px-3 text-left text-body-5 font-medium text-neutral-3',
                      ][index]
                    }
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
                      <td colSpan={4} className="px-4 py-4">
                        <div className="h-6 rounded bg-neutral-7 motion-safe:animate-skeleton" />
                      </td>
                    </tr>
                  ))
                : page.rows.map((row) => (
                    <tr key={row.id} className="border-t border-neutral-6 align-top">
                      <td className="px-4 py-4">
                        <PostLink row={row} />
                        <p className="mt-1 truncate text-body-5 text-neutral-3">
                          {row.slug ? `/blog/${row.slug}` : 'No address yet'}
                        </p>
                      </td>
                      <td className="px-3 py-4">
                        <div className="flex flex-wrap gap-1.5">
                          <PostStateChip state={row.state} />
                          {row.featured ? <FeaturedChip /> : null}
                        </div>
                      </td>
                      <td className="px-3 py-4">
                        <RowTags row={row} />
                      </td>
                      <td className="px-3 py-4 text-body-5 text-neutral-3">
                        <WhenLine row={row} />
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
                  className="h-32 rounded-2xl bg-neutral-7 motion-safe:animate-skeleton"
                />
              ))
            : page.rows.map((row) => (
                <li
                  key={row.id}
                  className="space-y-3 rounded-2xl border border-neutral-6 bg-white p-4"
                >
                  <div className="flex flex-wrap gap-1.5">
                    <PostStateChip state={row.state} />
                    {row.featured ? <FeaturedChip /> : null}
                  </div>
                  <p className="text-body-4">
                    <PostLink row={row} />
                  </p>
                  <RowTags row={row} />
                  <p className="text-body-5 text-neutral-3">
                    <WhenLine row={row} />
                  </p>
                </li>
              ))}
        </ul>
      </>
    );
  }

  return (
    <AdminPage title="Blog">
      <div className="space-y-6 px-4 pt-4 pb-10 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-body-5 text-neutral-3">
            Published changes show on the blog at the next page load.
          </p>
          <div className="flex w-full flex-wrap gap-2 md:w-auto">
            <Button asChild variant="outline" size="touch" className="flex-1 bg-white md:flex-none">
              <Link href="/admin/blog/tags">
                <Tags className="size-4" aria-hidden />
                Tags
              </Link>
            </Button>
            {page.canCreate ? (
              <Button asChild size="touch" className="flex-1 md:flex-none">
                <Link href="/admin/blog/new">
                  <Plus className="size-4" aria-hidden />
                  New post
                </Link>
              </Button>
            ) : null}
          </div>
        </div>
        <section aria-label="Posts" className="space-y-4">
          <ListTabs
            label="Post state"
            current={query.tab}
            tabs={TABS.map((tab) => {
              const count = page.counts[tab];
              return {
                key: tab,
                label: BLOG_TAB_LABELS[tab],
                count,
                href: blogHref({ ...query, tab, page: 1 }),
                name: `${BLOG_TAB_LABELS[tab]}, ${postCountWords(count)}`,
                menuText: `${BLOG_TAB_LABELS[tab]} (${count})`,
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
              label="Search titles"
              value={query.q}
              onSearch={(q) => navigate({ ...query, q, page: 1 }, 'replace')}
            />
            <ToolbarSelect
              label="Tag"
              className="w-full md:w-56"
              value={query.tag ?? 'all'}
              options={tagOptions}
              onChange={(value) =>
                navigate({ ...query, tag: value === 'all' ? null : value, page: 1 })
              }
            />
          </div>
          <div>{results}</div>
          <ListPager
            page={page.page}
            pageCount={page.pageCount}
            pageSize={page.pageSize}
            total={page.total}
            hrefFor={(target) => blogHref({ ...query, page: target })}
          />
        </section>
      </div>
    </AdminPage>
  );
}
