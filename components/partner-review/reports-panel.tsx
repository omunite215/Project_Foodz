'use client';

import { useQuery } from '@tanstack/react-query';
import { Flag } from 'lucide-react';
import Link from 'next/link';
import type { Ref } from 'react';
import { partnerReportsAction } from '@/server/modules/support/staff-actions';
import { CATEGORY_WORDS, INCIDENT_WORDS } from '@/server/modules/support/text';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { STATUS_CHIPS } from '@/lib/admin/support-text';
import { isSitePath } from '@/lib/navigation';

/*
 * The partner page's Reports tab (F10 design 3.23, A81.2): the reports about this courier with
 * their decision, and the reports he sent, newest first; the flag when 3 or more were upheld in
 * 30 days. A table from lg, cards below.
 */

export interface PartnerReportsData {
  partnerId: string;
  upheld30d: number;
  flagged: boolean;
  about: {
    caseId: string;
    number: number;
    at: string;
    category: string;
    outcome: string | null;
    action: string | null;
    byName: string | null;
  }[];
  from: { caseId: string; number: number; at: string; kind: string; status: string }[];
}

const lookup = (table: Record<string, string>, key: string | null) =>
  key ? (Object.entries(table).find(([entry]) => entry === key)?.[1] ?? key) : '—';
const caseHref = (caseId: string) => {
  const href = `/admin/support/${caseId}`;
  return isSitePath(href) ? href : '/admin/support';
};
const DECISIONS: Record<string, string> = { UPHELD: 'Upheld', DISMISSED: 'Dismissed' };
const ACTIONS: Record<string, string> = {
  warn: 'Warned',
  suspend: 'Suspended',
  // F11 A92.5: a report upheld with a ban.
  banned: 'Banned',
  ban: 'Banned',
  none: 'No further action',
};

export function PartnerReportsPanel({
  initial,
  partnerId,
  partnerName,
  timeZone,
  headingRef,
}: {
  initial: PartnerReportsData | null;
  partnerId: string;
  partnerName: string;
  timeZone: string;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const first = partnerName.split(/\s+/)[0] ?? partnerName;
  const query = useQuery({
    queryKey: ['partner-reports', partnerId],
    initialData: initial ?? undefined,
    queryFn: async () => {
      const outcome = await callAction(() => partnerReportsAction({ partnerId }));
      if (!outcome.ok) throw new Error(outcome.error.message);
      return outcome.data;
    },
  });
  const data = query.data;
  const day = (iso: string) =>
    new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone,
    }).format(new Date(iso));

  return (
    <section aria-labelledby="reports-title" className="space-y-6">
      <h2
        id="reports-title"
        ref={headingRef}
        tabIndex={-1}
        className="text-body-2 font-semibold text-neutral-1 focus:outline-none"
      >
        Reports
      </h2>
      {!data ? (
        <FormAlert
          variant="error"
          action={
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={() => void query.refetch()}
            >
              Try again
            </Button>
          }
        >
          We couldn&apos;t load reports. Try again.
        </FormAlert>
      ) : (
        <>
          {data.flagged ? (
            <p className="flex items-center gap-2 rounded-lg border-l-4 border-l-warning-strong bg-tag-6-bg px-3 py-2 text-body-5 text-neutral-1">
              <Flag className="size-3.5 text-warning-strong" aria-hidden />
              {data.upheld30d} upheld reports in 30 days
            </p>
          ) : null}
          <div>
            <h3 className="text-body-4 font-semibold text-neutral-1">Reports about {first}</h3>
            {data.about.length === 0 ? (
              <p className="mt-2 text-body-5 text-neutral-3">No reports about {first}.</p>
            ) : (
              <>
                <table className="mt-3 hidden w-full table-fixed overflow-hidden rounded-2xl border border-neutral-6 bg-white lg:table">
                  <thead className="bg-neutral-7">
                    <tr>
                      {['When', 'Category', 'Decision', 'Action', 'Decided by', 'Case'].map(
                        (label) => (
                          <th
                            key={label}
                            scope="col"
                            className="h-11 px-3 text-left text-body-5 font-medium text-neutral-3"
                          >
                            {label}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-6 text-body-5 text-neutral-1">
                    {data.about.map((row) => (
                      <tr key={row.caseId}>
                        <td className="px-3 py-3">{day(row.at)}</td>
                        <td className="px-3 py-3">{lookup(CATEGORY_WORDS, row.category)}</td>
                        <td className="px-3 py-3">
                          {row.outcome ? lookup(DECISIONS, row.outcome) : 'Open'}
                        </td>
                        <td className="px-3 py-3">{lookup(ACTIONS, row.action)}</td>
                        <td className="px-3 py-3">{row.byName ?? '—'}</td>
                        <td className="px-3 py-3">
                          <Link
                            href={caseHref(row.caseId)}
                            className="underline underline-offset-4"
                          >
                            Case {row.number}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.about
                  .filter((row) => row.action === 'banned' || row.action === 'ban')
                  .map((row) => (
                    <p
                      key={`banned-${row.caseId}`}
                      className="mt-2 hidden text-body-5 text-neutral-3 lg:block"
                    >
                      Banned from case {row.number}
                      {row.byName ? ` by ${row.byName}` : ''}
                    </p>
                  ))}
                <ul className="mt-3 space-y-3 lg:hidden">
                  {data.about.map((row) => (
                    <li
                      key={row.caseId}
                      className="rounded-2xl border border-neutral-6 bg-white p-4 text-body-5 text-neutral-1"
                    >
                      <p className="text-body-4 font-medium">
                        {lookup(CATEGORY_WORDS, row.category)}
                      </p>
                      <p className="text-neutral-3">
                        {day(row.at)} · {row.outcome ? lookup(DECISIONS, row.outcome) : 'Open'}
                        {row.action ? ` · ${lookup(ACTIONS, row.action)}` : ''}
                      </p>
                      <Link
                        href={caseHref(row.caseId)}
                        className="mt-1 inline-flex min-h-11 items-center underline underline-offset-4"
                      >
                        Case {row.number}
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
          <div>
            <h3 className="text-body-4 font-semibold text-neutral-1">Reports from {first}</h3>
            {data.from.length === 0 ? (
              <p className="mt-2 text-body-5 text-neutral-3">No reports from {first}.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {data.from.map((row) => (
                  <li
                    key={row.caseId}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-6 bg-white p-3 text-body-5 text-neutral-1"
                  >
                    <span>
                      {day(row.at)} · {lookup(INCIDENT_WORDS, row.kind)} ·{' '}
                      {lookup(STATUS_CHIPS, row.status)}
                    </span>
                    <Link
                      href={caseHref(row.caseId)}
                      className="inline-flex min-h-11 items-center underline underline-offset-4"
                    >
                      Case {row.number}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
