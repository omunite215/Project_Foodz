'use client';

import { WifiOff } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { orderPath } from '@/lib/help-text';
import { useEffect, useRef, useState } from 'react';
import {
  cancelOrderAction,
  orderStatusAction,
  orderViewAction,
} from '@/server/modules/orders/actions';
import type { OrderView } from '@/server/modules/orders/schema';
import { kitchenStartedMessage, paymentInProgressMessage } from '@/server/modules/orders/text';
import type { SavedCardDto } from '@/server/modules/payments/schema';
import { BackLink } from '@/components/account/back-link';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton } from '@/components/forms/submit-button';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import {
  forgetConfirming,
  isConfirming,
  markConfirming,
  takeArrival,
  takeClearCart,
} from '@/lib/checkout-storage';
import { useCartActions } from '@/lib/data/cart';
import {
  acceptedCancelHelpSentence,
  acceptedCancelSentence,
  courierHidden,
  courierShown,
  currentStep,
  isCollected,
  orderTabTitle,
  stepLine,
} from '@/lib/order-progress';
import { oneAtATime } from '@/lib/one-at-a-time';
import { tracksLive } from '@/lib/order-tracking';
import { channels } from '@/lib/realtime/channels';
import { useChannelEvent } from '@/lib/realtime/client';
import { useMediaQuery } from '@/lib/use-media-query';
import { cancelDescription, moneyNotices, orderStateOf, telOf } from '@/lib/order-text';
import { useMinuteClock } from '@/lib/use-minute-clock';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import {
  DeliveryCard,
  MoneyNotices,
  OrderHero,
  OrderNumber,
  OrderStatusCard,
  Receipt,
} from './order-parts';
import {
  CancellationCard,
  PHONE_LINK_TARGET,
  ProgressCard,
  TimelineCard,
  WithPhone,
} from './order-progress';
import { GetHelpButton, RatingHelpLine } from '@/components/help/get-help';
import { OrderHelpCardView, RequestSummaryCard } from '@/components/help/request-card';
import { PaymentStep } from './payment-step';
import { RatingCard } from './rating-card';
import { AtDoorBanner, TrackingMapCard } from './tracking';
import { useLiveOrder } from './use-live-order';
import { OrderAgainButton } from './use-reorder';

/*
 * The order page (F4 design 3): the confirmation now and the place every state is explained.
 * Server-rendered with the receipt in the first HTML. Only a card payment the browser saw go
 * through polls the server (every 2 s for a minute, B7); the page also asks again when the tab is
 * shown and when the browser comes back online.
 */

const POLL_MS = 2000;
const POLL_FOR_MS = 60_000;
const SLOW_AFTER_MS = 30_000;

export interface OrderPageProps {
  view: OrderView;
  /** For "Finish paying"; null when the order isn't waiting or cards aren't set up. */
  payment: {
    publishableKey: string;
    testMode: boolean;
    savedCards: SavedCardDto[];
    savedCardLimit: number;
  } | null;
}

