'use client';

import { ChevronRight, CircleCheck, Clock, Flag, Landmark, WifiOff } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { orderHelpAction } from '@/server/modules/support/actions';
import type { OrderView } from '@/server/modules/orders/schema';
import type { OrderHelpView } from '@/server/modules/support/schema';
import { BackLink } from '@/components/account/back-link';
import { FormAlert } from '@/components/forms/form-alert';
import { callAction } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { formatPrice } from '@/lib/format';
import {
  clockOf,
  dishPrice,
  helpRows,
  type HelpView,
  isHelpView,
  SEND_WORDS,
  TAMPERED_NOTE,
  orderPath,
} from '@/lib/help-text';
import { createMotion } from '@/lib/motion';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import {
  FoodForm,
  type FormContext,
  LateOrNeverForm,
  OrderHelpForm,
  CourierForm,
  type SentKind,
} from './help-forms';
import { ROW_ICONS } from './help-parts';
import {
  type CardContext,
  CourierReportCardView,
  OrderHelpCardView,
  RequestCard,
} from './request-card';

/*
 * The help page (design 1.3 to 1.18): one route, its view in the address (`?kind=`), two columns
 * from lg with the order (and, on a form, what she could get back) in a sticky aside. Rendered on
 * the server with the rows and dishes; live on `help.changed` and when the tab comes back.
 */

const DECIDED = new Set([
  'approvedCard',
  'refunded',
  'approvedCredit',
  'creditInstead',
  'partlyApproved',
  'notApproved',
  'lookedInto',
]);

