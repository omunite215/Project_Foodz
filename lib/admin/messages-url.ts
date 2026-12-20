import type { Route } from 'next';
import {
  MESSAGE_TABS,
  type MessagesQueryShape,
  type MessageTab,
} from '@/server/modules/contact/schema';
import { isContactTopic } from '@/lib/contact-topics';
import { isSitePath } from '@/lib/navigation';

/*
 * The inbox's address (F14 design 2): `/admin/messages?tab=mine&topic=allergies&q=ana&page=2`,
 * read leniently (anything unknown is the default) and written with the defaults left out.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

function read(params: Params, key: string): string | undefined {
  if (params instanceof URLSearchParams) return params.get(key) ?? undefined;
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
}

export function messagesQueryFrom(params: Params): MessagesQueryShape {
  const tab = read(params, 'tab');
  const topic = read(params, 'topic');
  const page = Number(read(params, 'page'));
  return {
    tab: MESSAGE_TABS.find((known) => known === tab) ?? 'open',
    topic: isContactTopic(topic) ? topic : null,
    q: (read(params, 'q') ?? '').trim().slice(0, 200),
    page: Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1,
  };
}

export function messagesHref(query: MessagesQueryShape): Route {
  const params = new URLSearchParams();
  if (query.tab !== 'open') params.set('tab', query.tab);
  if (query.topic) params.set('topic', query.topic);
  if (query.q) params.set('q', query.q);
  if (query.page > 1) params.set('page', String(query.page));
  const search = params.toString();
  return search ? `/admin/messages?${search}` : '/admin/messages';
}

/** A message's page, only for an id that reads as one. */
export function messageHref(id: string): Route {
  const href = `/admin/messages/${id.toLowerCase()}`;
  return UUID.test(id) && isSitePath(href) ? href : '/admin/messages';
}

export const MESSAGE_TAB_LABELS: Record<MessageTab, string> = {
  open: 'Open',
  mine: 'Mine',
  closed: 'Closed',
  spam: 'Spam',
};

export const messageCountWords = (count: number) =>
  `${count} ${count === 1 ? 'message' : 'messages'}`;
