import type { Route } from 'next';
import Link from 'next/link';
import { CircleCheck, CircleDashed, FilePenLine, type LucideIcon, Scale } from 'lucide-react';
import type { ContentList, ContentListRow } from '@/server/modules/content/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { staffWhen } from '@/components/blog-admin/chips';
import { ITEM_STATE_WORDS, type ItemState } from '@/lib/content/items';
import { isSitePath } from '@/lib/navigation';
import { cn } from '@/lib/utils';

/*
 * Site content (F15 design 1): six pages and two site texts in two groups, each with its chip,
 * its live version and its last change. A table from `lg`, cards below. Read on the server.
 */

const CHIP =
  'inline-flex h-auto min-h-7 max-w-full shrink-0 items-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-body-5 font-medium whitespace-normal text-neutral-1';

const STATE_LOOK: Record<ItemState, { box: string; icon: LucideIcon; mark: string }> = {
  missing: { box: 'bg-neutral-7', icon: CircleDashed, mark: 'text-neutral-3' },
  same: { box: 'bg-brand-soft', icon: CircleCheck, mark: 'text-brand-strong' },
  changes: { box: 'bg-tag-6-bg', icon: FilePenLine, mark: 'text-neutral-2' },
  'hidden-demo': { box: 'bg-tag-6-bg', icon: FilePenLine, mark: 'text-neutral-2' },
};

export function ItemStateChip({ state }: { state: ItemState }) {
  const look = STATE_LOOK[state];
  const Icon = look.icon;
  return (
    <span className={cn(CHIP, look.box)}>
      <Icon className={cn('size-3.5 shrink-0', look.mark)} aria-hidden />
      {ITEM_STATE_WORDS[state]}
    </span>
  );
}

function LegalChip() {
  return (
    <span className={cn(CHIP, 'bg-tag-3-bg')}>
      <Scale className="size-3.5 shrink-0 text-tag-3" aria-hidden />
      Admin publishes
    </span>
  );
}

const hrefOf = (row: ContentListRow): Route =>
  isSitePath(row.adminPath) ? row.adminPath : '/admin/content';

function ItemLink({ row }: { row: ContentListRow }) {
  return (
    <Link
      href={hrefOf(row)}
      className="font-medium text-neutral-1 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
    >
      {row.name}
    </Link>
  );
}

const versionWords = (row: ContentListRow) =>
  row.liveVersion === null
    ? 'Nothing live yet'
    : `Version ${row.liveVersion}${row.publishedAt ? ` · ${staffWhen(row.publishedAt)}` : ''}`;

const changeWords = (row: ContentListRow) =>
  `${staffWhen(row.updatedAt)}${row.updatedBy ? ` · ${row.updatedBy}` : ''}`;

function Group({ title, rows }: { title: string; rows: ContentListRow[] }) {
  const headingId = `group-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2 id={headingId} className="text-body-3 font-semibold text-neutral-1">
        {title}
      </h2>
      <div className="hidden overflow-hidden rounded-2xl border border-neutral-6 bg-white lg:block">
        <table className="w-full table-fixed">
          <caption className="sr-only">{title}</caption>
          <thead className="bg-neutral-7">
            <tr>
              {['Item', 'State', 'Live', 'Last change'].map((label, index) => (
                <th
                  key={label}
                  scope="col"
                  className={cn(
                    'h-11 px-3 text-left text-body-5 font-medium text-neutral-3',
                    ['w-[30%] px-4', 'w-[26%]', 'w-[22%]', 'w-[22%]'][index],
                  )}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.slug} className="border-t border-neutral-6 align-top">
                <td className="px-4 py-4">
                  <ItemLink row={row} />
                  <p className="mt-1 truncate text-body-5 text-neutral-3">{row.path}</p>
                </td>
                <td className="px-3 py-4">
                  <div className="flex flex-wrap gap-1.5">
                    <ItemStateChip state={row.state} />
                    {row.legal ? <LegalChip /> : null}
                  </div>
                </td>
                <td className="px-3 py-4 text-body-5 text-neutral-3">{versionWords(row)}</td>
                <td className="px-3 py-4 text-body-5 text-neutral-3">{changeWords(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="space-y-3 lg:hidden">
        {rows.map((row) => (
          <li key={row.slug} className="space-y-2 rounded-2xl border border-neutral-6 bg-white p-4">
            <div className="flex flex-wrap gap-1.5">
              <ItemStateChip state={row.state} />
              {row.legal ? <LegalChip /> : null}
            </div>
            <p className="text-body-4">
              <ItemLink row={row} />
            </p>
            <p className="text-body-5 text-neutral-3">{row.path}</p>
            <p className="text-body-5 text-neutral-3">{versionWords(row)}</p>
            <p className="text-body-5 text-neutral-3">Last change {changeWords(row)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ContentListScreen({ list }: { list: ContentList }) {
  const pages = list.rows.filter((row) => row.kind === 'PAGE');
  const texts = list.rows.filter((row) => row.kind === 'SITE_TEXT');
  return (
    <AdminPage title="Site content">
      <div className="space-y-8 px-4 pt-4 pb-10 lg:px-6">
        <p className="text-body-5 text-neutral-3">
          {list.readOnly
            ? 'You can read what customers see. Changes waiting to be published stay hidden in the demo.'
            : 'Changes save as you type and stay private until you publish them.'}
        </p>
        <Group title="Pages" rows={pages} />
        <Group title="Site texts" rows={texts} />
      </div>
    </AdminPage>
  );
}