export function HelpPage({ view, userId }: { view: OrderView; userId: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const online = useOnline();
  const [help, setHelp] = useState<OrderHelpView | null>(view.progress.help ?? null);
  const [alert, setAlert] = useState<string | null>(null);
  const [cardNotice, setCardNotice] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const cardRef = useRef<HTMLHeadingElement>(null);
  const reportRef = useRef<HTMLHeadingElement>(null);
  const orderHelpRef = useRef<HTMLHeadingElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef<'h1' | 'card' | 'report' | 'order-help' | 'alert' | null>('h1');
  const kind = params.get('kind');
  const requested: HelpView | null = isHelpView(kind) ? kind : null;
  const offered = (target: HelpView) =>
    help !== null &&
    (target === 'courier'
      ? help.offers.includes('courier') && !help.courierReport
      : target === 'food' || target === 'late' || target === 'never-arrived'
        ? help.offers.includes(target) && !help.request
        : help.offers.includes(target) &&
          help.orderHelp.every(
            (card) =>
              card.kind !== (target === 'cancel' ? 'cancel' : 'late') || card.state !== 'sent',
          ));
  const current: HelpView | null = requested && offered(requested) ? requested : null;
  const lastView = useRef(current);
  const timeZone = view.store.timeZone;

  const refetch = async () => {
    const outcome = await callAction(() => orderHelpAction({ orderId: view.id }));
    if (outcome.ok && outcome.data) setHelp(outcome.data);
  };
  const refetchRef = useRef(refetch);
  useEffect(() => {
    refetchRef.current = refetch;
  });
  useChannelEvent(channels.order(view.id), 'help.changed', () => void refetchRef.current());
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refetchRef.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // A status change is read once; only a decision moves focus, and never out of a field she types in (S9.3).
  const lastState = useRef(help?.request?.state ?? null);
  useEffect(() => {
    const card = help?.request;
    const before = lastState.current;
    lastState.current = card?.state ?? null;
    if (!card || before === null || before === card.state) return;
    announce(`${card.headingWords}. ${card.lineWords}`);
    const typing =
      document.activeElement instanceof HTMLTextAreaElement ||
      document.activeElement instanceof HTMLInputElement;
    if (DECIDED.has(card.state) && !typing) requestAnimationFrame(() => cardRef.current?.focus());
  }, [help?.request]);

  // The view changed (or the page opened): its h1, the card or an alert takes focus (design Focus).
  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = 'h1';
    requestAnimationFrame(() => {
      const element =
        target === 'card'
          ? cardRef.current
          : target === 'report'
            ? reportRef.current
            : target === 'order-help'
              ? orderHelpRef.current
              : target === 'alert'
                ? alertRef.current
                : headingRef.current;
      (element ?? headingRef.current)?.focus();
    });
    // Help page views crossfade (150 ms; a swap under reduced motion). Never on the first paint.
    if (lastView.current === current) return undefined;
    lastView.current = current;
    const media = createMotion((motion) => {
      if (!motion.reduced) motion.from(bodyRef.current, { opacity: 0, duration: 0.15 });
    });
    return () => media.revert();
  }, [current]);

  if (!help) {
    return (
      <div className="mx-auto max-w-[600px]">
        <div className="mb-6">
          <BackLink href={orderPath(view.id)}>{`Order ${view.number}`}</BackLink>
        </div>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="font-heading text-h3 text-neutral-1 focus:outline-none md:text-h2"
        >
          Get help
        </h1>
        <CallRow phone={view.store.phone} line={view.store.phone} />
      </div>
    );
  }

  const context: FormContext = {
    help,
    orderId: view.id,
    userId,
    onSent: (sent: SentKind, already = false) => {
      // Set before the refetch: the new card ends the form view, and that change moves focus.
      focusNext.current =
        sent === 'report' ? 'report' : sent === 'order-help' ? 'order-help' : 'card';
      void refetch().then(() => {
        if (already) setCardNotice(SEND_WORDS.already);
        else announce(sent === 'report' ? SEND_WORDS.reportSent : SEND_WORDS.sent);
        // Back from here goes to the order, not to the form (design 1.10); no server round trip.
        window.history.replaceState(null, '', pathname);
        return undefined;
      });
    },
    onClosed: (words) => {
      focusNext.current = 'alert';
      setAlert(words);
      void refetch().then(() => {
        announce(words, { assertive: true });
        window.history.replaceState(null, '', pathname);
        return undefined;
      });
    },
  };
  const cardContext: CardContext = {
    timeZone,
    phone: help.store.phoneDisplay,
    demo: help.demo,
    refetch,
    freshLink: async (uploadId) => {
      const outcome = await callAction(() => orderHelpAction({ orderId: view.id }));
      if (!outcome.ok || !outcome.data) return null;
      setHelp(outcome.data);
      const all = [
        ...(outcome.data.request?.photos ?? []),
        ...(outcome.data.request?.messages.flatMap((message) => message.photos) ?? []),
        ...(outcome.data.courierReport?.photos ?? []),
      ];
      const photo = all.find((candidate) => candidate.uploadId === uploadId);
      return photo?.url ? { url: photo.url, expiresAt: photo.expiresAt } : null;
    },
  };

  const back = current ? (
    <BackLink href={orderPath(view.id, '/help')}>Get help</BackLink>
  ) : (
    <BackLink href={orderPath(view.id)}>{`Order ${view.number}`}</BackLink>
  );
  const promisedWords = view.progress.arrival ? clockOf(view.progress.arrival.to, timeZone) : null;
  const orderCard = <OrderAside view={view} help={help} />;
  // On a form the summary and its send button live here: after the form in reading order,
  // under it below lg and in the sticky aside from lg (design 1.3, 1.5).
  const aside = (content: ReactNode) =>
    content ? (
      <aside aria-label="Your order" className="mt-8 space-y-6 lg:sticky lg:top-6 lg:mt-0">
        {content}
        <div className="hidden lg:block">{orderCard}</div>
      </aside>
    ) : (
      <aside aria-label="Your order" className="hidden space-y-6 lg:sticky lg:top-6 lg:block">
        {orderCard}
      </aside>
    );

  let body: ReactNode;
  if (current === 'food') {
    body = (
      <FoodForm
        context={context}
        headingRef={headingRef}
        aside={aside}
        prefill={params.get('from') === 'report' ? { note: TAMPERED_NOTE } : null}
      />
    );
  } else if (current === 'late' || current === 'never-arrived') {
    body = (
      <LateOrNeverForm context={context} kind={current} headingRef={headingRef} aside={aside} />
    );
  } else {
    body = (
      <>
        <div className="min-w-0">
          {current === 'courier' ? (
            <CourierForm context={context} headingRef={headingRef} />
          ) : current === 'cancel' || current === 'late-now' ? (
            <OrderHelpForm
              context={context}
              kind={current}
              headingRef={headingRef}
              promisedWords={promisedWords}
            />
          ) : (
            <Choices
              view={view}
              help={help}
              alert={alert}
              alertRef={alertRef}
              headingRef={headingRef}
              cardRef={cardRef}
              reportRef={reportRef}
              orderHelpRef={orderHelpRef}
              cardContext={cardContext}
              cardNotice={cardNotice}
              promisedWords={promisedWords}
            />
          )}
        </div>
        {aside(null)}
      </>
    );
  }

  return (
    <div className="mx-auto max-w-[600px] lg:max-w-[1040px]">
      <div className="mb-6">{back}</div>
      {online ? null : (
        <FormAlert variant="info" icon={WifiOff} className="mb-6">
          You&apos;re offline. This page will update when you&apos;re back online.
        </FormAlert>
      )}
      <div
        ref={bodyRef}
        className="lg:grid lg:grid-cols-[minmax(0,1fr)_400px] lg:items-start lg:gap-8"
      >
        {body}
      </div>
    </div>
  );
}

