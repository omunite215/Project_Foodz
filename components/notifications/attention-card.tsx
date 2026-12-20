import {
  ClipboardList,
  LifeBuoy,
  type LucideIcon,
  Megaphone,
  TriangleAlert,
  UserRoundPlus,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import type { AttentionKind, AttentionLine } from '@/lib/notifications/attention';
import { noticeTime } from '@/lib/notifications/text';
import { cn } from '@/lib/utils';

/*
 * Needs attention (F17 design 7.3): worked out when the page is drawn, from the reads the role
 * may see. Each line is a card with its sentence, its time and a link to the place to act.
 * Urgent lines (orders waiting, urgent and overdue cases) take the warning banner's look and
 * "Urgent: " for screen readers. A source that failed or was slow is named, never hidden.
 */

const URGENT: ReadonlySet<AttentionKind> = new Set(['order-new', 'case-urgent', 'case-overdue']);

const ICONS: Record<AttentionKind, LucideIcon> = {
  'order-new': ClipboardList,
  'case-urgent': LifeBuoy,
  'case-overdue': LifeBuoy,
  'partner-applications': UserRoundPlus,
  'campaign-hidden': Megaphone,
};

const SOURCE_WORDS: Record<string, string> = {
  orders: 'the order board',
  cases: 'support cases',
  partners: 'partner applications',
  campaigns: 'campaigns',
  all: 'what needs attention',
};

export function AttentionCard({
  lines,
  more,
  unavailable,
  timeZone,
}: {
  lines: AttentionLine[];
  more: number;
  unavailable: string[];
  timeZone: string;
}) {
  const total = lines.reduce((sum, line) => sum + line.count, 0);
  return (
    <section aria-labelledby="attention-title">
      <h2
        id="attention-title"
        className="flex items-center gap-2 text-body-3 font-semibold text-neutral-1"
      >
        Needs attention
        {total > 0 ? (
          <>
            <span
              aria-hidden
              className="rounded-full bg-neutral-7 px-2 text-body-5 font-semibold text-neutral-2 tabular-nums"
            >
              {total}
            </span>
            <span className="sr-only">, {total === 1 ? '1 item' : `${total} items`}</span>
          </>
        ) : null}
      </h2>
      {lines.length === 0 && unavailable.length === 0 ? (
        <p className="mt-3 rounded-xl border border-neutral-6 bg-white p-4 text-body-5 text-neutral-3">
          Nothing needs attention right now.
        </p>
      ) : null}
      {lines.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {lines.map((line) => {
            const urgent = URGENT.has(line.kind);
            const Icon = urgent ? TriangleAlert : ICONS[line.kind];
            return (
              <li
                key={`${line.kind}-${line.href}`}
                className={cn(
                  'flex flex-col gap-3 rounded-xl p-4 md:flex-row md:items-center md:gap-4',
                  urgent ? 'bg-tag-6-bg' : 'border border-neutral-6 bg-white',
                )}
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <Icon
                    className={cn(
                      'mt-0.5 size-5 shrink-0',
                      urgent ? 'text-warning-strong' : 'text-neutral-3',
                    )}
                    aria-hidden
                  />
                  <p className="min-w-0 flex-1 text-body-5 text-neutral-1 md:text-body-4">
                    {urgent ? <span className="sr-only">Urgent: </span> : null}
                    {line.words}
                  </p>
                  <time dateTime={line.at} className="shrink-0 text-body-5 text-neutral-3">
                    {noticeTime(line.at, timeZone)}
                  </time>
                </div>
                <Link
                  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- built by the attention rules from staff routes
                  href={line.href as Route}
                  className="inline-flex h-11 shrink-0 items-center justify-center rounded-full border border-neutral-5 bg-white px-4 text-body-5 font-semibold text-neutral-1 hover:bg-neutral-7"
                >
                  Open
                  <span className="sr-only">: {line.words}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      {more > 0 ? (
        <p className="mt-2 text-body-5 text-neutral-3">
          And {more} more. Open each list to see them all.
        </p>
      ) : null}
      {unavailable.length > 0 ? (
        <output className="mt-2 block text-body-5 text-neutral-3">
          We couldn&apos;t check{' '}
          {unavailable.map((source) => SOURCE_WORDS[source] ?? source).join(', ')} just now. Reload
          the page to try again.
        </output>
      ) : null}
    </section>
  );
}
