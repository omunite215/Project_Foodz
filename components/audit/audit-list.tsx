'use client';

import { ExternalLink, Search, WifiOff } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  AUDIT_PATH,
  type AuditView,
  auditHref,
  DATE_PRESET_LABELS,
  DATE_PRESETS,
  DEFAULT_VIEW,
  isDefaultView,
  parseAuditView,
} from '@/lib/audit/view';
import { resolveAuditSearchAction, auditPeopleAction } from '@/server/modules/audit/actions';
import { CATEGORIES, CATEGORY_SLUGS, isCategorySlug } from '@/server/modules/audit/catalog';
import type {
  AuditPage,
  AuditPersonOption,
  AuditSearchAnswer,
} from '@/server/modules/audit/schema';
import type { AuditRowDto } from '@/server/modules/audit/shape';
import { AdminPage } from '@/components/admin/admin-page';
import {
  ActiveChips,
  AddressLink,
  OFFLINE_LIST_WORDS,
  pushAddress,
  ToolbarSelect,
} from '@/components/admin/list-kit';
import { BusyBar, useSkeletonFlag } from '@/components/admin/list-parts';
import { FormAlert } from '@/components/forms/form-alert';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { callAction } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { EntryDetail } from './entry/entry-detail';
import { AuditReadError, useAuditEntry, useAuditList } from './queries';

/*
 * The audit log (F18 design 2): search by number, filters for category, person and dates, the
 * active filters as chips, the count, then the entries (a table from `lg`, cards below) and the
 * keeping line. A row opens a drawer with the entry; its page has the same component. The
 * address holds the view, never a search's text, a name or an email.
 */

type Params = Record<string, string>;

function useView() {
  const searchParams = useSearchParams();
  const params: Params = Object.fromEntries(searchParams.entries());
  return parseAuditView(params);
}

const go = (view: AuditView, before?: string | null) => pushAddress(auditHref(view, before));

const countWords = (count: AuditPage['count']) =>
  count === 'over'
    ? 'Over 10,000 entries'
    : `${count.toLocaleString('en-US')} ${count === 1 ? 'entry' : 'entries'}`;

// ------------------------------------------------------------------ search