function Choices({
  view,
  help,
  alert,
  alertRef,
  headingRef,
  cardRef,
  reportRef,
  orderHelpRef,
  cardContext,
  cardNotice,
  promisedWords,
}: {
  view: OrderView;
  help: OrderHelpView;
  alert: string | null;
  alertRef: React.RefObject<HTMLDivElement | null>;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  cardRef: React.RefObject<HTMLHeadingElement | null>;
  reportRef: React.RefObject<HTMLHeadingElement | null>;
  orderHelpRef: React.RefObject<HTMLHeadingElement | null>;
  cardContext: CardContext;
  cardNotice: string | null;
  promisedWords: string | null;
}) {
  const courier = help.courierFirstName;
  const rows = helpRows({
    offers: help.offers.filter(
      (offer) =>
        !(help.request && (offer === 'food' || offer === 'late' || offer === 'never-arrived')) &&
        !(help.courierReport && offer === 'courier'),
    ),
    lateWords: help.lateWords,
    courierFirstName: courier,
    promisedWords,
    phoneDisplay: help.store.phoneDisplay,
    kitchenOpen: help.kitchenClosed === null,
    closesWords: null,
    opensWords: help.kitchenClosed?.opensWords ?? null,
  });
  const report = help.courierReport;
  const delivered = view.progress.deliveredAt
    ? clockOf(view.progress.deliveredAt, view.store.timeZone)
    : null;
  const paid = help.paidWith === 'cash' ? 'Cash' : (help.cardWords ?? 'Card');
  const windowClosed = help.window?.closed ? help.window.closedWords : null;
  const askRefundHref =
    report?.canAskRefund &&
    report.category === 'FOOD_TAMPERED' &&
    help.offers.includes('food') &&
    !help.request
      ? orderPath(view.id, '/help?kind=food&from=report')
      : null;

  return (
    <>
      <h1
        id="help-title"
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-h3 text-neutral-1 focus:outline-none md:text-h2"
      >
        Get help
      </h1>
      <p className="mt-2 text-body-4 text-neutral-2 tabular-nums lg:hidden">
        {[
          `Order ${view.number}`,
          delivered ? `Delivered at ${delivered}` : null,
          `${paid} ${formatPrice(view.breakdown.totalCents)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <div className="mt-6 space-y-6">
        <div ref={alertRef} tabIndex={-1} className="space-y-4 focus:outline-none empty:hidden">
          {alert && alert !== windowClosed && alert !== help.disputeWords ? (
            <FormAlert variant="info">{alert}</FormAlert>
          ) : null}
          {help.disputed && help.disputeWords ? (
            <FormAlert variant="info" icon={Landmark}>
              {help.disputeWords}
            </FormAlert>
          ) : null}
          {windowClosed && !help.request ? (
            <FormAlert variant="info">{windowClosed}</FormAlert>
          ) : null}
          {help.kitchenClosed ? (
            <FormAlert variant="info" icon={Clock}>
              {help.kitchenClosed.words}
            </FormAlert>
          ) : null}
        </div>
        {view.creditReleased ? (
          <p className="text-body-4 text-neutral-1">
            Your {formatPrice(view.creditReleased.cents)} store credit is back in your account.
          </p>
        ) : null}
        {help.request ? (
          <RequestCard
            card={help.request}
            context={cardContext}
            headingRef={cardRef}
            notice={cardNotice}
          />
        ) : null}
        {help.orderHelp.map((card, index) => (
          <OrderHelpCardView
            key={card.caseId}
            card={card}
            timeZone={view.store.timeZone}
            headingId={`order-help-${card.caseId}`}
            headingRef={index === help.orderHelp.length - 1 ? orderHelpRef : undefined}
          />
        ))}
        {report ? (
          <CourierReportCardView
            report={report}
            context={cardContext}
            headingRef={reportRef}
            askRefundHref={askRefundHref}
          />
        ) : null}
        <nav aria-label="Ways to get help">
          <ul className="divide-y divide-neutral-6 overflow-hidden rounded-2xl border border-neutral-6 bg-white">
            {report ? (
              <HelpRowLink
                href="#report"
                title={`Your report about ${courier ?? 'the courier'}`}
                line={report.state === 'reviewed' ? 'Reviewed' : 'Sent'}
                icon={<Flag className="size-5 text-neutral-2" aria-hidden />}
              />
            ) : null}
            {rows.map((row) => {
              const Icon = ROW_ICONS[row.icon];
              const icon = <Icon className="size-5 text-neutral-2" aria-hidden />;
              if (row.to.kind === 'call') {
                return <CallRow key={row.offer} phone={help.store.phone} line={row.line} />;
              }
              const href =
                row.to.kind === 'cancel-self'
                  ? orderPath(view.id, '#cancel')
                  : orderPath(view.id, `/help?kind=${row.to.view}`);
              return (
                <HelpRowLink
                  key={row.offer}
                  href={href}
                  title={row.title}
                  line={row.line}
                  icon={icon}
                />
              );
            })}
          </ul>
        </nav>
        {!help.request && !windowClosed && help.offers.includes('food') ? (
          <div className="space-y-2">
            {help.onTimeWords ? (
              <p className="flex gap-2 text-body-5 text-neutral-3">
                <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
                {help.onTimeWords}
              </p>
            ) : null}
            {help.window ? (
              <p className="flex flex-wrap items-center gap-x-2 text-body-5 text-neutral-3">
                <Clock className="size-4 shrink-0" aria-hidden />
                <span>{help.window.endsWords}</span>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}

function HelpRowLink({
  href,
  title,
  line,
  icon,
}: {
  href: Route | `#${string}`;
  title: string;
  line: string;
  icon: ReactNode;
}) {
  const id = `row-${title.replace(/\W+/g, '-').toLowerCase()}`;
  const className =
    'flex min-h-18 items-center gap-4 px-5 py-4 text-left hover:bg-neutral-8 focus-visible:-outline-offset-2';
  const content = (
    <>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-neutral-7">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-body-3 font-semibold text-neutral-1">{title}</span>
        <span id={id} className="mt-0.5 block text-body-5 text-neutral-3 [overflow-wrap:anywhere]">
          {line}
        </span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-neutral-3" aria-hidden />
    </>
  );
  return (
    <li>
      {href.startsWith('#') ? (
        <a href={href} aria-describedby={id} className={className}>
          {content}
        </a>
      ) : (
        <Link href={href} aria-describedby={id} className={className}>
          {content}
        </Link>
      )}
    </li>
  );
}

function CallRow({ phone, line }: { phone: string; line: string }) {
  const Icon = ROW_ICONS.phone;
  return (
    <li className="list-none">
      <a
        href={`tel:${phone.replace(/[^\d+]/g, '')}`}
        aria-label={`Call Foodz Kitchen, ${line}`}
        className="flex min-h-18 items-center gap-4 px-5 py-4 text-left hover:bg-neutral-8 focus-visible:-outline-offset-2"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-neutral-7">
          <Icon className="size-5 text-neutral-2" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-body-3 font-semibold text-neutral-1">Call Foodz Kitchen</span>
          <span className="mt-0.5 block text-body-5 text-neutral-3">{line}</span>
        </span>
      </a>
    </li>
  );
}

function OrderAside({ view, help }: { view: OrderView; help: OrderHelpView }) {
  const delivered = view.progress.deliveredAt
    ? clockOf(view.progress.deliveredAt, view.store.timeZone)
    : null;
  const b = view.breakdown;
  const rows: [string, number][] = [
    ['Delivery', b.deliveryFeeCents - b.deliveryDiscountCents],
    ['Tax', b.tax.cents],
    ['Tip', b.tipCents],
  ];
  return (
    <section
      aria-labelledby="aside-order"
      className="rounded-2xl border border-neutral-6 bg-white p-5"
    >
      <h2 id="aside-order" className="text-body-3 font-semibold text-neutral-1">
        Order {view.number}
      </h2>
      <p className="mt-1 text-body-5 text-neutral-3">
        {delivered
          ? `Delivered at ${delivered}${help.courierFirstName ? ` by ${help.courierFirstName}` : ''}`
          : 'In progress'}
      </p>
      <ul className="mt-4 space-y-3">
        {help.dishes.map((dish) => (
          <li key={dish.orderItemId} className="flex items-center gap-3">
            {dish.imageUrl ? (
              // oxlint-disable-next-line nextjs/no-img-element -- a 40 px public menu photo
              <img
                src={dish.imageUrl}
                alt=""
                className="size-10 shrink-0 rounded-lg bg-neutral-7 object-cover"
              />
            ) : (
              <span className="size-10 shrink-0 rounded-lg bg-neutral-7" aria-hidden />
            )}
            <span className="min-w-0 flex-1 text-body-4 text-neutral-1 [overflow-wrap:anywhere]">
              {dish.title} × {dish.quantity}
            </span>
            <span className="text-body-4 text-neutral-1 tabular-nums">
              {dishPrice(dish.priceWords)}
            </span>
          </li>
        ))}
      </ul>
      <dl className="mt-4 space-y-1.5 border-t border-neutral-6 pt-4 text-body-5">
        {rows.map(([label, cents]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="text-neutral-2">{label}</dt>
            <dd className="text-neutral-1 tabular-nums">{formatPrice(cents)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 font-semibold">
          <dt className="text-neutral-1">Total</dt>
          <dd className="text-neutral-1 tabular-nums">{formatPrice(b.totalCents)}</dd>
        </div>
      </dl>
      <p className={cn('mt-3 text-body-5 text-neutral-2')}>
        {help.paidWith === 'cash' ? 'Paid in cash' : `Paid with ${help.cardWords ?? 'card'}`}
      </p>
    </section>
  );
}
