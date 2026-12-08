'use client';

import {
  ArrowUpRight,
  CircleAlert,
  Ellipsis,
  EyeOff,
  Flag,
  HandCoins,
  Maximize2,
  MessageCircleQuestion,
  Send,
  ShieldBan,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { Fragment, type ReactNode, useId, useRef, useState } from 'react';
import {
  addCaseNoteAction,
  casePhotoLinksAction,
  replyCaseAction,
} from '@/server/modules/support/staff-actions';
import { showBoardNotice } from '@/components/admin/board-notices';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton } from '@/components/forms/submit-button';
import { PaymentRows } from '@/components/board/detail/staff-order-detail';
import { DocumentViewer, type ViewerLink } from '@/components/partner-review/document-viewer';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { callAction } from '@/lib/action-result';
import { caseTimesRows, firstName, KIND_CHIPS, shortPerson } from '@/lib/admin/support-text';
import { methodLine } from '@/lib/board/text';
import { formatPrice } from '@/lib/format';
import { clockOf, counterWords, shortDay } from '@/lib/help-text';
import { isSitePath } from '@/lib/navigation';
import { displayPhone } from '@/lib/phone';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import type { FullCaseView } from '../case-types';

/*
 * The case page's blocks (F10 design 3.8 to 3.14, 3.18 to 3.20): what was claimed and said on
 * the left, the evidence on the right. Every figure and word of state is the server's; notes and
 * texts are plain (whitespace-pre-wrap, links never clickable).
 */

export const CARD = 'rounded-2xl border border-neutral-6 bg-white p-5 md:p-6';
export const H2 = 'text-body-3 font-semibold text-neutral-1';
const PLAIN = 'whitespace-pre-wrap [overflow-wrap:anywhere]';
const QUOTE = cn('border-l-2 border-neutral-6 pl-3 text-body-4 text-neutral-1', PLAIN);