function SearchBox({ view }: { view: AuditView }) {
  const id = useId();
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<AuditSearchAnswer | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    setPending(true);
    setFailure(null);
    const outcome = await callAction(() => resolveAuditSearchAction({ text }));
    setPending(false);
    if (!outcome.ok) {
      setFailure(outcome.error.message);
      return;
    }
    if (outcome.data.kind === 'found') {
      setAnswer(null);
      go({ ...view, search: outcome.data.search });
      return;
    }
    setAnswer(outcome.data);
  };

  const message =
    failure ??
    (answer && answer.kind !== 'found' && answer.kind !== 'choose' ? answer.words : null);

  return (
    <search className="w-full md:w-96">
      <form onSubmit={(event) => void submit(event)}>
        <label htmlFor={`${id}-q`} className="block text-body-5 font-medium text-neutral-2">
          Search by number
        </label>
        <div className="mt-1.5 flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-neutral-3"
              aria-hidden
            />
            <input
              id={`${id}-q`}
              type="search"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="search"
              maxLength={254}
              placeholder="S3022, case 511, entry 48213"
              value={text}
              aria-describedby={message ? `${id}-msg` : undefined}
              onChange={(event) => {
                setText(event.target.value);
                setAnswer(null);
                setFailure(null);
              }}
              className="h-11 w-full rounded-xl border border-input bg-white pr-3 pl-10 text-body-4 text-neutral-2 outline-none placeholder:text-neutral-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid [&::-webkit-search-cancel-button]:hidden"
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            size="touch"
            disabled={pending}
            className="bg-white"
          >
            Search
          </Button>
        </div>
      </form>
      <output aria-live="polite" className="block">
        {message ? (
          <p id={`${id}-msg`} className="mt-1.5 text-body-5 text-neutral-2">
            {message}
          </p>
        ) : null}
        {answer?.kind === 'choose' ? (
          <div className="mt-2">
            <p className="text-body-5 text-neutral-2">Did you mean</p>
            <ul className="mt-1 flex flex-wrap gap-2">
              {answer.options.map((option) => (
                <li key={option.words}>
                  <Button
                    type="button"
                    variant="outline"
                    size="touch"
                    className="bg-white"
                    onClick={() => {
                      setAnswer(null);
                      go({ ...view, search: option.search });
                    }}
                  >
                    {option.words}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </output>
    </search>
  );
}

// ------------------------------------------------------------------ filters

function PersonPicker({
  view,
  names,
  onName,
}: {
  view: AuditView;
  names: ReadonlyMap<string, string>;
  onName: (id: string, name: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [options, setOptions] = useState<AuditPersonOption[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const find = (value: string) => {
    if (timer.current) clearTimeout(timer.current);
    if (value.trim().length < 2) {
      setOptions(null);
      return;
    }
    const lookUp = async () => {
      const outcome = await callAction(() => auditPeopleAction({ text: value }));
      if (outcome.ok) {
        setFailure(null);
        setOptions(outcome.data);
      } else setFailure(outcome.error.message);
    };
    timer.current = setTimeout(() => void lookUp(), 300);
  };

  const who =
    view.person === null ? 'anyone' : view.person.kind === 'account' ? 'account' : view.person.kind;
  const accountName =
    view.person?.kind === 'account' ? (names.get(view.person.id) ?? 'One account') : null;

  return (
    <div className="flex flex-wrap items-end gap-3">
      <ToolbarSelect
        label="Who"
        value={who}
        className="w-full sm:w-56"
        options={[
          { value: 'anyone', label: 'Anyone' },
          ...(accountName ? [{ value: 'account', label: accountName }] : []),
          { value: 'anonymous', label: 'Someone not signed in' },
          { value: 'system', label: 'Foodz (automatic)' },
        ]}
        onChange={(value) => {
          if (value === 'anyone') go({ ...view, person: null, side: 'either' });
          if (value === 'anonymous' || value === 'system') {
            go({ ...view, person: { kind: value }, side: 'either' });
          }
        }}
      />
      {view.person?.kind === 'account' ? (
        <ToolbarSelect
          label="Their part"
          value={view.side}
          className="w-full sm:w-48"
          options={[
            { value: 'either', label: 'By or about them' },
            { value: 'by', label: 'By them' },
            { value: 'about', label: 'About them' },
          ]}
          onChange={(value) => {
            if (value === 'either' || value === 'by' || value === 'about')
              go({ ...view, side: value });
          }}
        />
      ) : null}
      <div className="relative w-full sm:w-64">
        <label htmlFor={`${id}-find`} className="block text-body-5 font-medium text-neutral-2">
          Find a staff member
        </label>
        <Input
          id={`${id}-find`}
          value={text}
          autoComplete="off"
          maxLength={80}
          placeholder="Type a name"
          aria-describedby={failure ? `${id}-fail` : undefined}
          onChange={(event) => {
            setText(event.target.value);
            find(event.target.value);
          }}
          className="mt-1.5 h-11 rounded-xl bg-white"
        />
        {failure ? (
          <p id={`${id}-fail`} className="mt-1 text-caption text-destructive">
            {failure}
          </p>
        ) : null}
        {options ? (
          <div className="mt-2 rounded-xl border border-neutral-6 bg-white p-1 sm:absolute sm:z-20 sm:w-full sm:shadow-lg">
            {options.length === 0 ? (
              <p className="px-3 py-2 text-body-5 text-neutral-3">No staff match that name.</p>
            ) : (
              <ul aria-label="Staff">
                {options.map((option) => (
                  <li key={option.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onName(option.id, option.name);
                        setText('');
                        setOptions(null);
                        go({ ...view, person: { kind: 'account', id: option.id }, side: 'either' });
                      }}
                      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 text-left text-body-4 text-neutral-1 hover:bg-neutral-7 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring focus-visible:outline-solid"
                    >
                      <span className="[overflow-wrap:anywhere]">{option.name}</span>
                      <span className="shrink-0 text-body-5 text-neutral-3">{option.role}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DatesPicker({ view }: { view: AuditView }) {
  const id = useId();
  const custom = 'from' in view.dates;
  const [open, setOpen] = useState(custom);
  const [from, setFrom] = useState(custom && 'from' in view.dates ? view.dates.from : '');
  const [to, setTo] = useState(custom && 'to' in view.dates ? view.dates.to : '');
  const [error, setError] = useState<string | null>(null);
  const value = 'preset' in view.dates && !open ? view.dates.preset : 'custom';
  return (
    <div className="flex flex-wrap items-end gap-3">
      <ToolbarSelect
        label="Dates"
        value={value}
        className="w-full sm:w-44"
        options={[
          ...DATE_PRESETS.map((preset) => ({ value: preset, label: DATE_PRESET_LABELS[preset] })),
          { value: 'custom', label: 'Choose dates' },
        ]}
        onChange={(next) => {
          if (next === 'custom') {
            setOpen(true);
            return;
          }
          setOpen(false);
          const preset = DATE_PRESETS.find((p) => p === next);
          if (preset) go({ ...view, dates: { preset } });
        }}
      />
      {open ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!from || !to) {
              setError('Choose both dates.');
              return;
            }
            if (from > to) {
              setError('The start date must be on or before the end date.');
              return;
            }
            setError(null);
            go({ ...view, dates: { from, to } });
          }}
        >
          <div>
            <label htmlFor={`${id}-from`} className="block text-body-5 font-medium text-neutral-2">
              From
            </label>
            <Input
              id={`${id}-from`}
              type="date"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
              className="mt-1.5 h-11 rounded-xl bg-white"
            />
          </div>
          <div>
            <label htmlFor={`${id}-to`} className="block text-body-5 font-medium text-neutral-2">
              To
            </label>
            <Input
              id={`${id}-to`}
              type="date"
              value={to}
              aria-describedby={error ? `${id}-err` : undefined}
              aria-invalid={error ? true : undefined}
              onChange={(event) => setTo(event.target.value)}
              className="mt-1.5 h-11 rounded-xl bg-white"
            />
          </div>
          <Button type="submit" variant="outline" size="touch" className="bg-white">
            Apply
          </Button>
          {error ? (
            <p id={`${id}-err`} role="alert" className="w-full text-body-5 text-destructive">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}

function chipsOf(view: AuditView, names: ReadonlyMap<string, string>, searchWords: string | null) {
  const chips: { key: string; label: string }[] = [];
  if (view.search) chips.push({ key: 'search', label: searchWords ?? 'Search' });
  for (const slug of view.categories)
    chips.push({ key: `category:${slug}`, label: CATEGORIES[slug] });
  if (view.person) {
    const who =
      view.person.kind === 'anonymous'
        ? 'Someone not signed in'
        : view.person.kind === 'system'
          ? 'Foodz (automatic)'
          : (names.get(view.person.id) ?? 'One account');
    const side = view.side === 'by' ? ' (by them)' : view.side === 'about' ? ' (about them)' : '';
    chips.push({ key: 'person', label: `${who}${side}` });
  }
  if ('from' in view.dates)
    chips.push({ key: 'dates', label: `${view.dates.from} to ${view.dates.to}` });
  else if (view.dates.preset !== '7d') {
    chips.push({ key: 'dates', label: DATE_PRESET_LABELS[view.dates.preset] });
  }
  return chips;
}

function withoutChip(view: AuditView, key: string): AuditView {
  if (key === 'search') return { ...view, search: null };
  if (key === 'person') return { ...view, person: null, side: 'either' };
  if (key === 'dates') return { ...view, dates: DEFAULT_VIEW.dates };
  const slug = key.replace(/^category:/, '');
  return { ...view, categories: view.categories.filter((c) => c !== slug) };
}

const searchWordsOf = (view: AuditView, orderWords: string | null) => {
  if (!view.search) return null;
  if (view.search.kind === 'entry') return `Entry ${view.search.entryId}`;
  if (orderWords) return orderWords;
  return view.search.kind === 'order' ? 'One order' : 'One case';
};

// ------------------------------------------------------------------ rows

function WhoCell({ row }: { row: AuditRowDto }) {
  return (
    <>
      <span className="block text-body-4 font-medium text-neutral-1 [overflow-wrap:anywhere]">
        {row.who.words}
      </span>
      {row.who.role ? (
        <span className="block text-body-5 text-neutral-3">{row.who.role}</span>
      ) : null}
    </>
  );
}

function AboutCell({ row }: { row: AuditRowDto }) {
  if (!row.about) return <span className="text-neutral-4">—</span>;
  return row.about.href ? (
    <Link
      href={row.about.href}
      className="text-body-5 text-neutral-1 underline underline-offset-4 [overflow-wrap:anywhere] hover:text-neutral-2"
    >
      {row.about.words}
    </Link>
  ) : (
    <span className="text-body-5 text-neutral-2 [overflow-wrap:anywhere]">{row.about.words}</span>
  );
}

function EntryTable({
  rows,
  busy,
  skeleton,
  caption,
  onOpen,
}: {
  rows: AuditRowDto[];
  busy: boolean;
  skeleton: boolean;
  caption: string;
  onOpen: (id: string, opener: HTMLElement) => void;
}) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-neutral-6 bg-white">
      {busy ? <BusyBar /> : null}
      <table className="w-full table-fixed" aria-busy={busy || skeleton || undefined}>
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-neutral-7">
          <tr>
            <th
              scope="col"
              className="h-11 w-[17%] px-3 text-left text-body-5 font-medium text-neutral-3"
            >
              When
            </th>
            <th
              scope="col"
              className="h-11 w-[20%] px-3 text-left text-body-5 font-medium text-neutral-3"
            >
              Who
            </th>
            <th scope="col" className="h-11 px-3 text-left text-body-5 font-medium text-neutral-3">
              What happened
            </th>
            <th
              scope="col"
              className="h-11 w-[20%] px-3 text-left text-body-5 font-medium text-neutral-3"
            >
              About
            </th>
          </tr>
        </thead>
        <tbody>
          {skeleton
            ? Array.from({ length: 8 }, (_, index) => (
                <tr key={index} aria-hidden className="border-t border-neutral-6">
                  {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label */}
                  <td colSpan={4} className="px-3 py-2">
                    <div className="h-12 rounded-lg bg-neutral-7 motion-safe:animate-skeleton" />
                  </td>
                </tr>
              ))
            : rows.map((row) => (
                <tr key={row.id} className="border-t border-neutral-6 align-top hover:bg-neutral-8">
                  <td className="px-3 py-3 text-body-5 text-neutral-2 tabular-nums">
                    <time dateTime={row.at}>{row.when}</time>
                  </td>
                  <td className="px-3 py-3">
                    <WhoCell row={row} />
                  </td>
                  <td className="px-3 py-3">
                    <button
                      type="button"
                      onClick={(event) => onOpen(row.id, event.currentTarget)}
                      className="text-left text-body-4 text-neutral-1 underline-offset-4 [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
                    >
                      {row.sentence}
                    </button>
                    {row.category ? (
                      <span className="mt-0.5 block text-body-5 text-neutral-3">
                        {row.category}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-3">
                    <AboutCell row={row} />
                  </td>
                </tr>
              ))}
        </tbody>
      </table>
    </div>
  );
}

function EntryCards({
  rows,
  skeleton,
  onOpen,
}: {
  rows: AuditRowDto[];
  skeleton: boolean;
  onOpen: (id: string, opener: HTMLElement) => void;
}) {
  if (skeleton) {
    return (
      <ul aria-hidden className="space-y-2">
        {Array.from({ length: 6 }, (_, index) => (
          <li key={index} className="h-24 rounded-2xl bg-neutral-7 motion-safe:animate-skeleton" />
        ))}
      </ul>
    );
  }
  return (
    <ul className="space-y-2">
      {rows.map((row) => (
        <li key={row.id} className="rounded-2xl border border-neutral-6 bg-white p-4">
          <button
            type="button"
            onClick={(event) => onOpen(row.id, event.currentTarget)}
            className="block w-full text-left text-body-4 font-medium text-neutral-1 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          >
            {row.sentence}
          </button>
          <p className="mt-1 text-body-5 text-neutral-3 tabular-nums">
            <time dateTime={row.at}>{row.when}</time>
            {row.category ? ` · ${row.category}` : ''}
          </p>
          {row.about ? (
            <p className="mt-1">
              <AboutCell row={row} />
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------ the drawer

function EntryDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const entry = useAuditEntry(id);
  const failure = entry.error instanceof AuditReadError ? entry.error.failure : null;
  let body: ReactNode;
  if (entry.data) body = <EntryDetail entry={entry.data} />;
  else if (entry.isError) {
    body = (
      <FormAlert
        variant="error"
        action={
          failure?.code === 'NOT_FOUND' ? undefined : (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={() => void entry.refetch()}
            >
              Try again
            </Button>
          )
        }
      >
        {failure?.code === 'NOT_FOUND'
          ? 'We couldn\u2019t find that entry.'
          : (failure?.message ?? 'We couldn\u2019t load this entry. Try again.')}
      </FormAlert>
    );
  } else {
    body = (
      <div aria-hidden className="space-y-3">
        <div className="h-8 w-3/4 rounded-lg bg-neutral-7 motion-safe:animate-skeleton" />
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="h-10 rounded-lg bg-neutral-7 motion-safe:animate-skeleton" />
        ))}
      </div>
    );
  }
  return (
    <Sheet open={id !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent
        className="inset-x-0 bottom-0 max-h-[90dvh] overflow-y-auto rounded-t-2xl bg-white p-5 md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:w-[480px] md:rounded-none"
        aria-busy={entry.isPending && id !== null ? true : undefined}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <SheetTitle className="font-heading text-title-2 text-neutral-1">
              Entry {id ?? ''}
            </SheetTitle>
            <SheetDescription className="text-body-5 text-neutral-3">
              Entries can&apos;t be changed or removed.
            </SheetDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="shrink-0 bg-white"
            onClick={onClose}
          >
            Close
          </Button>
        </div>
        {body}
        {id && entry.data ? (
          <Link
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the entry's own page
            href={`${AUDIT_PATH}/${id}` as Route}
            className="mt-6 inline-flex min-h-11 items-center gap-1.5 text-body-5 font-medium text-neutral-1 underline underline-offset-4"
          >
            Open as a page
            <ExternalLink className="size-4" aria-hidden />
          </Link>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

// ------------------------------------------------------------------ the page

export function AuditList({
  initial,
  initialKey,
  retention,
  personName,
  searchWords: initialSearchWords,
}: {
  initial: AuditPage | null;
  initialKey: string;
  retention: { words: string; failed: boolean } | null;
  personName: { id: string; name: string } | null;
  searchWords: string | null;
}) {
  const { view, before, dropped } = useView();
  const online = useOnline();
  const [names, setNames] = useState<Map<string, string>>(
    () => new Map(personName ? [[personName.id, personName.name]] : []),
  );
  const [open, setOpen] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const list = useAuditList(view, before, initial ? { key: initialKey, page: initial } : null);
  const page = list.data;
  const skeleton = useSkeletonFlag(!page && list.isFetching);
  const busy = list.isFetching && list.isPlaceholderData;
  const failure = list.error instanceof AuditReadError ? list.error.failure : null;

  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (!page || list.isPlaceholderData) return;
    const key = JSON.stringify([view, before]);
    if (announced.current === null) {
      announced.current = key;
      return;
    }
    if (announced.current === key) return;
    announced.current = key;
    announce(countWords(page.count));
  }, [page, list.isPlaceholderData, view, before]);

  const searchWords =
    view.search && initialSearchWords && initialKey.includes(JSON.stringify(view.search))
      ? initialSearchWords
      : searchWordsOf(view, null);
  const chips = chipsOf(view, names, searchWords);
  const onOpen = (id: string, from: HTMLElement) => {
    opener.current = from;
    setOpen(id);
  };

  let results: ReactNode;
  if (!online && !page) {
    results = (
      <FormAlert variant="info" icon={WifiOff}>
        {OFFLINE_LIST_WORDS}
      </FormAlert>
    );
  } else if (list.isError && !page) {
    const limited = failure?.code === 'RATE_LIMITED';
    results = (
      <FormAlert
        variant="error"
        action={
          limited ? undefined : (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={() => void list.refetch()}
            >
              Try again
            </Button>
          )
        }
      >
        {limited && failure ? failure.message : 'We couldn\u2019t load the audit log. Try again.'}
      </FormAlert>
    );
  } else if (page && page.rows.length === 0) {
    results = (
      <div className="rounded-2xl border border-neutral-6 bg-white px-4 py-10">
        <EmptyState
          title={
            isDefaultView(view) ? 'No entries in the last 7 days.' : 'No entries match this view.'
          }
          description={
            isDefaultView(view)
              ? 'Entries show here as staff, customers and couriers act.'
              : 'Try other dates, or clear the filters.'
          }
          action={
            isDefaultView(view) ? undefined : (
              <Button asChild variant="outline" size="touch">
                <AddressLink href={AUDIT_PATH}>Clear filters</AddressLink>
              </Button>
            )
          }
        />
      </div>
    );
  } else {
    const rows = page?.rows ?? [];
    results = (
      <>
        <div className="hidden lg:block">
          <EntryTable
            rows={rows}
            busy={busy}
            skeleton={skeleton || !page}
            caption={`Audit log entries, newest first${page ? `, ${countWords(page.count)}` : ''}`}
            onOpen={onOpen}
          />
        </div>
        <div className="lg:hidden" aria-busy={busy || undefined}>
          <EntryCards rows={rows} skeleton={skeleton || !page} onOpen={onOpen} />
        </div>
      </>
    );
  }

  return (
    <AdminPage title="Audit log">
      <div className="space-y-4 px-4 pt-4 pb-10 lg:px-6">
        {dropped.length > 0 ? (
          <FormAlert variant="info">
            Part of this address wasn&apos;t understood, so we left it out: {dropped.join(', ')}.
          </FormAlert>
        ) : null}
        <div className="flex flex-col gap-4 xl:flex-row xl:flex-wrap xl:items-end">
          <SearchBox view={view} />
          <ToolbarSelect
            label="Category"
            className="w-full sm:w-64"
            value={
              view.categories.length === 1
                ? (view.categories[0] ?? 'all')
                : view.categories.length > 1
                  ? 'several'
                  : 'all'
            }
            options={[
              { value: 'all', label: 'All categories' },
              ...(view.categories.length > 1
                ? [{ value: 'several', label: `${view.categories.length} categories` }]
                : []),
              ...CATEGORY_SLUGS.map((slug) => ({ value: slug, label: CATEGORIES[slug] })),
            ]}
            onChange={(value) => {
              if (value === 'all') go({ ...view, categories: [] });
              else if (isCategorySlug(value)) go({ ...view, categories: [value] });
            }}
          />
          <DatesPicker key={JSON.stringify(view.dates)} view={view} />
        </div>
        <PersonPicker
          view={view}
          names={names}
          onName={(id, name) => setNames((current) => new Map(current).set(id, name))}
        />
        <ActiveChips
          chips={chips}
          onRemove={(key) => go(withoutChip(view, key))}
          onClear={() => go(DEFAULT_VIEW)}
        />
        <p className="text-body-5 font-medium text-neutral-2 tabular-nums" aria-hidden={!page}>
          {page ? countWords(page.count) : '\u00a0'}
        </p>
        <div>{results}</div>
        {page && (page.next || before) ? (
          <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3">
            {before ? (
              <Button asChild variant="outline" size="touch" className="bg-white">
                <AddressLink href={auditHref(view)}>Newest entries</AddressLink>
              </Button>
            ) : (
              <span />
            )}
            {page.next ? (
              <Button asChild variant="outline" size="touch" className="bg-white">
                <AddressLink href={auditHref(view, page.next)}>Older entries</AddressLink>
              </Button>
            ) : null}
          </nav>
        ) : null}
        {retention ? (
          <p
            className={cn(
              'border-t border-neutral-6 pt-4 text-body-5',
              retention.failed ? 'text-destructive' : 'text-neutral-3',
            )}
          >
            {retention.words}
          </p>
        ) : null}
      </div>
      <EntryDrawer
        id={open}
        onClose={() => {
          setOpen(null);
          requestAnimationFrame(() => {
            if (opener.current?.isConnected) opener.current.focus();
          });
        }}
      />
    </AdminPage>
  );
}
