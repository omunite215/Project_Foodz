'use client';

import { useSelector } from '@tanstack/react-store';
import {
  Ban,
  CircleAlert,
  Banknote,
  CircleCheck,
  CircleHelp,
  Clock,
  DoorClosed,
  FlaskConical,
  type LucideIcon,
  MessageCircleWarning,
  PackageOpen,
  PackageX,
  Phone,
  SearchX,
  ShieldAlert,
  Siren,
  TriangleAlert,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { INCIDENT_KINDS, type IncidentKind } from '@/server/modules/support/schema';
import type { ProblemKind } from '@/server/modules/tracking/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton, useSlowPending } from '@/components/forms/submit-button';
import { PhotoTiles, usePhotoUploads } from '@/components/support/photo-tiles';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { announce } from '@/lib/announce';
import { createMotion } from '@/lib/motion';
import {
  dispatchStore,
  reportProblem,
  reportUrgent,
  SENT_NOTICE_MS,
  showNotice,
  type UrgentOutcome,
} from '@/lib/partner/dispatch';
import {
  DELIVERY_COPY,
  problemGroups,
  problemLabel,
  URGENT_PROBLEMS,
} from '@/lib/partner/delivery-text';
import { PRACTICE_DELIVERY_ID, REPORT_WORDS } from '@/lib/partner/report-text';
import { sendReport } from '@/lib/partner/reports';
import { revealDeliveryOutcome } from '@/lib/partner/reveal';
import { telHref } from '@/lib/partner/offer-text';
import { displayPhone } from '@/lib/phone';
import { cn } from '@/lib/utils';

/*
 * "Problem with this delivery" and "Problem with this pickup" (F8 design 2.8, F10 2.1 to 2.4):
 * the rows grouped with "Your safety" first, each sending F8's immediate report at once. Then the
 * sheet moves on: accident and "I don't feel safe" to the 911 step, the others to an optional
 * details step with a note and photos; "isn't answering" closes onto the waiting clock. Nothing
 * here ends the delivery or takes him offline.
 */

const SHEET =
  'inset-x-0 bottom-0 mx-auto max-h-[90dvh] max-w-md overflow-y-auto rounded-t-2xl bg-card px-4 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] text-foreground data-[state=open]:slide-in-from-bottom-6 motion-reduce:data-[state=open]:slide-in-from-bottom-0';

const ICONS: Record<ProblemKind, LucideIcon> = {
  'no-answer': DoorClosed,
  address: SearchX,
  refused: Ban,
  'cant-finish': TriangleAlert,
  other: CircleHelp,
  accident: Siren,
  unsafe: ShieldAlert,
  vehicle: Wrench,
  'customer-rude': MessageCircleWarning,
  'cash-not-paid': Banknote,
  'food-not-ready': Clock,
  'food-damaged': PackageOpen,
  'items-missing': PackageX,
};

const ROW =
  'flex min-h-14 w-full items-center gap-3 rounded-xl border px-4 text-left text-body-4 font-medium text-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid';

type UrgentStatus = 'sending' | UrgentOutcome;

type Step =
  | { kind: 'list' }
  | { kind: 'urgent'; problem: ProblemKind; status: UrgentStatus }
  /** `confirmed`: the server has the report, so the step may say "sent to Foodz support". */
  | { kind: 'details'; problem: ProblemKind; confirmed: boolean };

export function ProblemSheet({
  open,
  onOpenChange,
  returnFocus,
  practice = false,
  practiceKitchenPhone = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
  /** Riley's practice (P72.1): the same sheets with no delivery; nothing is sent. */
  practice?: boolean;
  /** Practice still dials Foodz Kitchen (design 2.10). */
  practiceKitchenPhone?: string | null;
}) {
  const delivery = useSelector(dispatchStore, (state) => state.delivery);
  const offerOpen = useSelector(dispatchStore, (state) => state.card !== null);
  const urgentHeld = useSelector(dispatchStore, (state) => state.urgentHeld);
  const urgentLast = useSelector(dispatchStore, (state) => state.urgentLast);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [sending, setSending] = useState<ProblemKind | null>(null);
  const [alert, setAlert] = useState<{ text: string; offline: boolean } | null>(null);
  const [step, setStep] = useState<Step>({ kind: 'list' });
  /** A problem went through: the screen shows its outcome once the sheet has closed. */
  const sent = useRef(false);
  const slow = useSlowPending(sending !== null);
  const first = delivery?.dropoff?.firstName ?? 'The customer';
  const stage = practice || delivery?.status === 'PICKED_UP' ? 'deliver' : 'pickup';
  const groups = problemGroups(stage, delivery?.payment.kind === 'cash');
  const kitchenPhone = delivery?.kitchen.phone ?? practiceKitchenPhone ?? '';

  // Steps crossfade inside the sheet (150 ms; a swap under reduced motion), and focus their heading.
  const shownStep = useRef(step.kind);
  useEffect(() => {
    if (shownStep.current === step.kind) return undefined;
    shownStep.current = step.kind;
    requestAnimationFrame(() => titleRef.current?.focus());
    const media = createMotion((motion) => {
      if (!motion.reduced) motion.from(bodyRef.current, { opacity: 0, duration: 0.15 });
    });
    return () => media.revert();
  }, [step.kind]);

  // A held urgent report goes from the dispatch store's queue (P67.3), with or without this
  // sheet; while it's open, the step follows what the queue learns.
  const heldEnded =
    step.kind === 'urgent' &&
    step.status === 'held' &&
    urgentHeld === null &&
    urgentLast?.kind === step.problem &&
    urgentLast.deliveryId === delivery?.deliveryId;
  if (heldEnded && step.kind === 'urgent' && urgentLast) {
    setStep({ ...step, status: urgentLast.outcome });
  }

  const close = () => {
    onOpenChange(false);
  };

  const send = async (kind: ProblemKind) => {
    if (sending) return;
    const urgent = URGENT_PROBLEMS.includes(kind);
    if (practice) {
      // Nothing goes to support from the practice account; the details step's Send is refused
      // by the server with the demo's words.
      setStep(
        urgent
          ? { kind: 'urgent', problem: kind, status: 'demo' }
          : { kind: 'details', problem: kind, confirmed: false },
      );
      return;
    }
    setSending(kind);
    setAlert(null);
    if (urgent) {
      setStep({ kind: 'urgent', problem: kind, status: 'sending' });
      const outcome = await reportUrgent(kind);
      setSending(null);
      // The step's status line is a live region: it reads the outcome once (N1). Told or held,
      // the screen's line says so, and closing the sheet brings it into view (R2-2).
      if (outcome === 'told' || outcome === 'held') sent.current = true;
      setStep({ kind: 'urgent', problem: kind, status: outcome });
      return;
    }
    const outcome = await reportProblem(kind);
    setSending(null);
    const show = (text: string, offline = false) => {
      setAlert({ text, offline });
      announce(text);
      requestAnimationFrame(() => alertRef.current?.focus());
    };
    if (outcome === 'done' || outcome === 'gone') {
      sent.current = outcome === 'done';
      if (kind === 'no-answer' || outcome === 'gone') close();
      else setStep({ kind: 'details', problem: kind, confirmed: true });
      return;
    }
    if (outcome === 'offline') show("You're offline. Nothing was sent.", true);
    else if (outcome === 'limit') show(DELIVERY_COPY.problemLimit);
    else show('Something went wrong. Please try again.');
  };

  const title =
    step.kind === 'urgent'
      ? 'If anyone is hurt or in danger, call 911 first.'
      : step.kind === 'details'
        ? 'Add details (optional)'
        : stage === 'deliver'
          ? DELIVERY_COPY.problemTrigger
          : DELIVERY_COPY.pickupProblemTrigger;

  return (
    <Sheet
      open={open && !offerOpen && (practice || delivery !== null)}
      onOpenChange={(next) => {
        if (!next && sending) return;
        if (!next) setAlert(null);
        onOpenChange(next);
      }}
    >
      <SheetContent
        className={SHEET}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          setStep({ kind: 'list' });
          shownStep.current = 'list';
          if (!dispatchStore.state.card) returnFocus();
          if (sent.current) {
            sent.current = false;
            revealDeliveryOutcome();
          }
        }}
      >
        {step.kind === 'urgent' ? (
          <div className="flex items-start gap-3 rounded-2xl bg-danger-soft p-4">
            <Siren className="size-6 shrink-0 text-danger-mark" aria-hidden />
            <SheetTitle
              ref={titleRef}
              tabIndex={-1}
              className="font-heading text-title-1 text-strong outline-none"
            >
              {title}
            </SheetTitle>
          </div>
        ) : (
          <SheetTitle
            ref={titleRef}
            tabIndex={-1}
            className="font-heading text-title-1 text-strong outline-none"
          >
            {title}
          </SheetTitle>
        )}
        <SheetDescription className="sr-only">
          {step.kind === 'list'
            ? 'Choose what happened. It is sent to Foodz support at once.'
            : (step.kind === 'urgent' && step.status === 'told') ||
                (step.kind === 'details' && step.confirmed)
              ? 'Foodz support already has your report.'
              : 'Call 911 if anyone is hurt, then call Foodz Kitchen.'}
        </SheetDescription>
        <div ref={bodyRef}>
          {step.kind === 'list' ? (
            <>
              <div ref={alertRef} tabIndex={-1} className="outline-none">
                {alert ? (
                  <FormAlert
                    variant={alert.offline ? 'info' : 'error'}
                    tone="partner"
                    icon={alert.offline ? WifiOff : undefined}
                    className="mt-4"
                  >
                    {alert.text}
                  </FormAlert>
                ) : null}
              </div>
              {groups.map((group, index) => (
                <ProblemGroupList
                  key={group.title || 'other'}
                  title={group.title}
                  kinds={group.kinds}
                  first={first}
                  sending={sending}
                  slow={slow}
                  divided={index === groups.length - 1}
                  onPick={(kind) => void send(kind)}
                />
              ))}
              <Button
                type="button"
                variant="outline"
                size="dock"
                className="mt-4 bg-card text-strong"
                onClick={close}
              >
                Close
              </Button>
            </>
          ) : step.kind === 'urgent' ? (
            <UrgentStep
              status={step.status}
              kitchenPhone={kitchenPhone}
              onDetails={() =>
                setStep({
                  kind: 'details',
                  problem: step.problem,
                  confirmed: step.status === 'told',
                })
              }
              onBack={close}
            />
          ) : delivery || practice ? (
            <DetailsStep
              deliveryId={delivery?.deliveryId ?? PRACTICE_DELIVERY_ID}
              kind={step.problem}
              label={problemLabel(step.problem, first)}
              confirmed={step.confirmed}
              onSent={() => {
                // P65.4: on screen for 8 s in the notice slot, and read once from there.
                showNotice(
                  { text: REPORT_WORDS.sentLine, tone: 'success', icon: 'check' },
                  { durationMs: SENT_NOTICE_MS },
                );
                sent.current = true;
                close();
              }}
              onSkip={close}
            />
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ProblemGroupList({
  title,
  kinds,
  first,
  sending,
  slow,
  divided,
  onPick,
}: {
  title: string;
  kinds: readonly ProblemKind[];
  first: string;
  sending: ProblemKind | null;
  slow: boolean;
  divided: boolean;
  onPick: (kind: ProblemKind) => void;
}) {
  const id = useId();
  return (
    <div className={cn(divided ? 'mt-5 border-t border-border pt-5' : 'mt-4')}>
      {title ? (
        <h3 id={id} className="text-body-5 font-medium text-muted-foreground">
          {title}
        </h3>
      ) : null}
      <ul aria-labelledby={title ? id : undefined} className={cn('space-y-2', title && 'mt-2')}>
        {kinds.map((kind) => {
          const Icon = ICONS[kind];
          const busy = sending === kind;
          const urgent = URGENT_PROBLEMS.includes(kind);
          return (
            <li key={kind}>
              <button
                type="button"
                inert={sending !== null && !busy ? true : undefined}
                aria-disabled={sending !== null || undefined}
                onClick={() => onPick(kind)}
                className={cn(
                  ROW,
                  urgent
                    ? 'border-transparent bg-danger-soft'
                    : 'border-border bg-card hover:bg-muted',
                )}
              >
                <Icon
                  className={cn(
                    'size-5 shrink-0',
                    urgent ? 'text-danger-mark' : 'text-muted-foreground',
                  )}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">{problemLabel(kind, first)}</span>
                {busy && slow ? <Spinner className="size-5" aria-hidden /> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The 911 step (design 2.3, P67): "Call 911" first, then Foodz Kitchen, then the status line. */
export function UrgentStep({
  status,
  kitchenPhone,
  onDetails,
  onBack,
}: {
  status: UrgentStatus;
  kitchenPhone: string;
  onDetails: () => void;
  onBack: () => void;
}) {
  return (
    <>
      <Button
        asChild
        size="dock"
        className="mt-4 w-full bg-destructive-hover text-white hover:bg-destructive-hover dark:bg-destructive dark:text-destructive-foreground"
      >
        <a href="tel:911">
          <Phone className="size-5" aria-hidden />
          Call 911
        </a>
      </Button>
      {kitchenPhone ? (
        <Button asChild variant="outline" size="dock" className="mt-2 w-full bg-card text-strong">
          <a href={telHref(kitchenPhone)}>
            <Phone className="size-5" aria-hidden />
            Call Foodz Kitchen
          </a>
        </Button>
      ) : null}
      <output className="mt-4 flex min-h-12 items-center gap-2 text-body-4 text-strong">
        {status === 'sending' ? (
          <>
            <Spinner className="size-5 motion-reduce:animate-none" aria-hidden />
            Telling Foodz support…
          </>
        ) : status === 'told' ? (
          <>
            <CircleCheck className="size-5 shrink-0 text-success-mark" aria-hidden />
            {REPORT_WORDS.told}
          </>
        ) : status === 'held' ? (
          <>
            <WifiOff className="size-5 shrink-0 text-warning-mark" aria-hidden />
            {REPORT_WORDS.savedOffline}
          </>
        ) : status === 'demo' ? (
          <>
            <FlaskConical className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            {REPORT_WORDS.demo}
          </>
        ) : (
          <>
            <CircleAlert className="size-5 shrink-0 text-danger-mark" aria-hidden />
            <span>
              {REPORT_WORDS.urgentFailed}{' '}
              <a
                href={telHref(kitchenPhone)}
                className="font-medium whitespace-nowrap underline underline-offset-4"
              >
                {displayPhone(kitchenPhone).display}
              </a>
              .
            </span>
          </>
        )}
      </output>
      <button
        type="button"
        onClick={onDetails}
        className="mt-2 inline-flex h-12 items-center text-button-2 font-medium text-strong underline underline-offset-4"
      >
        Add details and photos (optional)
      </button>
      <Button
        type="button"
        variant="ghost"
        size="dock"
        className="mt-4 text-strong"
        onClick={onBack}
      >
        Back to the delivery
      </Button>
    </>
  );
}

/** The details step (design 2.4): an optional note (required for "Something else") and photos. */
export function DetailsStep({
  deliveryId,
  kind,
  label,
  onSent,
  onSkip,
  history = null,
  confirmed = true,
}: {
  deliveryId: string;
  kind: ProblemKind | IncidentKind;
  label: string;
  onSent: () => void;
  onSkip: () => void;
  /** The server has the report: only then does the line say "sent to Foodz support" (P67.2). */
  confirmed?: boolean;
  /** From Earnings history (2.6): nothing was sent yet, so "Send" is the report itself. */
  history?: { line: string } | null;
}) {
  const id = useId();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ text: string; demo: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const uploads = usePhotoUploads({ purpose: 'REPORT_PHOTO' });
  const noteRequired = kind === 'other';
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const incident: IncidentKind = INCIDENT_KINDS.find((value) => value === kind) ?? 'other';

  const submit = async (withPhotos: boolean) => {
    if (pending) return;
    if (noteRequired && note.trim() === '') {
      setError(REPORT_WORDS.noteRequired);
      requestAnimationFrame(() => noteRef.current?.focus());
      return;
    }
    setError(null);
    setFailure(null);
    setPending(true);
    const outcome = await sendReport({
      deliveryId,
      kind: incident,
      ...(note.trim() ? { note } : {}),
      uploadIds: withPhotos ? uploads.readyIds : [],
      idempotencyKey: key,
    });
    setPending(false);
    if (outcome.kind === 'sent') {
      onSent();
      return;
    }
    const text =
      outcome.kind === 'offline'
        ? "You're offline."
        : outcome.kind === 'limit'
          ? REPORT_WORDS.limit
          : outcome.kind === 'demo'
            ? REPORT_WORDS.demo
            : outcome.kind === 'closed'
              ? REPORT_WORDS.olderCall
              : outcome.message;
    setFailure({ text, demo: outcome.kind === 'demo' });
    announce(text);
  };

  return (
    <form
      noValidate
      inert={pending || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(true);
      }}
    >
      <p className="mt-2 flex items-center gap-2 text-body-5 text-muted-foreground">
        {history ? (
          history.line
        ) : confirmed ? (
          <>
            <CircleCheck className="size-4 text-success-mark" aria-hidden />
            {label} · sent to Foodz support
          </>
        ) : (
          label
        )}
      </p>
      <label htmlFor={`${id}-note`} className="mt-4 block text-body-4 font-medium text-strong">
        {noteRequired ? 'What happened?' : 'What happened? (optional)'}
      </label>
      <textarea
        ref={noteRef}
        id={`${id}-note`}
        value={note}
        rows={3}
        maxLength={500}
        aria-required={noteRequired || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => setNote(event.target.value)}
        className="mt-2 field-sizing-content block max-h-48 min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2.5 text-body-4 text-strong"
      />
      {note.length >= 400 ? (
        <p className="mt-1 text-right text-caption text-muted-foreground tabular-nums">
          {note.length}/500
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-body-5 font-medium text-danger-mark">
          {error}
        </p>
      ) : null}
      <PhotoTiles
        uploads={uploads}
        tone="partner"
        title="Add photos (optional)"
        hint="A photo of the damage, the bag or the street helps."
        headingLevel="h3"
        className="mt-4"
      />
      {failure ? (
        <FormAlert
          variant={failure.demo ? 'info' : 'error'}
          tone="partner"
          icon={failure.demo ? FlaskConical : undefined}
          className="mt-4"
        >
          {failure.text}
        </FormAlert>
      ) : null}
      <SubmitButton
        size="dock"
        className="mt-6 w-full"
        pending={pending || uploads.pendingCount > 0}
        pendingLabel={
          uploads.pendingCount > 0
            ? `Uploading ${uploads.sendableCount - uploads.pendingCount + 1} of ${uploads.sendableCount} photos…`
            : 'Sending…'
        }
      >
        Send
      </SubmitButton>
      {uploads.pendingCount > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="dock"
          className="mt-2 w-full bg-card text-strong"
          onClick={() => void submit(false)}
        >
          Send without photos
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="dock"
        className="mt-2 text-strong"
        onClick={onSkip}
      >
        {history ? 'Cancel' : 'Skip'}
      </Button>
    </form>
  );
}
