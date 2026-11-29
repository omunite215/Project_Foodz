'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight,
  CircleHelp,
  Clock,
  Banknote,
  MessageCircleWarning,
  PackageOpen,
  PackageX,
  SearchX,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import { INCIDENT_KINDS, type IncidentKind } from '@/server/modules/support/schema';
import { Button } from '@/components/ui/button';
import { announce } from '@/lib/announce';
import { historyGroups, historyLabel, REPORT_WORDS, statusChip } from '@/lib/partner/report-text';
import { isSitePath } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { DetailsStep } from '../delivery/problem-sheet';
import { earningsKeys } from './earnings-data';

/*
 * Reporting from Earnings history (F10 design 2.6, P66): the delivery's own reports with their
 * chips, and for 7 days after it ended "Report a problem with this delivery", which swaps the
 * sheet to the kinds (no urgent ones: an accident afterwards is a phone call) and then to the
 * details step, where "Send" is the report itself.
 */

interface ReportRef {
  id: string;
  kind: string;
  status: 'sent' | 'in-review' | 'closed';
}

const ICONS: Partial<Record<IncidentKind, typeof Clock>> = {
  'food-not-ready': Clock,
  'food-damaged': PackageOpen,
  'items-missing': PackageX,
  'customer-rude': MessageCircleWarning,
  'cash-not-paid': Banknote,
  address: SearchX,
  'address-unsafe': ShieldAlert,
  vehicle: Wrench,
  other: CircleHelp,
};

const STATUSES = ['sent', 'in-review', 'closed'] as const;
const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
const asKind = (value: unknown): IncidentKind | null =>
  INCIDENT_KINDS.find((kind) => kind === value) ?? null;

/** The delivery detail's F10 fields (the route adds them to F9's detail). */
export function reportsOf(detail: unknown): { reports: ReportRef[]; windowEndsAt: string | null } {
  const raw = field(detail, 'reports');
  const reports = Array.isArray(raw)
    ? raw.flatMap((item: unknown): ReportRef[] => {
        const id = field(item, 'id');
        const kind = field(item, 'kind');
        const status = field(item, 'status');
        const state = STATUSES.find((value) => value === status);
        return typeof id === 'string' && typeof kind === 'string' && state
          ? [{ id, kind, status: state }]
          : [];
      })
    : [];
  const end = field(detail, 'reportWindowEndsAt');
  return { reports, windowEndsAt: typeof end === 'string' ? end : null };
}

const reportHref = (id: string) => {
  const href = `/partner/profile/reports#report-${id}`;
  return isSitePath(href) ? href : '/partner/profile/reports';
};

