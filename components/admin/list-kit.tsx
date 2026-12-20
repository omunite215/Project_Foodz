'use client';

import { useDebouncer } from '@tanstack/react-pacer';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { type ComponentProps, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { BLOCKED_BUTTON_CLASS } from '@/components/forms/submit-button';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { heldRows } from '@/lib/admin/held-rows';
import { useMotion } from '@/lib/motion';
import { cn } from '@/lib/utils';
import { CountChip } from './list-parts';

/*
 * The staff lists' shared frame (F11 design 1.2 to 1.8, F12 design 1.5, 5.2): the address holds
 * the list, so tabs, search, chips and the pager are links or buttons that change it in place
 * (history push or replace; the page's query follows `useSearchParams`). Each list keeps its own
 * query and its own words; these only draw and move the address.
 */

/** Moves the address without a server round trip; the list reads it back and fetches. */
export function pushAddress(href: string, mode: 'push' | 'replace' = 'push') {
  if (mode === 'push') window.history.pushState(null, '', href);
  else window.history.replaceState(null, '', href);
}

/** A link to another state of the list: a real href (new tab works), handled in place. */
export function AddressLink({
  href,
  children,
  ...props
}: Omit<ComponentProps<typeof Link>, 'href'> & { href: Route }) {
  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onClick={(event) => {
        props.onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        pushAddress(href);
      }}
    >
      {children}
    </Link>
  );
}

// ------------------------------------------------------------------ tabs

const TAB_LINK =
  'relative inline-flex h-12 shrink-0 items-center gap-2 px-3 text-body-5 font-medium text-neutral-3 hover:text-neutral-1 focus-visible:-outline-offset-2';

export interface ListTab {
  key: string;
  label: string;
  count: number;
  href: Route;
  /** "Banned, 3 accounts": the link's name, since the count chip is drawn by CSS. */
  name: string;
  /** The phone menu's line: "Banned (3)". */
  menuText: string;
}

/*
 * A page whose item is gone (a draft or a coupon deleted on its own page, design 3.5) leaves for
 * its list, and focus goes to the list's current tab when the list comes, not to the page body.
 */
let tabFocusUntil = 0;

/** Called just before leaving for a list: its tabs take focus once they mount, within 10 s. */
export function focusListTabOnArrival(now = Date.now()) {
  tabFocusUntil = now + 10_000;
}