/** Focus without scrolling when the element is already in view, so a live change keeps her place. */
function focusInPlace(element: HTMLElement | null) {
  if (!element) return;
  const box = element.getBoundingClientRect();
  const inView = box.top >= 0 && box.bottom <= window.innerHeight;
  element.focus({ preventScroll: inView });
}
export function OrderPage({ view: initial, payment }: OrderPageProps) {
  const online = useOnline();
  const minute = useMinuteClock();
  const cart = useCartActions();
  const [shown, setShown] = useState({ from: initial, view: initial });
  if (shown.from !== initial) setShown({ from: initial, view: initial });
  // F11 S6.2: a courier signed out mid-delivery is named nowhere on this page.
  const view = courierHidden(shown.view);
  const setView = (next: OrderView) => setShown((current) => ({ ...current, view: next }));
  // F9 (design 2.3): the rating card's answer replaces the order's card in place.
  const setRating = (rating: NonNullable<OrderView['progress']['rating']>) =>
    setShown((current) => ({
      ...current,
      view: { ...current.view, progress: { ...current.view.progress, rating } },
    }));

  const [confirming, setConfirming] = useState(false);
  const [confirmingSince, setConfirmingSince] = useState<number | null>(null);
  const [fresh, setFresh] = useState(false);
  /** The arrival check has run: "Finish paying" may show (not for a payment just confirmed). */
  const [arrivalChecked, setArrivalChecked] = useState(false);
  const [slow, setSlow] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelRefusal, setCancelRefusal] = useState<{ text: string; kitchen: boolean } | null>(
    null,
  );
  const [refunding, setRefunding] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const refusalRef = useRef<HTMLDivElement>(null);
  const tooLateRef = useRef<HTMLParagraphElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const state = orderStateOf(view, confirming);

  const arrived = (next: OrderView) => {
    requestAnimationFrame(() => {
      headingRef.current?.focus();
      if (
        next.status !== 'PENDING_PAYMENT' &&
        next.status !== 'FAILED' &&
        next.status !== 'CANCELLED'
      ) {
        announce(`Order placed, order ${next.number}`);
      }
    });
  };

  // On arrival: play the check once for a fresh order from checkout (D35), and pick up a card
  // payment this tab saw go through (B7).
  useEffect(() => {
    const isFresh = takeArrival(initial.id);
    const waiting = initial.status === 'PENDING_PAYMENT' && isConfirming(initial.id);
    // What this tab saw lives in session storage, which exists only once the page has hydrated.
    // oxlint-disable-next-line react/set-state-in-effect
    setFresh(isFresh);
    if (waiting) {
      setConfirming(true);
      setConfirmingSince(Date.now());
    } else {
      forgetConfirming(initial.id);
      if (initial.status !== 'PENDING_PAYMENT' && takeClearCart(initial.id)) {
        cart.clear();
        cart.setPlaced({ orderId: initial.id, number: initial.number });
      }
    }
    if (isFresh) arrived(initial);
    setArrivalChecked(true);
    // Once, on arrival.
    // oxlint-disable-next-line react/exhaustive-deps, react/exhaustive-effect-dependencies
  }, []);

  /** The order as the server sees it now. */
  const latest = useRef({ view, confirming });
  useEffect(() => {
    latest.current = { view, confirming };
  });
  const settle = (next: OrderView) => {
    const before = latest.current;
    setView(next);
    if (before.confirming && next.status !== 'PENDING_PAYMENT') {
      setConfirming(false);
      setConfirmingSince(null);
      forgetConfirming(next.id);
      if (takeClearCart(next.id)) {
        cart.clear();
        cart.setPlaced({ orderId: next.id, number: next.number });
      }
      arrived(next);
    }
  };

  // Confirming: ask every 2 s for a minute; say so after 30 s; offer "Check again" after 60 s.
  useEffect(() => {
    if (!confirming || confirmingSince === null) return undefined;
    let stopped = false;
    // One check out at a time: queued behind a slow one, each would time out and be dropped.
    const tick = oneAtATime(async () => {
      const outcome = await callAction(() =>
        orderStatusAction({ orderId: latest.current.view.id, confirmed: true }),
      );
      if (!stopped && outcome.ok) settle(outcome.data);
    });
    const poll = setInterval(() => {
      if (Date.now() - confirmingSince > POLL_FOR_MS) {
        clearInterval(poll);
        setStalled(true);
        return;
      }
      void tick();
    }, POLL_MS);
    const slowTimer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    void tick();
    return () => {
      stopped = true;
      clearInterval(poll);
      clearTimeout(slowTimer);
    };
    // `settle` reads the newest state through refs.
    // oxlint-disable-next-line react/exhaustive-deps, react/exhaustive-effect-dependencies
  }, [confirming, confirmingSince]);

  const [signedOut, setSignedOut] = useState(false);
  const refetch = async (): Promise<OrderView | null> => {
    const outcome = await callAction(() => orderViewAction({ orderId: latest.current.view.id }));
    if (outcome.ok) {
      settle(outcome.data);
      return outcome.data;
    }
    if (outcome.error.code === 'UNAUTHENTICATED') setSignedOut(true);
    return null;
  };
  const refetchRef = useRef(refetch);
  useEffect(() => {
    refetchRef.current = refetch;
  });

  // Back to the tab, or back online: ask again (S11.2, S13.13).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refetchRef.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current) void refetchRef.current();
    wasOnline.current = online;
  }, [online]);

  // The unpaid countdown reaches zero: the page asks again and shows Expired (S9.3).
  const expired =
    state === 'waiting' && view.expiresAt !== null && Date.parse(view.expiresAt) <= minute;
  useEffect(() => {
    if (expired) void refetchRef.current();
  }, [expired]);

  // A paid card order she cancelled is refunded in a job: "We're refunding…" until it lands.
  useEffect(() => {
    if (!refunding) return undefined;
    const started = Date.now();
    const ask = oneAtATime(() => refetchRef.current());
    const timer = setInterval(() => {
      if (latest.current.view.payment.status === 'REFUNDED' || Date.now() - started > POLL_FOR_MS) {
        setRefunding(false);
        return;
      }
      void ask();
    }, 3000);
    return () => clearInterval(timer);
  }, [refunding, latest]);

  async function cancel() {
    if (cancelling) return;
    setCancelling(true);
    const outcome = await callAction(() => cancelOrderAction({ orderId: view.id }));
    setCancelling(false);
    setCancelOpen(false);
    if (outcome.ok) {
      const refreshed = await callAction(() => orderViewAction({ orderId: view.id }));
      if (refreshed.ok) setView(refreshed.data);
      if (outcome.data.refund) setRefunding(true);
      requestAnimationFrame(() => headingRef.current?.focus());
      announce(`Order ${view.number} cancelled`);
      return;
    }
    const error = outcome.error;
    const text =
      error.code === 'KITCHEN_STARTED'
        ? kitchenStartedMessage(view.number, view.store.phone)
        : error.code === 'PAYMENT_IN_PROGRESS'
          ? paymentInProgressMessage(view.number)
          : error.message;
    setCancelRefusal({ text, kitchen: error.code === 'KITCHEN_STARTED' });
    announce(text);
    requestAnimationFrame(() => refusalRef.current?.focus());
  }

  // F10 (design 1.15): her request's card follows `help.changed`; a change is read once and
  // focus never moves on this page.
  useChannelEvent(channels.order(view.id), 'help.changed', () => void refetchRef.current());
  const requestState = view.progress.help?.request?.state ?? null;
  const shownRequest = useRef(requestState);
  useEffect(() => {
    const before = shownRequest.current;
    shownRequest.current = requestState;
    const card = view.progress.help?.request;
    if (card && before !== null && before !== requestState) {
      announce(`${card.headingWords}. ${card.lineWords}`);
    }
  }, [requestState, view.progress.help?.request]);

  // F5: live updates, the stepper's connection line and the tab title (design 6.6, 6.12).
  const liveLine = useLiveOrder({ view, refetch: () => refetchRef.current(), signedOut });
  useEffect(() => {
    document.title = `${orderTabTitle(view)} | Foodz`;
  }, [view]);

  const step = currentStep(view);
  // F7 (design 3.1): a new courier line is read once while the page is open, never on load; a
  // change of status is read by the live hook with its line.
  const heroLine =
    view.progress.delivery?.problem === 'courier-signed-out' && state === 'placed'
      ? 'Your order is on its way.'
      : step && (state === 'placed' || state === 'delivered')
        ? stepLine(view, step, isCollected(view))
        : null;
  const shownLine = useRef({ line: heroLine, status: view.status });
  useEffect(() => {
    const before = shownLine.current;
    shownLine.current = { line: heroLine, status: view.status };
    if (heroLine && heroLine !== before.line && view.status === before.status) announce(heroLine);
  }, [heroLine, view.status]);
  const storeCancelled = view.progress.cancellation?.by === 'store' && view.status === 'CANCELLED';
  // In the server's HTML it shows at once; only a cancellation that arrives live fades in.
  const [cancelledAtLoad] = useState(storeCancelled);
  const cancelHeadingRef = useRef<HTMLHeadingElement>(null);
  const sentenceRef = useRef<HTMLParagraphElement>(null);
  const kitchenHas =
    step === 'accepted' || step === 'preparing' || step === 'ready' || step === 'pickedUp';

  // F8 (design 1.2 to 1.8): the live map, code and banner from pickup to the end. Two columns
  // from 1024 px for every order in progress; a delivery that ends while the page is open
  // keeps them until the next visit, and only the map leaves.
  const tracking = view.progress.tracking ?? null;
  const inProgress = state === 'placed' && !storeCancelled;
  const liveTracking = inProgress && tracksLive(tracking) ? tracking : null;
  const courierFirst = courierShown(view)?.firstName ?? 'Your courier';
  const vehicleWords = courierShown(view)?.vehicleWords ?? null;
  const [twoColumns, setTwoColumns] = useState(inProgress);
  if (inProgress && !twoColumns) setTwoColumns(true);
  const wide = useMediaQuery('(min-width: 64rem)');
  const [codeAtLoad] = useState(Boolean(liveTracking?.code));
  const [atDoorAtLoad] = useState(Boolean(liveTracking?.atDoor));
  const atDoor = Boolean(liveTracking?.atDoor);
  const nowLineRef = useRef<HTMLParagraphElement>(null);
  const statusRef = useRef<HTMLElement>(null);
  const mapHadFocus = useRef(false);
  const mapFocus = {
    onFocus: () => {
      mapHadFocus.current = true;
    },
    onBlur: () => {
      mapHadFocus.current = false;
    },
  };
  const tracked = liveTracking !== null;
  useEffect(() => {
    if (tracked || !mapHadFocus.current) return;
    mapHadFocus.current = false;
    requestAnimationFrame(() => (nowLineRef.current ?? statusRef.current)?.focus());
  }, [tracked]);
  // F11 6.5: a courier signed out mid-delivery takes the map away; the code card stays.
  const courierSignedOut = view.progress.delivery?.problem === 'courier-signed-out';
  const mapCard = (slot: 'card' | 'side') =>
    liveTracking && !courierSignedOut ? (
      <div {...mapFocus}>
        <TrackingMapCard
          key={slot}
          orderId={view.id}
          tracking={liveTracking}
          courierFirst={courierFirst}
          vehicleWords={vehicleWords}
          asOf={view.progress.asOf}
          timeZone={view.store.timeZone}
          headingId={`track-title-${slot}`}
          active={slot === 'side' ? wide : !wide}
          nowLineRef={nowLineRef}
          className={slot === 'side' ? 'lg:rounded-2xl' : undefined}
          boxClassName={slot === 'side' ? 'lg:h-[360px] xl:h-[420px]' : 'h-60 md:h-72'}
        />
      </div>
    ) : null;

  // A live change removed the focused control: focus lands on what replaced it (D25).
  // Either slot counts: the Cancel button, or the sentence and its phone link that replace it.
  const cancelHadFocus = useRef(false);
  const slotFocus = () => {
    cancelHadFocus.current = true;
  };
  const slotBlur = () => {
    cancelHadFocus.current = false;
  };
  useEffect(() => {
    if (!cancelHadFocus.current) return;
    cancelHadFocus.current = false;
    requestAnimationFrame(() => {
      if (storeCancelled) cancelHeadingRef.current?.focus();
      else if (kitchenHas) focusInPlace(sentenceRef.current);
    });
  }, [kitchenHas, storeCancelled]);
  // Cancelled by the store while the cancel dialog was open: it closes, focus to the h1 (6.7).
  const dialogOpen = cancelOpen && !storeCancelled;
  const closedByStore = cancelOpen && storeCancelled;
  useEffect(() => {
    if (closedByStore) requestAnimationFrame(() => headingRef.current?.focus());
  }, [closedByStore]);

  const notices = moneyNotices(view, state).filter(
    (notice) => !storeCancelled || (notice.key !== 'refunding' && notice.key !== 'refunded'),
  );
  const showDetails = state !== 'failed' && state !== 'mismatch';
  const canCancel = view.cancellable && !cancelRefusal?.kitchen && state !== 'confirming';
  // The cancel dialog's order was accepted meanwhile: "Too late to cancel" (design 6.7).
  const tooLate = dialogOpen && !view.cancellable && !cancelling;
  useEffect(() => {
    if (!tooLate) return;
    requestAnimationFrame(() => {
      tooLateRef.current?.focus();
      announce(tooLateRef.current?.textContent ?? '');
    });
  }, [tooLate]);
  const reorderable = state === 'delivered' || (state === 'cancelled' && !storeCancelled);
  const primary = storeCancelled
    ? null
    : state === 'failed'
      ? { href: '/checkout' as Route, label: 'Back to checkout' }
      : state === 'expired' || state === 'mismatch'
        ? { href: '/checkout' as Route, label: 'Go to checkout' }
        : state === 'confirming'
          ? null
          : { href: '/menu' as Route, label: 'Keep browsing' };
  const tel = telOf(view.store.phone);
  // F10 (design 1.1, 1.2): "Get help" wherever the help page offers more than the phone.
  const help = view.progress.help ?? null;
  const helpShown =
    help !== null &&
    (help.offers.some((offer) => offer !== 'call') ||
      help.request !== null ||
      help.courierReport !== null ||
      help.disputed);
  const activeOrderHelp = view.status !== 'DELIVERED' ? (help?.orderHelp.at(-1) ?? null) : null;

  return (
    <div
      className={cn(
        'mx-auto max-w-[600px]',
        twoColumns &&
          'lg:grid lg:max-w-[1040px] lg:grid-cols-[minmax(0,1fr)_400px] lg:items-start lg:gap-8',
      )}
    >
      <div className="min-w-0">
        {liveTracking && atDoor ? (
          <AtDoorBanner
            courierFirst={courierFirst}
            code={liveTracking.code}
            phone={view.store.phone}
            live={!atDoorAtLoad}
          />
        ) : null}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <BackLink href="/account/orders">Your orders</BackLink>
          {helpShown ? <GetHelpButton orderId={view.id} number={view.number} /> : null}
        </div>
        {online ? null : (
          <FormAlert variant="info" icon={WifiOff} className="mb-6">
            You&apos;re offline. This page will update when you&apos;re back online.
          </FormAlert>
        )}
        <OrderHero
          view={view}
          state={state}
          play={fresh}
          headingRef={headingRef}
          slow={slow}
          now={minute}
          markHiddenOnPhone={liveTracking !== null}
        />
        <OrderNumber number={view.number} />
        {help?.request ? (
          <RequestSummaryCard card={help.request} orderId={view.id} />
        ) : activeOrderHelp && help ? (
          <OrderHelpCardView
            card={activeOrderHelp}
            timeZone={view.store.timeZone}
            headingId="order-help-summary"
            compact
          />
        ) : null}
        <RatingCard
          orderId={view.id}
          orderNumber={view.number}
          rating={view.progress.rating}
          customerFirst={view.contact.firstName || null}
          courierPhotoUrl={view.progress.dispatch?.courier?.photoUrl ?? null}
          onChange={setRating}
          helpLine={
            help?.offers.includes('food') && !help.request ? (
              <RatingHelpLine orderId={view.id} number={view.number} />
            ) : null
          }
        />
        {storeCancelled ? (
          <CancellationCard
            view={view}
            headingRef={cancelHeadingRef}
            animateIn={!cancelledAtLoad}
            orderAgain={
              <OrderAgainButton
                orderId={view.id}
                number={view.number}
                variant="outline"
                className="max-sm:items-stretch max-sm:text-center"
              />
            }
          />
        ) : null}
        {view.progress.steps ? (
          <ProgressCard
            view={view}
            now={new Date(minute)}
            live={{ state: liveLine, returnPath: `/orders/${view.id}` }}
            sectionRef={statusRef}
            tracking={
              liveTracking
                ? {
                    tracking: liveTracking,
                    courierFirst,
                    map: twoColumns ? (
                      <div className="lg:hidden">{mapCard('card')}</div>
                    ) : (
                      mapCard('card')
                    ),
                    atDoor,
                    codeAnimateIn: !codeAtLoad,
                    nowLineRef,
                  }
                : null
            }
          />
        ) : (
          <OrderStatusCard view={view} state={state} now={new Date(minute)} timeline={false} />
        )}
        {canCancel && step === 'placed' ? (
          <div
            className="mt-6 flex min-h-11 flex-col items-center justify-center gap-1 text-center"
            onFocus={slotFocus}
            onBlur={slotBlur}
          >
            <Button
              ref={cancelButtonRef}
              type="button"
              variant="outline"
              size="touch"
              aria-disabled={!online || undefined}
              aria-describedby={online ? undefined : 'cancel-offline'}
              onClick={() => {
                if (!online) {
                  announce("You're offline.");
                  return;
                }
                setCancelRefusal(null);
                setCancelOpen(true);
              }}
              className="border-destructive bg-white text-destructive hover:bg-tag-4-bg hover:text-destructive"
            >
              Cancel order
            </Button>
            {online ? null : (
              <span id="cancel-offline" className="text-body-5 text-neutral-3">
                You&apos;re offline.
              </span>
            )}
          </div>
        ) : kitchenHas && !cancelRefusal ? (
          <div
            className="mt-6 flex min-h-11 flex-col items-center justify-center gap-1 text-center"
            onFocus={slotFocus}
            onBlur={slotBlur}
          >
            <p
              ref={sentenceRef}
              tabIndex={-1}
              className="max-w-[480px] text-body-5 text-neutral-3 focus:outline-none"
            >
              {help?.offers.includes('cancel') ? (
                // F10 S7.1: "Ask us to cancel" is on the help page now, so the line points there.
                <>
                  {acceptedCancelHelpSentence}{' '}
                  <Link
                    href={orderPath(view.id, '/help')}
                    className="font-medium text-neutral-1 underline underline-offset-4"
                  >
                    Get help
                  </Link>
                  .
                </>
              ) : (
                <WithPhone text={acceptedCancelSentence('{phone}')} phone={view.store.phone} />
              )}
            </p>
          </div>
        ) : null}
        <TimelineCard view={view} now={new Date(minute)} />
        <MoneyNotices notices={notices} />
        {state === 'waiting' && view.payable && payment && arrivalChecked ? (
          <PaymentStep
            view={view}
            savedCards={payment.savedCards}
            savedCardLimit={payment.savedCardLimit}
            publishableKey={payment.publishableKey}
            testMode={payment.testMode}
            onPaid={() => {
              markConfirming(view.id);
              setFresh(true);
              setStalled(false);
              setSlow(false);
              setConfirming(true);
              setConfirmingSince(Date.now());
              requestAnimationFrame(() => headingRef.current?.focus());
            }}
            onChanged={(next) => {
              if (next) {
                setView(next);
                requestAnimationFrame(() => headingRef.current?.focus());
              } else void refetch();
            }}
          />
        ) : null}
        {showDetails ? (
          <>
            <Receipt view={view} state={state} />
            <DeliveryCard view={view} className={twoColumns ? 'mt-6 lg:hidden' : 'mt-6'} />
          </>
        ) : null}

        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
          {stalled && confirming ? (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={() => {
                setStalled(false);
                setConfirmingSince(Date.now());
              }}
            >
              Check again
            </Button>
          ) : null}
          {state === 'delivered' ? (
            <OrderAgainButton orderId={view.id} number={view.number} variant="primary" />
          ) : null}
          {primary ? (
            <Button
              asChild
              size="touch"
              variant={state === 'delivered' ? 'outline' : 'default'}
              className={state === 'delivered' ? 'bg-white' : 'uppercase'}
            >
              <Link href={primary.href}>{primary.label}</Link>
            </Button>
          ) : null}
          {reorderable && state !== 'delivered' ? (
            <OrderAgainButton orderId={view.id} number={view.number} variant="outline" />
          ) : null}
        </div>
        <div ref={refusalRef} tabIndex={-1} className="outline-none">
          {cancelRefusal ? (
            <FormAlert variant="error" className="mt-6">
              {cancelRefusal.kitchen ? (
                <>
                  The kitchen has already started on order {view.number}, so it can&apos;t be
                  cancelled here. Call us on{' '}
                  <a href={`tel:${tel}`} className={cn('font-medium underline', PHONE_LINK_TARGET)}>
                    {view.store.phone}
                  </a>
                  .
                </>
              ) : (
                cancelRefusal.text
              )}
            </FormAlert>
          ) : null}
        </div>
        {helpShown ? (
          <p className="mt-6 text-center text-body-5 text-neutral-3">
            Something not right?{' '}
            <Link
              href={orderPath(view.id, '/help')}
              className="inline-flex min-h-11 items-center font-medium text-neutral-1 underline underline-offset-4"
            >
              Get help<span className="sr-only"> with order {view.number}</span>
            </Link>
          </p>
        ) : (
          <p className="mt-6 text-center text-body-5 text-neutral-3">
            Need help? Call{' '}
            <a
              href={`tel:${tel}`}
              className={cn('text-neutral-1 underline underline-offset-4', PHONE_LINK_TARGET)}
            >
              {view.store.phone}
            </a>
          </p>
        )}
      </div>
      {twoColumns ? (
        <aside aria-label="Your delivery" className="hidden space-y-6 lg:sticky lg:top-6 lg:block">
          {mapCard('side')}
          {showDetails ? (
            <DeliveryCard view={view} headingId="delivery-title-side" className="" />
          ) : null}
        </aside>
      ) : null}

      <AlertDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open && !cancelling) setCancelOpen(false);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // The opener can be gone ("Too late to cancel"): its replacement takes focus (D25).
            if (cancelButtonRef.current?.isConnected) cancelButtonRef.current.focus();
            else if (sentenceRef.current?.isConnected) focusInPlace(sentenceRef.current);
            else headingRef.current?.focus();
          }}
        >
          {tooLate ? (
            <>
              <AlertDialogTitle>Too late to cancel</AlertDialogTitle>
              <AlertDialogDescription tabIndex={-1} ref={tooLateRef}>
                The kitchen has just accepted order {view.number}, so it can&apos;t be cancelled
                here. Call us on{' '}
                <a href={`tel:${tel}`} className={cn('font-medium underline', PHONE_LINK_TARGET)}>
                  {view.store.phone}
                </a>
                .
              </AlertDialogDescription>
              <AlertDialogFooter>
                <AlertDialogCancel>Close</AlertDialogCancel>
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogTitle>Cancel order {view.number}?</AlertDialogTitle>
              <AlertDialogDescription>{cancelDescription(view)}</AlertDialogDescription>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep order</AlertDialogCancel>
                <SubmitButton
                  type="button"
                  variant="danger"
                  pending={cancelling}
                  pendingLabel="Cancelling…"
                  onClick={() => {
                    void cancel();
                  }}
                >
                  Cancel order
                </SubmitButton>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