export function Section({
  id,
  title,
  end,
  children,
  className,
}: {
  id: string;
  title: ReactNode;
  end?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-labelledby={id} className={cn(CARD, className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id={id} className={H2}>
          {title}
        </h2>
        {end}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export const route = (href: string, fallback: Route = '/admin/support'): Route =>
  isSitePath(href) ? href : fallback;
const caseLink = (caseId: string) => route(`/admin/support/${caseId}`);
const kindChip = (kind: string) =>
  Object.entries(KIND_CHIPS).find(([key]) => key === kind)?.[1] ?? kind;

// ------------------------------------------------------------------ photos (3.9)

type Photo = FullCaseView['photos'][number];

export function CasePhotos({ view, timeZone }: { view: FullCaseView; timeZone: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const [links, setLinks] = useState<Record<string, ViewerLink>>({});
  const openers = useRef<(HTMLButtonElement | null)[]>([]);
  const photos = view.photos;
  if (photos.length === 0) return null;
  const who = (photo: Photo) =>
    photo.from === 'courier' ? firstName(view.courier?.name) : firstName(view.customer.name);
  const deleted = photos.filter((photo) => photo.status === 'deleted').length;
  const shown = photos.filter((photo) => photo.status !== 'deleted');
  const total = shown.length;
  const fresh = async (photoId: string): Promise<ViewerLink | null> => {
    const outcome = await callAction(() => casePhotoLinksAction({ caseId: view.caseId }));
    if (!outcome.ok) return null;
    const next: Record<string, ViewerLink> = {};
    for (const photo of outcome.data.photos) {
      if (photo.url) next[photo.photoId] = { url: photo.url, expiresAt: photo.expiresAt };
    }
    setLinks(next);
    return next[photoId] ?? null;
  };
  const current = open === null ? null : shown[open];
  const linkOf = (photo: Photo): ViewerLink | null =>
    links[photo.photoId] ?? (photo.url ? { url: photo.url, expiresAt: photo.expiresAt } : null);
  return (
    <div className="mt-4">
      <h3 className="text-body-5 font-medium text-neutral-3">Photos ({total})</h3>
      <ul className="mt-2 flex flex-wrap gap-3">
        {shown.map((photo, index) => {
          const name = `Photo ${index + 1} of ${total} from ${who(photo)}`;
          return (
            <li key={photo.photoId}>
              {photo.status === 'ready' && photo.url ? (
                <button
                  ref={(element) => {
                    openers.current[index] = element;
                  }}
                  type="button"
                  aria-label={name}
                  onClick={() => setOpen(index)}
                  className="relative block size-24 overflow-hidden rounded-xl border border-neutral-6 bg-neutral-7"
                >
                  {/* A 5-minute private link; never through the optimizer. */}
                  {/* oxlint-disable-next-line nextjs/no-img-element */}
                  <img
                    src={photo.url}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="size-full object-cover"
                  />
                  <span className="absolute right-1 bottom-1 inline-flex items-center gap-1 rounded-md bg-white/90 px-1.5 py-0.5 text-caption font-medium text-neutral-1">
                    <Maximize2 className="size-3" aria-hidden />
                    Open
                  </span>
                </button>
              ) : (
                <span className="flex size-24 flex-col items-center justify-center gap-1 rounded-xl border border-neutral-6 bg-neutral-7 p-2 text-center text-caption text-neutral-1">
                  {photo.status === 'refused' ? (
                    <>
                      <CircleAlert className="size-4 text-destructive" aria-hidden />
                      This photo couldn&apos;t be used.
                    </>
                  ) : (
                    <>
                      <Spinner className="size-4 motion-reduce:animate-none" />
                      Checking photo
                    </>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {deleted > 0 ? (
        <p className="mt-2 text-body-5 text-neutral-3">
          {deleted} photo{deleted === 1 ? '' : 's'} (deleted after 180 days)
        </p>
      ) : null}
      {current && open !== null ? (
        <DocumentViewer
          open
          title={`Photo ${open + 1} of ${total} from ${who(current)} · ${clockOf(current.at, timeZone)}`}
          alt={`Photo ${open + 1} of ${total} from ${who(current)}`}
          link={linkOf(current)}
          onFreshLink={() => fresh(current.photoId)}
          onClose={() => {
            const at = open;
            setOpen(null);
            requestAnimationFrame(() => openers.current[at]?.focus());
          }}
          gallery={{
            onPrevious: open > 0 ? () => setOpen(open - 1) : null,
            onNext: open < total - 1 ? () => setOpen(open + 1) : null,
          }}
        />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ the request (3.8, 3.17)

export function RequestBlock({
  view,
  timeZone,
  outcomeRef,
  bar,
  onRetry,
  onCreditInstead,
}: {
  view: FullCaseView;
  timeZone: string;
  outcomeRef: React.RefObject<HTMLHeadingElement | null>;
  bar: ReactNode;
  onRetry: (() => void) | null;
  onCreditInstead: (() => void) | null;
}) {
  const request = view.request;
  if (!request) return null;
  const first = firstName(view.customer.name);
  const money = view.money;
  const refund = money.refund;
  const failed = refund?.state === 'failed';
  return (
    <Section id="case-request" title={`What ${first} asked for`}>
      {failed && refund ? (
        <FormAlert variant="error" className="mb-4">
          <p className="text-body-4 font-semibold">Refund failed · {formatPrice(refund.cents)}</p>
          <p>
            {refund.attempts > 1
              ? "Stripe couldn't refund this card again."
              : "Stripe couldn't refund this card."}
          </p>
          {onRetry || onCreditInstead ? (
            <div className="mt-3 flex flex-wrap gap-3">
              {onRetry ? (
                <Button type="button" size="kitchen" onClick={onRetry}>
                  Try again
                </Button>
              ) : null}
              {onCreditInstead ? (
                <Button
                  type="button"
                  variant="outline"
                  size="kitchen"
                  className="bg-white"
                  onClick={onCreditInstead}
                >
                  Give credit instead
                </Button>
              ) : null}
            </div>
          ) : null}
        </FormAlert>
      ) : null}
      <ul className="divide-y divide-neutral-6 text-body-4 text-neutral-1">
        {request.lines.map((line) => (
          <li key={line.lineId} className="flex justify-between gap-4 py-2 tabular-nums">
            <span className="min-w-0 [overflow-wrap:anywhere]">{line.words}</span>
            <span className="shrink-0">{formatPrice(line.figureCents)}</span>
          </li>
        ))}
        <li className="flex justify-between gap-4 py-2 font-semibold tabular-nums">
          <span>Asked</span>
          <span>{formatPrice(request.lines.reduce((sum, line) => sum + line.figureCents, 0))}</span>
        </li>
      </ul>
      {request.kind === 'never-arrived' && request.paidCourier !== null ? (
        request.paidCourier ? (
          <p className="mt-3 text-body-5 text-neutral-2">{first} says they paid the courier.</p>
        ) : (
          <p className="mt-3 flex items-center gap-2 rounded-lg border-l-4 border-l-warning-strong bg-tag-6-bg px-3 py-2 text-body-5 text-neutral-1">
            <HandCoins className="size-3.5 text-warning-strong" aria-hidden />
            {first} says they didn&apos;t pay the courier.
          </p>
        )
      ) : null}
      {request.note ? (
        <div className="mt-4">
          <p className="text-body-5 text-neutral-3">{first}&apos;s note</p>
          <p className={cn('mt-1', QUOTE)}>{request.note}</p>
        </div>
      ) : null}
      <CasePhotos view={view} timeZone={timeZone} />
      <p className="mt-4 text-body-5 text-neutral-2">
        {money.paidWith === 'cash'
          ? 'Paid in cash: money goes back as Foodz credit.'
          : `Paid by card: money goes back to ${money.cardLabel ?? 'the card'}.`}
      </p>
      {money.decision ? (
        <div className="mt-4 rounded-xl bg-neutral-7 p-4 text-body-5 text-neutral-1">
          <h3
            ref={outcomeRef}
            tabIndex={-1}
            className="text-body-4 font-semibold focus:outline-none"
          >
            {decisionHeading(view)}
          </h3>
          <p className="mt-0.5 text-neutral-3 tabular-nums">{money.decision.byWords}</p>
          {money.decision.message ? (
            <p className={cn('mt-2', PLAIN)}>Message: {money.decision.message}</p>
          ) : null}
          {refund && !failed ? (
            <p className="mt-2">
              {refund.state === 'succeeded'
                ? `Refunded ${formatPrice(refund.cents)} to ${money.cardLabel ?? 'the card'}`
                : refund.state === 'sample'
                  ? "Sample order: there's no card payment to refund."
                  : `Refund pending · ${formatPrice(refund.cents)}${refund.attempts > 1 ? ' · second try' : ''}`}
            </p>
          ) : null}
        </div>
      ) : (
        <h3 ref={outcomeRef} tabIndex={-1} className="sr-only">
          Not decided yet
        </h3>
      )}
      {bar}
    </Section>
  );
}

function decisionHeading(view: FullCaseView): string {
  const decision = view.money.decision;
  if (!decision) return '';
  if (decision.outcome === 'REJECTED' || view.status === 'REJECTED') return 'Rejected';
  if (decision.outcome === 'NOTHING_OWED') return 'Closed with a message: nothing owed';
  const where =
    decision.route === 'credit' || decision.route === 'credit-instead' ? ' as credit' : '';
  return `${view.status === 'PART_APPROVED' ? 'Partly approved' : 'Approved'} ${decision.totalWords}${where}`;
}

// ------------------------------------------------------------------ reports (3.19, 3.20) and order help (3.18)

export function ReportBlock({
  view,
  timeZone,
  bar,
}: {
  view: FullCaseView;
  timeZone: string;
  bar: ReactNode;
}) {
  const report = view.report;
  if (!report) return null;
  return (
    <Section id="case-report" title={`${firstName(view.customer.name)}'s report`}>
      <p className="text-body-4 font-medium text-neutral-1">{report.categoryWords}</p>
      {report.description ? <p className={cn('mt-2', QUOTE)}>{report.description}</p> : null}
      <CasePhotos view={view} timeZone={timeZone} />
      {bar}
    </Section>
  );
}

export function IncidentBlock({
  view,
  timeZone,
  bar,
}: {
  view: FullCaseView;
  timeZone: string;
  bar: ReactNode;
}) {
  const incident = view.incident;
  if (!incident) return null;
  const courier = firstName(view.courier?.name);
  return (
    <>
      {view.urgent ? (
        <section
          aria-labelledby="case-urgent"
          className={cn(CARD, 'border-l-4 border-l-destructive')}
        >
          <h2 id="case-urgent" className="text-body-2 font-semibold text-neutral-1">
            {incident.kind === 'accident'
              ? `${courier} had an accident`
              : `${courier} doesn't feel safe`}
          </h2>
          <p className="mt-3 text-body-4 text-neutral-1">
            Order {view.orderNumber} · for {firstName(view.customer.name)}
          </p>
          <p className="mt-3">
            <Link
              href="/admin/map"
              className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
            >
              Open on the live map
            </Link>
          </p>
        </section>
      ) : null}
      <Section id="case-incident" title={`${courier}'s report`}>
        <p className="text-body-4 font-medium text-neutral-1">{incident.kindWords}</p>
        {incident.kitchenWords ? (
          <p className="mt-1 text-body-5 text-neutral-2 tabular-nums">{incident.kitchenWords}</p>
        ) : null}
        {incident.note ? <p className={cn('mt-2', QUOTE)}>{incident.note}</p> : null}
        <CasePhotos view={view} timeZone={timeZone} />
        {bar}
      </Section>
    </>
  );
}

const CANCEL_REASONS: Record<string, string> = {
  mistake: 'I ordered by mistake',
  'too-long': "It's taking too long",
  change: 'I need to change my order',
  other: 'Something else',
};

export function OrderHelpBlock({ view, bar }: { view: FullCaseView; bar: ReactNode }) {
  const help = view.orderHelp;
  if (!help) return null;
  return (
    <Section id="case-order-help" title="The order now">
      <p className="mb-3 inline-flex h-7 items-center rounded-md bg-neutral-7 px-2.5 text-body-5 font-medium whitespace-nowrap text-neutral-1">
        {help.orderStatusWords}
      </p>
      <p className="text-body-4 text-neutral-1">
        {help.kind === 'cancel'
          ? (CANCEL_REASONS[help.reason ?? ''] ?? 'Asked to cancel')
          : 'Says the order is late'}
      </p>
      {help.note ? <p className={cn('mt-2', QUOTE)}>{help.note}</p> : null}
      {bar}
    </Section>
  );
}

// ------------------------------------------------------------------ money (3.10)

export function MoneyBlock({ view }: { view: FullCaseView }) {
  const money = view.money;
  return (
    <Section
      id="case-money"
      title={`Order ${view.orderNumber}`}
      end={
        <Link
          href={route(`/admin/orders/${view.orderId}`, '/admin/orders')}
          className="text-body-5 font-medium underline underline-offset-4"
        >
          Open order
        </Link>
      }
    >
      <div className="rounded-xl border border-neutral-6 bg-neutral-8 p-4">
        <p className="text-body-5 text-neutral-3">Refundable now</p>
        <p className="mt-1 text-title-2 font-semibold text-neutral-1 tabular-nums">
          {formatPrice(money.refundableNowCents)}
        </p>
        <p className="mt-1 text-body-5 text-neutral-2 tabular-nums">
          Paid {formatPrice(money.paidCents)} · refunded {formatPrice(money.refundedCents)} ·
          credited {formatPrice(money.creditedCents)}
        </p>
      </div>
      {view.payment ? (
        <div className="mt-4">
          <PaymentRows
            lines={view.payment.lines}
            money={view.payment.money}
            distanceKm={view.payment.distanceKm}
          />
        </div>
      ) : (
        <p className="mt-3 text-body-4 text-neutral-1">
          {methodLine({
            method: money.method,
            cardLabel: money.cardLabel,
            paymentStatus: money.paymentStatus,
            totalCents: money.totalCents,
          })}
        </p>
      )}
      {money.disputeWords ? (
        <FormAlert variant="warning" className="mt-3">
          Dispute open: no refund or credit can be given on this order.
        </FormAlert>
      ) : null}
    </Section>
  );
}

// ------------------------------------------------------------------ times (3.11)

/** A72.1: the promised window, when it was delivered and how, and how late. */
export function TimesBlock({ view, timeZone }: { view: FullCaseView; timeZone: string }) {
  const rows = caseTimesRows(view.times, view.handedOverBy, (iso) => clockOf(iso, timeZone));
  if (rows.length === 0) return null;
  return (
    <Section id="case-times" title="Times">
      <dl className="space-y-1.5">
        {rows.map((row) => (
          <div
            key={row.label}
            className="flex items-baseline justify-between gap-4 text-body-4 text-neutral-2 tabular-nums"
          >
            <dt>{row.label}</dt>
            <dd className="text-right text-neutral-1">{row.value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

// ------------------------------------------------------------------ the customer (3.13)

export function CustomerPanel({
  view,
  timeZone,
  canRemoveCredit,
  onRemoveCredit,
  onBan = null,
}: {
  view: FullCaseView;
  timeZone: string;
  canRemoveCredit: boolean;
  onRemoveCredit: (couponId: string) => void;
  /** F11 A92.4: "Ban Hana" on a courier's report about her. */
  onBan?: ((opener: HTMLElement) => void) | null;
}) {
  const customer = view.customer;
  const facts: [string, string][] = [
    ['Orders, 90 days', `${customer.orders90d} · ${formatPrice(customer.paid90dCents)}`],
    ['Requests, 30 days', String(customer.requests30d)],
    ['Requests, 90 days', String(customer.requests90d)],
    ['Refunded, 90 days', formatPrice(customer.refunded90dCents)],
    ['Credited, 90 days', formatPrice(customer.credited90dCents)],
  ];
  return (
    <Section id="case-customer" title="Customer">
      <p className="flex flex-wrap items-center gap-x-3 text-body-3 font-semibold text-neutral-1">
        {customer.name ?? 'Deleted customer'}
        {customer.name && customer.userId ? (
          <Link
            href={route(`/admin/users/${customer.userId}`, '/admin/users')}
            className="inline-flex min-h-11 items-center gap-1 text-body-5 font-medium underline underline-offset-4"
          >
            Open account
            <ArrowUpRight className="size-4" aria-hidden />
          </Link>
        ) : null}
      </p>
      {customer.name ? (
        <p className="text-body-5 text-neutral-3 [overflow-wrap:anywhere]">
          {[
            customer.email,
            customer.phone ? displayPhone(customer.phone).display : null,
            customer.accountAge,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      ) : null}
      {onBan && view.actions.banCustomer && customer.name ? (
        <Button
          type="button"
          variant="outline"
          size="kitchen"
          className="mt-3 border-destructive bg-white text-destructive hover:bg-tag-4-bg hover:text-destructive"
          onClick={(event) => onBan(event.currentTarget)}
        >
          <ShieldBan className="size-5" aria-hidden />
          Ban {customer.name.split(/\s+/)[0]}
        </Button>
      ) : null}
      {customer.flags.length > 0 ? (
        <ul className="mt-4 space-y-2">
          {customer.flags.map((flag) => (
            <li
              key={flag.kind}
              className="flex gap-3 rounded-xl border-l-4 border-l-warning-strong bg-tag-6-bg p-3"
            >
              <span
                className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white"
                aria-hidden
              >
                <Flag className="size-4 text-warning-strong" />
              </span>
              <p className="text-body-4 text-neutral-1">
                {flag.words}
                {flag.cases.length > 0 ? ': ' : '.'}
                {flag.cases.map((item, index) => (
                  <Fragment key={item.caseId ?? 'this'}>
                    {index > 0 ? ', ' : ''}
                    {item.caseId ? (
                      <Link href={caseLink(item.caseId)} className="underline underline-offset-4">
                        {item.day}
                      </Link>
                    ) : (
                      item.day
                    )}{' '}
                    ({item.outcome}){index === flag.cases.length - 1 ? '.' : ''}
                  </Fragment>
                ))}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      <dl className="mt-4 grid grid-cols-2 gap-3">
        {facts.map(([label, value]) => (
          <div key={label} className="rounded-xl bg-neutral-8 p-3">
            <dt className="text-body-5 text-neutral-3">{label}</dt>
            <dd className="mt-0.5 text-body-4 font-semibold text-neutral-1 tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {customer.earlier.length > 0 ? (
        <>
          <h3 className="mt-4 text-body-5 font-medium text-neutral-3">Earlier requests</h3>
          <ul className="mt-1 space-y-1 text-body-5">
            {customer.earlier.map((row) => (
              <li key={row.caseId}>
                <Link
                  href={caseLink(row.caseId)}
                  className="inline-flex min-h-11 items-center underline underline-offset-4"
                >
                  {shortDay(row.at, timeZone)} · Case {row.number} · {kindChip(row.kind)}
                  {row.outcomeWords ? ` · ${row.outcomeWords}` : ''}
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {customer.credits.length > 0 ? (
        <>
          <h3 className="mt-4 text-body-5 font-medium text-neutral-3">Store credit</h3>
          <ul className="mt-1 divide-y divide-neutral-6">
            {customer.credits.map((credit) => (
              <li key={credit.couponId} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-body-4 font-medium text-neutral-1 tabular-nums">
                    {formatPrice(credit.cents)} · {credit.last4}
                  </p>
                  <p className="text-body-5 text-neutral-3">
                    {[
                      credit.sourceOrderNumber ? `From order ${credit.sourceOrderNumber}` : null,
                      credit.expiresOnWords ? `expires ${credit.expiresOnWords}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1 text-body-5 text-neutral-1">
                  {CREDIT_STATES[credit.state]}
                  {canRemoveCredit && credit.state === 'available' ? (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-touch"
                          aria-label={`More actions for credit ${credit.last4}`}
                        >
                          <Ellipsis className="size-4" aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel className="sr-only">
                          Credit {credit.last4}
                        </DropdownMenuLabel>
                        <DropdownMenuItem onSelect={() => onRemoveCredit(credit.couponId)}>
                          Remove credit
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Section>
  );
}

const CREDIT_STATES: Record<string, string> = {
  available: 'Available',
  held: 'On hold',
  used: 'Used',
  expired: 'Expired',
  removed: 'Removed',
};

// ------------------------------------------------------------------ the courier (3.19)

export function CourierPanel({ view, timeZone }: { view: FullCaseView; timeZone: string }) {
  const courier = view.courier;
  if (!courier) return null;
  const facts: [string, string][] = [
    ['Rating', courier.rating === null ? 'No ratings yet' : courier.rating.toFixed(1)],
    ['Deliveries, 30 days', String(courier.deliveries30d)],
    ['Upheld, 30 days', String(courier.upheld30d.length)],
    ['Open reports', String(courier.open)],
  ];
  return (
    <Section
      id="case-courier"
      title={courier.name}
      end={
        <Link
          href={route(`/admin/partners/${courier.partnerId}?view=reports`, '/admin/partners')}
          className="text-body-5 font-medium underline underline-offset-4"
        >
          Open partner page
        </Link>
      }
    >
      <p className="flex flex-wrap items-center gap-3">
        {courier.suspended ? (
          <span className="inline-flex h-7 items-center rounded-md bg-tag-4-bg px-2.5 text-body-5 font-medium text-neutral-1">
            Suspended
          </span>
        ) : null}
        {courier.banned ? (
          <span className="inline-flex h-7 items-center gap-1.5 rounded-md bg-tag-4-bg px-2.5 text-body-5 font-medium text-neutral-1">
            <ShieldBan className="size-3.5 text-destructive" aria-hidden />
            Account banned
          </span>
        ) : null}
        <Link
          href={route(`/admin/users/${courier.userId}`, '/admin/users')}
          className="inline-flex min-h-11 items-center gap-1 text-body-5 font-medium underline underline-offset-4"
        >
          Open account
          <ArrowUpRight className="size-4" aria-hidden />
        </Link>
      </p>
      {courier.flagged ? (
        <p className="mt-2 flex items-center gap-2 rounded-lg border-l-4 border-l-warning-strong bg-tag-6-bg px-3 py-2 text-body-5 text-neutral-1">
          <Flag className="size-3.5 text-warning-strong" aria-hidden />
          {courier.upheld30d.length} upheld reports in 30 days
        </p>
      ) : null}
      <dl className="mt-3 grid grid-cols-2 gap-3">
        {facts.map(([label, value]) => (
          <div key={label} className="rounded-xl bg-neutral-8 p-3">
            <dt className="text-body-5 text-neutral-3">{label}</dt>
            <dd className="mt-0.5 text-body-4 font-semibold text-neutral-1 tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {courier.upheld30d.length > 0 ? (
        <ul className="mt-3 space-y-1 text-body-5 text-neutral-1">
          {courier.upheld30d.map((row) => (
            <li key={row.at}>
              {shortDay(row.at, timeZone)} · {row.categoryWords} · {row.actionWords}
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

export function OtherCases({ view }: { view: FullCaseView }) {
  if (view.otherCases.length === 0) return null;
  return (
    <Section id="case-others" title="Other cases on this order">
      <ul className="space-y-1 text-body-4">
        {view.otherCases.map((other) => (
          <li key={other.caseId}>
            <Link
              href={route(`/admin/support/${other.caseId}`)}
              className="underline underline-offset-4"
            >
              Case {other.number} · {kindChip(other.kind)} · {other.statusWords}
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// ------------------------------------------------------------------ messages and notes (3.14)

export function MessagesBlock({
  view,
  timeZone,
  canReply,
  onChanged,
}: {
  view: FullCaseView;
  timeZone: string;
  canReply: boolean;
  onChanged: () => Promise<void>;
}) {
  const id = useId();
  const online = useOnline();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const first = firstName(view.customer.name);
  const short = shortPerson(view.customer.name);
  if (view.kind !== 'REFUND' && view.kind !== 'ORDER_HELP') return null;
  const send = async () => {
    if (sending) return;
    if (text.trim() === '') {
      setError('Write a reply.');
      return;
    }
    setError(null);
    setSending(true);
    const outcome = await callAction(() =>
      replyCaseAction({ caseId: view.caseId, caseVersion: view.version, takeOver: false, text }),
    );
    setSending(false);
    if (outcome.ok) {
      setText('');
      showBoardNotice(outcome.data.boardNotice ?? `Reply sent to ${short}.`);
      await onChanged();
      return;
    }
    setError(outcome.error.message);
  };
  return (
    <Section id="case-messages" title={`Messages with ${first}`}>
      {view.messages.length === 0 ? (
        <p className="text-body-5 text-neutral-3">No messages yet.</p>
      ) : (
        <ol className="space-y-3">
          {view.messages.map((message) => {
            const mine = message.from === 'customer';
            return (
              <li
                key={message.id}
                className={cn(
                  'rounded-xl p-3 text-body-4 text-neutral-1',
                  mine ? 'bg-neutral-7' : 'border border-neutral-6 bg-white',
                )}
              >
                <p className="flex flex-wrap items-center gap-2 text-body-5 font-medium text-neutral-2 tabular-nums">
                  {mine
                    ? `${short} · ${clockOf(message.at, timeZone)}`
                    : `${message.byName ?? 'Foodz support'} · to ${first} · ${clockOf(message.at, timeZone)}`}
                  {message.isQuestion ? (
                    <span className="inline-flex h-6 items-center gap-1 rounded-md bg-tag-6-bg px-2 text-caption font-medium text-neutral-1">
                      <MessageCircleQuestion className="size-3 text-warning-strong" aria-hidden />
                      Question
                    </span>
                  ) : null}
                </p>
                {message.text ? <p className={cn('mt-1', PLAIN)}>{message.text}</p> : null}
              </li>
            );
          })}
        </ol>
      )}
      {canReply ? (
        <form
          noValidate
          className="mt-4 space-y-2"
          inert={sending || undefined}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <label htmlFor={`${id}-reply`} className="block text-body-4 font-medium text-neutral-1">
            Reply to {first}
          </label>
          <textarea
            id={`${id}-reply`}
            value={text}
            maxLength={500}
            rows={3}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
            onChange={(event) => setText(event.target.value)}
            className="block field-sizing-content max-h-40 min-h-20 w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4"
          />
          <p id={`${id}-hint`} className="text-body-5 text-neutral-3">
            {first} sees this signed Foodz support. It doesn&apos;t change the case.
          </p>
          {counterWords(text.length, 500) ? (
            <p className="text-right text-caption text-neutral-3 tabular-nums">
              {counterWords(text.length, 500)}
            </p>
          ) : null}
          {error ? (
            <p id={`${id}-error`} className="text-body-5 font-medium text-destructive">
              {error}
            </p>
          ) : null}
          <SubmitButton
            variant="outline"
            className="bg-white"
            pending={sending}
            pendingLabel="Sending…"
            blocked={!online}
          >
            <Send className="size-4" aria-hidden />
            Send reply
          </SubmitButton>
        </form>
      ) : null}
    </Section>
  );
}

export function NotesBlock({
  view,
  timeZone,
  canNote,
  onChanged,
}: {
  view: FullCaseView;
  timeZone: string;
  canNote: boolean;
  onChanged: () => Promise<void>;
}) {
  const id = useId();
  const online = useOnline();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const add = async () => {
    if (sending) return;
    if (text.trim() === '') {
      setError('Write a note.');
      return;
    }
    setError(null);
    setSending(true);
    const outcome = await callAction(() => addCaseNoteAction({ caseId: view.caseId, text }));
    setSending(false);
    if (outcome.ok) {
      setText('');
      await onChanged();
      return;
    }
    setError(outcome.error.message);
  };
  return (
    <Section
      id="case-notes"
      title={
        <span className="flex flex-wrap items-center gap-2">
          Staff notes
          <span className="inline-flex h-6 items-center gap-1 rounded-md bg-neutral-7 px-2 text-caption font-medium text-neutral-1">
            <EyeOff className="size-3" aria-hidden />
            Only staff see this
          </span>
        </span>
      }
    >
      {canNote ? (
        <form
          noValidate
          className="space-y-2"
          inert={sending || undefined}
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <label htmlFor={`${id}-note`} className="block text-body-4 font-medium text-neutral-1">
            Add a note
          </label>
          <textarea
            id={`${id}-note`}
            value={text}
            maxLength={500}
            rows={2}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(event) => setText(event.target.value)}
            className="block field-sizing-content max-h-36 min-h-16 w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4"
          />
          {error ? (
            <p id={`${id}-error`} className="text-body-5 font-medium text-destructive">
              {error}
            </p>
          ) : null}
          <SubmitButton
            variant="outline"
            className="bg-white"
            pending={sending}
            pendingLabel="Adding…"
            blocked={!online}
          >
            Add note
          </SubmitButton>
        </form>
      ) : null}
      {view.notes.length > 0 ? (
        <ul className="mt-4 space-y-3">
          {view.notes.map((note) => (
            <li key={note.id} className="border-l-2 border-neutral-6 pl-3">
              <p className="text-body-5 font-medium text-neutral-2">
                {note.byName} ({note.byRole === 'admin' ? 'Admin' : 'Support'}) ·{' '}
                {clockOf(note.at, timeZone)}
              </p>
              <p className={cn('mt-0.5 text-body-4 text-neutral-1', PLAIN)}>{note.text}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}
