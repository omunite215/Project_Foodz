import type { Route } from 'next';
import { POST_TABS, type PostsQuery, type PostTab } from '@/server/modules/blog/schema';

/*
 * The blog list's address (F13 design 1): `/admin/blog?tab=draft&q=kimchi&tag=<id>&page=2`, read
 * leniently (anything unknown is the default) and written with the defaults left out.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

function read(params: Params, key: string): string | undefined {
  if (params instanceof URLSearchParams) return params.get(key) ?? undefined;
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
}

export function blogQueryFrom(params: Params): PostsQuery {
  const tab = read(params, 'tab');
  const page = Number(read(params, 'page'));
  const tag = read(params, 'tag');
  return {
    tab: POST_TABS.find((known) => known === tab) ?? 'all',
    q: (read(params, 'q') ?? '').trim().slice(0, 100),
    tag: tag && UUID.test(tag) ? tag.toLowerCase() : null,
    page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
  };
}

export function blogHref(query: PostsQuery): Route {
  const params = new URLSearchParams();
  if (query.tab !== 'all') params.set('tab', query.tab);
  if (query.q) params.set('q', query.q);
  if (query.tag) params.set('tag', query.tag);
  if (query.page > 1) params.set('page', String(query.page));
  const search = params.toString();
  return search ? `/admin/blog?${search}` : '/admin/blog';
}

export const BLOG_TAB_LABELS: Record<PostTab, string> = {
  all: 'All',
  draft: 'Drafts',
  scheduled: 'Scheduled',
  published: 'Published',
  unpublished: 'Unpublished',
  deleted: 'Recently deleted',
};

export const postCountWords = (count: number) => `${count} ${count === 1 ? 'post' : 'posts'}`;