export function HistoryReports({
  partnerId,
  deliveryId,
  orderNumber,
  dateWords,
  detail,
  cash,
  now,
  practice = false,
}: {
  partnerId: string;
  deliveryId: string;
  orderNumber: string;
  dateWords: string;
  detail: unknown;
  cash: boolean;
  now: number;
  /** Riley's practice rows (P72.1): the link always shows; Send is refused as the demo. */
  practice?: boolean;
}) {
  const queryClient = useQueryClient();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const linkRef = useRef<HTMLButtonElement>(null);
  const [step, setStep] = useState<
    { kind: 'detail' } | { kind: 'kinds' } | { kind: 'details'; incident: IncidentKind }
  >({
    kind: 'detail',
  });
  const { reports, windowEndsAt } = reportsOf(detail);
  const open = practice || (windowEndsAt !== null && Date.parse(windowEndsAt) > now);
  const reported = new Map(reports.map((report) => [report.kind, report]));
  const focusHeading = () => requestAnimationFrame(() => headingRef.current?.focus());

  if (step.kind === 'kinds') {
    return (
      <section aria-labelledby="history-kinds" className="mt-4">
        <h3
          id="history-kinds"
          ref={headingRef}
          tabIndex={-1}
          className="font-heading text-title-2 text-strong outline-none"
        >
          Report a problem with order {orderNumber}
        </h3>
        {historyGroups(cash).map((group) => (
          <KindGroup
            key={group.title || 'other'}
            title={group.title}
            kinds={group.kinds}
            reported={reported}
            onPick={(incident) => {
              setStep({ kind: 'details', incident });
              focusHeading();
            }}
          />
        ))}
        <Button
          type="button"
          variant="outline"
          size="dock"
          className="mt-4 bg-card text-strong"
          onClick={() => {
            setStep({ kind: 'detail' });
            requestAnimationFrame(() => linkRef.current?.focus());
          }}
        >
          Back
        </Button>
      </section>
    );
  }
  if (step.kind === 'details') {
    return (
      <section aria-labelledby="history-details" className="mt-4">
        <h3
          id="history-details"
          ref={headingRef}
          tabIndex={-1}
          className="font-heading text-title-2 text-strong outline-none"
        >
          {historyLabel(step.incident)}
        </h3>
        <DetailsStep
          deliveryId={deliveryId}
          kind={step.incident}
          label={historyLabel(step.incident)}
          history={{ line: `Order ${orderNumber} · ${dateWords}` }}
          onSent={() => {
            announce(REPORT_WORDS.sentLine);
            void queryClient.invalidateQueries({
              queryKey: earningsKeys.delivery(partnerId, deliveryId),
            });
            setStep({ kind: 'detail' });
            requestAnimationFrame(() => linkRef.current?.focus());
          }}
          onSkip={() => {
            setStep({ kind: 'kinds' });
            focusHeading();
          }}
        />
      </section>
    );
  }
  return (
    <>
      {reports.length > 0 ? (
        <ul className="mt-4 space-y-2">
          {reports.map((report) => {
            const chip = statusChip(report.status);
            const kind = asKind(report.kind);
            return (
              <li key={report.id}>
                <Link
                  href={reportHref(report.id)}
                  className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 text-body-4 text-strong hover:bg-muted"
                >
                  <span className="min-w-0 flex-1">{kind ? historyLabel(kind) : report.kind}</span>
                  <span
                    aria-label={chip.name}
                    className={cn(
                      'inline-flex h-7 shrink-0 items-center rounded-md px-2.5 text-body-5 font-medium',
                      report.status === 'closed' ? 'bg-success-soft' : 'bg-muted',
                    )}
                  >
                    {chip.label}
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      {open ? (
        <button
          ref={linkRef}
          type="button"
          onClick={() => {
            setStep({ kind: 'kinds' });
            focusHeading();
          }}
          className="mt-4 inline-flex h-12 items-center text-button-2 font-medium text-strong underline underline-offset-4"
        >
          Report a problem with this delivery
        </button>
      ) : windowEndsAt ? (
        <p className="mt-4 text-body-5 text-muted-foreground">{REPORT_WORDS.olderCall}</p>
      ) : null}
    </>
  );
}

function KindGroup({
  title,
  kinds,
  reported,
  onPick,
}: {
  title: string;
  kinds: readonly IncidentKind[];
  reported: Map<string, ReportRef>;
  onPick: (kind: IncidentKind) => void;
}) {
  const id = useId();
  return (
    <div className={cn(title ? 'mt-4' : 'mt-5 border-t border-border pt-5')}>
      {title ? (
        <h4 id={id} className="text-body-5 font-medium text-muted-foreground">
          {title}
        </h4>
      ) : null}
      <ul aria-labelledby={title ? id : undefined} className={cn('space-y-2', title && 'mt-2')}>
        {kinds.map((kind) => {
          const Icon = ICONS[kind] ?? CircleHelp;
          const existing = reported.get(kind);
          const content = (
            <>
              <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1">{historyLabel(kind)}</span>
              {existing ? (
                <span className="inline-flex h-7 items-center rounded-md bg-muted px-2.5 text-body-5 font-medium">
                  {statusChip(existing.status).label}
                </span>
              ) : null}
            </>
          );
          const className =
            'flex min-h-14 w-full items-center gap-3 rounded-xl border border-border bg-card px-4 text-left text-body-4 font-medium text-strong hover:bg-muted';
          return (
            <li key={kind}>
              {existing ? (
                <Link href={reportHref(existing.id)} className={className}>
                  {content}
                </Link>
              ) : (
                <button type="button" onClick={() => onPick(kind)} className={className}>
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