/** md and up: a row of link tabs with counts; below md: one menu of the same links. */
export function ListTabs({
  label,
  tabs,
  current,
}: {
  /** The nav's name: "Accounts", "Campaign status". */
  label: string;
  tabs: readonly ListTab[];
  current: string;
}) {
  const active = tabs.find((tab) => tab.key === current) ?? tabs[0];
  const navRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Date.now() > tabFocusUntil) return;
    tabFocusUntil = 0;
    // The one on screen: the current link from md, the menu's button below it.
    const link = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    const target =
      link && link.getClientRects().length > 0
        ? link
        : menuRef.current?.querySelector<HTMLElement>('button');
    target?.focus();
  }, []);
  return (
    <>
      <nav
        ref={navRef}
        aria-label={label}
        className="hidden gap-1 overflow-x-auto border-b border-neutral-6 md:flex"
      >
        {tabs.map((tab) => {
          const isCurrent = tab.key === current;
          return (
            <AddressLink
              key={tab.key}
              href={tab.href}
              aria-current={isCurrent ? 'page' : undefined}
              aria-label={tab.name}
              className={cn(
                TAB_LINK,
                isCurrent &&
                  'text-neutral-1 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand-strong',
              )}
            >
              {tab.label}
              <CountChip count={tab.count} />
            </AddressLink>
          );
        })}
      </nav>
      {active ? (
        <div ref={menuRef} className="md:hidden">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="touch"
                aria-label={`${label}: ${active.name}`}
                className="w-full justify-between border-input bg-white text-neutral-1"
              >
                {active.menuText}
                <ChevronDown className="size-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
              {tabs.map((tab) => {
                const isCurrent = tab.key === current;
                return (
                  <DropdownMenuItem key={tab.key} asChild className="h-12">
                    <AddressLink href={tab.href} aria-current={isCurrent ? 'page' : undefined}>
                      {isCurrent ? (
                        <Check className="size-4 text-brand-strong" aria-hidden />
                      ) : (
                        <span aria-hidden className="size-4" />
                      )}
                      {tab.menuText}
                    </AddressLink>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------ search

/** Another tab's rows can't load offline: the old rows stay busy under this line (F12 States). */
export const OFFLINE_LIST_WORDS = "You're offline. This list shows when you're back online.";

export const MIN_SEARCH = 2;

/**
 * The list's search box: debounced 300 ms, replaces the address (no history entry per letter),
 * "Type at least 2 characters." under one character, and a 44 px clear button.
 */
export function ListSearch({
  label,
  value,
  description,
  onSearch,
  className = 'w-full md:w-96',
}: {
  label: string;
  /** The search in the address now. */
  value: string;
  /** A screen-reader line ("You can also paste an account id."). */
  description?: string;
  onSearch: (q: string) => void;
  className?: string;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  const debouncer = useDebouncer(
    (next: string) => {
      const q = next.trim();
      onSearch(q.length >= MIN_SEARCH ? q : '');
    },
    { wait: 300 },
  );
  const [lastValue, setLastValue] = useState(value);
  if (value !== lastValue) {
    setLastValue(value);
    if (text.trim() !== value) setText(value);
  }
  const tooShort = text.trim().length > 0 && text.trim().length < MIN_SEARCH;
  return (
    <search className={className}>
      <form
        className="w-full"
        onSubmit={(event) => {
          event.preventDefault();
          debouncer.cancel();
          const q = text.trim();
          onSearch(q.length >= MIN_SEARCH ? q : '');
        }}
      >
        <label htmlFor={`${id}-q`} className="block text-body-5 font-medium text-neutral-2">
          {label}
        </label>
        <div className="relative mt-1.5">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-neutral-3"
            aria-hidden
          />
          <input
            ref={inputRef}
            id={`${id}-q`}
            type="search"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            value={text}
            aria-describedby={
              [description ? `${id}-desc` : '', tooShort ? `${id}-hint` : '']
                .filter(Boolean)
                .join(' ') || undefined
            }
            onChange={(event) => {
              setText(event.target.value);
              debouncer.maybeExecute(event.target.value);
            }}
            className="h-11 w-full rounded-xl border border-input bg-white pr-11 pl-10 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid [&::-webkit-search-cancel-button]:hidden"
          />
          {text ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-touch"
              aria-label="Clear search"
              className="absolute top-0 right-0 text-neutral-3"
              onClick={() => {
                debouncer.cancel();
                setText('');
                onSearch('');
                inputRef.current?.focus();
              }}
            >
              <X className="size-4" aria-hidden />
            </Button>
          ) : null}
        </div>
        {description ? (
          <p id={`${id}-desc`} className="sr-only">
            {description}
          </p>
        ) : null}
        {tooShort ? (
          <p id={`${id}-hint`} className="mt-1 text-caption text-neutral-3">
            Type at least 2 characters.
          </p>
        ) : null}
      </form>
    </search>
  );
}

/** A native select in the toolbar's look (sort, placement, status). */
export function ToolbarSelect({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-body-5 font-medium text-neutral-2">
        {label}
      </label>
      <div className="relative mt-1.5">
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-11 w-full appearance-none rounded-xl border border-input bg-white pr-10 pl-4 text-body-4 text-neutral-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <ChevronDown
          className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-neutral-3"
          aria-hidden
        />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ chips and pager

/** The active filters as removable chips, then "Clear all" (F11 1.2). */
export function ActiveChips({
  chips,
  onRemove,
  onClear,
}: {
  chips: readonly { key: string; label: string }[];
  onRemove: (key: string) => void;
  onClear: () => void;
}) {
  if (chips.length === 0) return null;
  return (
    <ul className="flex flex-wrap items-center gap-2">
      {chips.map((chip) => (
        <li key={chip.key}>
          <button
            type="button"
            onClick={() => onRemove(chip.key)}
            className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-neutral-5 bg-white px-3 text-body-5 font-medium text-neutral-1 hover:bg-neutral-7 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          >
            <span aria-hidden>{chip.label}</span>
            <span className="sr-only">Remove filter: {chip.label}</span>
            <X className="size-4 text-neutral-3" aria-hidden />
          </button>
        </li>
      ))}
      <li>
        <button
          type="button"
          onClick={onClear}
          className="inline-flex h-11 items-center px-2 text-body-5 font-medium text-neutral-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
        >
          Clear all
        </button>
      </li>
    </ul>
  );
}

/** "Showing 1–50 of 120" with Previous and Next (50 a page). */
export function ListPager({
  page,
  pageCount,
  pageSize,
  total,
  hrefFor,
}: {
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
  hrefFor: (page: number) => Route;
}) {
  if (total === 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const link = (target: number, label: 'Previous' | 'Next', end: boolean) => {
    const icon =
      label === 'Previous' ? (
        <ChevronLeft className="size-4" aria-hidden />
      ) : (
        <ChevronRight className="size-4" aria-hidden />
      );
    return end ? (
      <Button
        type="button"
        variant="outline"
        size="touch"
        aria-disabled
        className={BLOCKED_BUTTON_CLASS}
      >
        {label === 'Previous' ? icon : null}
        {label}
        {label === 'Next' ? icon : null}
      </Button>
    ) : (
      <Button asChild variant="outline" size="touch" className="bg-white">
        <AddressLink href={hrefFor(target)}>
          {label === 'Previous' ? icon : null}
          {label}
          {label === 'Next' ? icon : null}
        </AddressLink>
      </Button>
    );
  };
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-body-5 text-neutral-3 tabular-nums">
        Showing {from.toLocaleString('en-US')}–{to.toLocaleString('en-US')} of{' '}
        {total.toLocaleString('en-US')}
      </p>
      {pageCount > 1 ? (
        <div className="flex items-center gap-2">
          {link(page - 1, 'Previous', page <= 1)}
          <span className="text-body-5 text-neutral-2 tabular-nums">
            Page {page} of {pageCount}
          </span>
          {link(page + 1, 'Next', page >= pageCount)}
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ live rows

/** A changed row's 600 ms wash (none under reduced motion); nothing is announced. */
export function useWash(ref: React.RefObject<HTMLElement | null>, stamp: number) {
  useMotion(
    (motion) => {
      if (!ref.current || stamp === 0 || motion.reduced) return;
      motion.fromTo(
        ref.current,
        { backgroundColor: 'var(--color-neutral-7)' },
        {
          backgroundColor: 'rgba(255,255,255,0)',
          duration: 0.6,
          ease: 'power1.out',
          clearProps: 'backgroundColor',
        },
      );
    },
    { scope: ref, dependencies: [stamp] },
  );
}

interface PageWithRows<Q, R extends { id: string }> {
  query: Q;
  rows: R[];
}

/**
 * Same-query refreshes keep the rows where they were (a row that stops matching stays until the
 * next search, sort, filter or page); a new query replaces them. With `addNew`, a row new to the
 * query comes in where the server places it (F12 N1).
 */
export function useStableRows<Q, R extends { id: string }, P extends PageWithRows<Q, R>>(
  page: P,
  placeholder: boolean,
  rowId: (row: R) => string = (row) => row.id,
  { addNew = false }: { addNew?: boolean } = {},
): P {
  const key = JSON.stringify(page.query);
  const [held, setHeld] = useState<{ key: string; source: P; page: P }>({
    key,
    source: page,
    page,
  });
  if (!placeholder && held.source !== page) {
    if (held.key !== key) {
      setHeld({ key, source: page, page });
    } else {
      setHeld({
        key,
        source: page,
        page: { ...page, rows: heldRows(held.page.rows, page.rows, rowId, { addNew }) },
      });
    }
  }
  return held.key === key || placeholder ? held.page : page;
}

/**
 * Rows an action answered for (a pause, a switch-off), drawn over the list's own until the server's
 * list holds them again: a row that left its tab still shows its new chip where it stood.
 */
export function usePatchedRows<R extends { id: string }, P extends { rows: R[] }>(
  latest: { rows: readonly { id: string }[] },
  page: P,
) {
  const [patches, setPatches] = useState<ReadonlyMap<string, R>>(new Map());
  const [seen, setSeen] = useState(latest);
  if (latest !== seen) {
    setSeen(latest);
    if (patches.size > 0) {
      const next = new Map(patches);
      for (const row of latest.rows) next.delete(row.id);
      if (next.size !== patches.size) setPatches(next);
    }
  }
  const patched =
    patches.size === 0
      ? page
      : { ...page, rows: page.rows.map((row) => patches.get(row.id) ?? row) };
  const patch = (row: R) => setPatches((current) => new Map(current).set(row.id, row));
  return [patched, patch] as const;
}

/** A results box's empty or no-match state inside the list's frame. */
export function ResultsBox({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-neutral-6 bg-white px-4 py-10">{children}</div>;
}
