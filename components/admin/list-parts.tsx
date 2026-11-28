'use client';

import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useMotion } from '@/lib/motion';

/*
 * Parts the staff lists share (F6 design 7.3 to 7.10, F11 design 1.2): the tab's count chip, the
 * sortable header's button, the busy bar over a table while the next answer comes, and the
 * skeleton timing rule. Each list keeps its own query and address; these only draw.
 */

/** The number is drawn by CSS, so the tab's name says it once, in words ("Banned, 3 accounts"). */
export function CountChip({ count }: { count: number }) {
  return (
    <span
      aria-hidden
      data-count={count}
      className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-neutral-7 px-1.5 text-caption font-semibold text-neutral-1 tabular-nums after:content-[attr(data-count)]"
    />
  );
}

/** A sortable column's button inside its `th[aria-sort]` (F6 7.5). */
export function SortHeaderButton({
  active,
  dir,
  onSort,
  children,
}: {
  active: boolean;
  dir: 'asc' | 'desc';
  onSort: () => void;
  children: ReactNode;
}) {
  const Icon = !active ? ArrowUpDown : dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={onSort}
      className="-mx-3 inline-flex h-11 items-center gap-1.5 px-3 hover:text-neutral-1 focus-visible:-outline-offset-2"
    >
      {children}
      <Icon className="size-3.5" aria-hidden />
    </button>
  );
}

/** A 2 px bar sweeping the table's top edge while a sort or filter loads (static, reduced). */
export function BusyBar() {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 150);
    return () => clearTimeout(timer);
  }, []);
  useMotion(
    (motion) => {
      if (!ref.current || !shown) return;
      motion.fromTo(
        ref.current,
        { xPercent: -100 },
        { xPercent: 100, duration: 0.9, ease: 'none', repeat: -1 },
      );
    },
    { scope: ref, dependencies: [shown] },
  );
  if (!shown) return null;
  return (
    <div aria-hidden className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden">
      <div ref={ref} className="h-full w-1/2 bg-brand-strong motion-reduce:w-full" />
    </div>
  );
}

/** True after `flag` has held for 150 ms, then for at least 300 ms (F1 skeleton rule). */
export function useSkeletonFlag(flag: boolean) {
  const [shown, setShown] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (flag) {
      const timer = setTimeout(() => {
        since.current = Date.now();
        setShown(true);
      }, 150);
      return () => clearTimeout(timer);
    }
    const hold = Math.max(0, 300 - (Date.now() - since.current));
    const timer = setTimeout(() => setShown(false), shown ? hold : 0);
    return () => clearTimeout(timer);
  }, [flag, shown]);
  return shown;
}
