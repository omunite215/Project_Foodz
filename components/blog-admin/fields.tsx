import type { ReactNode } from 'react';
import { counterOf } from '@/lib/admin/campaign-form';
import { cn } from '@/lib/utils';

/** The editor's cards, labels and counters, as the dish editor draws them (F12.5 design 3). */

export const CARD = 'rounded-2xl border border-neutral-6 bg-white p-5 md:p-6';
export const LABEL = 'block text-body-4 font-medium text-neutral-1';
export const HINT = 'mt-1 text-body-5 text-neutral-3';

export const describedBy = (...ids: (string | false | null | undefined)[]) =>
  ids.filter(Boolean).join(' ') || undefined;

/** "42/80": the count against the cap the field shows, red once it's over. */
export function Counter({ value, cap, id }: { value: string; cap: number; id?: string }) {
  const counter = counterOf(value, cap);
  return (
    <span
      id={id}
      className={cn(
        'text-caption tabular-nums',
        counter.over ? 'font-medium text-destructive' : 'text-neutral-3',
      )}
    >
      {counter.words}
    </span>
  );
}

export function Section({
  id,
  title,
  lead,
  children,
}: {
  id: string;
  title: string;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className={cn(CARD, 'space-y-5')}>
      <div>
        <h2 id={id} className="text-body-3 font-semibold text-neutral-1">
          {title}
        </h2>
        {lead ? <p className={HINT}>{lead}</p> : null}
      </div>
      {children}
    </section>
  );
}
