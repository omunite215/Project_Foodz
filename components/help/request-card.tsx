'use client';

import { Flag, MessageSquarePlus, Ticket } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { type RefObject, useId, useRef, useState } from 'react';
import { addHelpMessageAction, withdrawHelpAction } from '@/server/modules/support/actions';
import type {
  CourierReportCard as CourierReportDTO,
  OrderHelpCard as OrderHelpDTO,
  PhotoLink,
  RequestCardDTO,
} from '@/server/modules/support/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton } from '@/components/forms/submit-button';
import { DocumentViewer, type ViewerLink } from '@/components/partner-review/document-viewer';
import { PhotoTiles, usePhotoUploads } from '@/components/support/photo-tiles';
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
import { clockOf, PHOTO_WORDS, SEND_WORDS, orderPath } from '@/lib/help-text';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { Disc, discOf, HelpTextarea, LINK_CLASS, ORDER_HELP_ICONS } from './help-parts';

/*
 * Her request on the help page (design 1.12 to 1.14), its summary on the order page (1.15), the
 * order-help card (1.17) and the courier report card (1.16). Every heading, line and figure is
 * the server's (RequestCardDTO); the card is never red, and only a decision moves focus.
 */

export interface CardContext {
  timeZone: string;
  phone: string;
  demo: boolean;
  /** A fresh 5-minute link for one of her photos (F6 9). */
  freshLink: (uploadId: string) => Promise<ViewerLink | null>;
  /** The help view changed on the server: read it again. */
  refetch: () => Promise<void>;
}

const supportName = (demo: boolean) => (demo ? 'Foodz demo support' : 'Foodz support');

/** Her photos as buttons that open F6's viewer, one photo at a time. */
function PhotoButtons({
  photos,
  size,
  context,
  firstNumber = 1,
  total,
}: {
  photos: PhotoLink[];
  size: 'size-14' | 'size-16';
  context: CardContext;
  firstNumber?: number;
  total: number;
}) {
  const [open, setOpen] = useState<{ index: number; link: ViewerLink | null } | null>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const ready = photos.filter((photo) => photo.status === 'ready' && photo.url);
  if (ready.length === 0) return null;
  const shown = open ? ready[open.index] : null;
  return (
    <>
      <ul className="mt-3 flex flex-wrap gap-2">
        {ready.map((photo, index) => (
          <li key={photo.uploadId}>
            <button
              type="button"
              className={cn(
                'block overflow-hidden rounded-lg border border-neutral-6 bg-neutral-7',
                size,
              )}
              onClick={(event) => {
                openerRef.current = event.currentTarget;
                setOpen({
                  index,
                  link: photo.url ? { url: photo.url, expiresAt: photo.expiresAt } : null,
                });
              }}
            >
              {/* A 5-minute private link to her checked photo; never through the optimizer. */}
              {/* oxlint-disable-next-line nextjs/no-img-element */}
              <img
                src={photo.url ?? ''}
                alt={PHOTO_WORDS.yours(firstNumber + index)}
                referrerPolicy="no-referrer"
                className="size-full object-cover"
              />
            </button>
          </li>
        ))}
      </ul>
      {open && shown ? (
        <DocumentViewer
          open
          title={`Your photo ${firstNumber + open.index} of ${total}`}
          alt={PHOTO_WORDS.yours(firstNumber + open.index)}
          link={open.link}
          onFreshLink={() => context.freshLink(shown.uploadId)}
          onClose={() => {
            setOpen(null);
            requestAnimationFrame(() => openerRef.current?.focus());
          }}
        />
      ) : null}
    </>
  );
}

/** The outcome box (design 1.14). */
function Outcome({ card, context }: { card: RequestCardDTO; context: CardContext }) {
  const outcome = card.outcome;
  if (!outcome) return null;
  if (card.state === 'notApproved') {
    return (
      <div className="mt-5 space-y-3">
        {outcome.reasonWords ? (
          <p className="text-body-4 text-neutral-1">{outcome.reasonWords}</p>
        ) : null}
        {outcome.message ? <StaffQuote text={outcome.message} demo={context.demo} /> : null}
        <p className="text-body-4 text-neutral-1">
          If you think we got this wrong, call us on{' '}
          <a href={`tel:${context.phone.replace(/[^\d+]/g, '')}`} className={LINK_CLASS}>
            {context.phone}
          </a>
          .
        </p>
      </div>
    );
  }
  return (
    <>
      {outcome.lines.length > 0 ? (
        <div className="mt-5 rounded-xl border border-neutral-6 bg-neutral-8 p-4">
          <ul className="space-y-1.5 text-body-4 text-neutral-1 tabular-nums">
            {outcome.lines.map((line) => (
              <li key={line.words} className="flex justify-between gap-4">
                <span className="min-w-0 [overflow-wrap:anywhere]">{line.words}</span>
                <span className="shrink-0">{line.approvedWords}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 flex justify-between border-t border-neutral-6 pt-3 text-body-3 font-semibold text-neutral-1 tabular-nums">
            <span>Total</span>
            <span>{outcome.totalWords}</span>
          </p>
          <p className="mt-1 text-body-5 text-neutral-2">{outcome.whereWords}</p>
          {outcome.message ? (
            <StaffQuote text={outcome.message} demo={context.demo} className="mt-4" />
          ) : null}
        </div>
      ) : outcome.message ? (
        <StaffQuote text={outcome.message} demo={context.demo} className="mt-5" />
      ) : null}
      {outcome.credit ? (
        <div className="mt-4 rounded-xl bg-brand-soft p-4">
          <div className="flex items-start gap-3">
            <Ticket className="size-5 shrink-0 text-brand-strong" aria-hidden />
            <p className="text-body-4 text-neutral-1">
              {context.demo
                ? `${outcome.credit.amountWords} practice credit is in your account. It works only in the demo.`
                : `${outcome.credit.amountWords} Foodz credit is in your account. Use it on your next order. It expires ${outcome.credit.expiresWords}.`}
            </p>
          </div>
          <div className="mt-3 flex flex-wrap gap-3">
            <Button asChild size="touch">
              <Link href="/menu">Order now</Link>
            </Button>
            <Link href="/account/credit" className={LINK_CLASS}>
              See your store credit
            </Link>
          </div>
        </div>
      ) : null}
    </>
  );
}

function StaffQuote({
  text,
  demo,
  className,
}: {
  text: string;
  demo: boolean;
  className?: string;
}) {
  return (
    <blockquote
      className={cn('border-l-2 border-neutral-6 pl-3 text-body-4 text-neutral-1', className)}
    >
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
      <footer className="mt-1 text-body-5 text-neutral-3">{supportName(demo)}</footer>
    </blockquote>
  );
}

/** "What you asked for": a list before the decision, a closed details after (design 1.12). */
function Asked({ card, context }: { card: RequestCardDTO; context: CardContext }) {
  const list = (
    <>
      <ul className="mt-2 space-y-1 text-body-4 text-neutral-1 tabular-nums">
        {card.asked.map((line) => (
          <li key={line.lineId} className="[overflow-wrap:anywhere]">
            {line.figureWords ? `${line.words} · ${line.figureWords}` : line.words}
          </li>
        ))}
      </ul>
      {card.note ? (
        <p className="mt-2 border-l-2 border-neutral-6 pl-3 text-body-4 whitespace-pre-wrap text-neutral-1 [overflow-wrap:anywhere]">
          {card.note}
        </p>
      ) : null}
      <PhotoButtons
        photos={card.photos}
        size="size-16"
        context={context}
        total={card.photos.length}
      />
    </>
  );
  if (card.outcome) {
    return (
      <details className="mt-5">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-body-5 font-medium text-neutral-2">
          What you asked for
        </summary>
        {list}
      </details>
    );
  }
  return (
    <div className="mt-5">
      <h3 className="text-body-5 font-medium text-neutral-3">What you asked for</h3>
      {list}
    </div>
  );
}

function Thread({ card, context }: { card: RequestCardDTO; context: CardContext }) {
  if (card.messages.length === 0) return null;
  // Her photos are numbered across the request and her messages, in order.
  const firsts = card.messages.reduce<number[]>(
    (list, message, index) => [
      ...list,
      (list[index - 1] ?? card.photos.length + 1) +
        (index > 0 ? (card.messages[index - 1]?.photos.length ?? 0) : 0),
    ],
    [],
  );
  const photoTotal =
    card.photos.length + card.messages.reduce((sum, message) => sum + message.photos.length, 0);
  return (
    <ol aria-label="Messages" className="mt-5 space-y-3">
      {card.messages.map((message, index) => {
        const first = firsts[index] ?? 1;
        const mine = message.from === 'you';
        return (
          <li
            key={message.id}
            className={cn(
              'rounded-xl p-3 text-body-4 text-neutral-1',
              mine
                ? 'ml-6 bg-neutral-7 md:ml-12'
                : 'mr-6 border border-neutral-6 bg-white md:mr-12',
            )}
          >
            <p className="text-body-5 font-medium text-neutral-2 tabular-nums">
              {mine ? 'You' : supportName(context.demo)} · {clockOf(message.at, context.timeZone)}
            </p>
            {message.text ? (
              <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {message.text}
                {message.askedForPhoto && !message.text.endsWith('A photo would help.')
                  ? ' A photo would help.'
                  : ''}
              </p>
            ) : null}
            {mine ? (
              <PhotoButtons
                photos={message.photos}
                size="size-14"
                context={context}
                firstNumber={first}
                total={photoTotal}
              />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** The reply box and "Add a message or photo" (design 1.13): the same composer. */
function Composer({
  card,
  mode,
  context,
  onDone,
  onCancel,
}: {
  card: RequestCardDTO;
  mode: 'reply' | 'message';
  context: CardContext;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const id = useId();
  const online = useOnline();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const textRef = useRef<HTMLTextAreaElement>(null);
  const uploads = usePhotoUploads({
    purpose: 'REFUND_PHOTO',
    max: Math.max(0, Math.min(3, card.actions.photosLeft)),
  });
  const label = mode === 'reply' ? 'Your reply' : 'Your message';

  async function send() {
    if (sending) return;
    if (!online) {
      announce(SEND_WORDS.offline);
      return;
    }
    if (text.trim() === '' && uploads.readyIds.length === 0) {
      const message =
        mode === 'reply' ? 'Write a reply or add a photo.' : 'Write a message or add a photo.';
      setError(message);
      requestAnimationFrame(() => textRef.current?.focus());
      return;
    }
    setError(null);
    setFailure(null);
    setSending(true);
    const outcome = await callAction(() =>
      addHelpMessageAction({
        caseId: card.caseId,
        idempotencyKey: key,
        text: text.trim() === '' ? undefined : text,
        uploadIds: context.demo ? [] : uploads.readyIds,
      }),
    );
    setSending(false);
    if (outcome.ok) {
      announce(mode === 'reply' ? SEND_WORDS.replySent : SEND_WORDS.messageSent);
      await context.refetch();
      onDone();
      return;
    }
    const message =
      outcome.error.code === 'RATE_LIMITED'
        ? outcome.error.message
        : outcome.error.code === 'OFFLINE' || outcome.error.code === 'TIMEOUT'
          ? "Couldn't send your message. Check your connection and try again."
          : (outcome.error.fieldErrors?.text?.[0] ?? outcome.error.message);
    setFailure(message);
    announce(message, { assertive: true });
  }

  return (
    <form
      id={mode === 'reply' ? 'reply' : undefined}
      noValidate
      className="mt-5 space-y-4"
      inert={sending || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <HelpTextarea
        id={`${id}-text`}
        label={label}
        value={text}
        onChange={setText}
        max={500}
        rows={3}
        error={error}
        inputRef={textRef}
        labelClassName="text-body-4 font-medium text-neutral-1"
      />
      {context.demo || card.actions.photosLeft <= 0 ? null : (
        <PhotoTiles
          uploads={uploads}
          tone="storefront"
          title={PHOTO_WORDS.title}
          hint={PHOTO_WORDS.hint}
          headingLevel="h3"
          disabled={!online}
        />
      )}
      {failure ? <FormAlert variant="error">{failure}</FormAlert> : null}
      <div className="flex flex-wrap gap-3">
        <SubmitButton
          size="touch"
          pending={sending || uploads.pendingCount > 0}
          pendingLabel={uploads.pendingCount > 0 ? 'Uploading photos…' : 'Sending…'}
          blocked={!online}
          onBlockedPress={() => announce(SEND_WORDS.offline)}
        >
          {mode === 'reply' ? 'Send reply' : 'Send message'}
        </SubmitButton>
        {onCancel ? (
          <Button type="button" variant="ghost" size="touch" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
      {online ? null : <p className="text-body-5 text-neutral-3">You&apos;re offline.</p>}
    </form>
  );
}

/** The full card on the help page (design 1.12). */
export function RequestCard({
  card,
  context,
  headingRef,
  notice,
}: {
  card: RequestCardDTO;
  context: CardContext;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** A FormAlert info on top: "You've already sent…", "Foodz support answered…". */
  notice: string | null;
}) {
  const disc = discOf(card.state);
  const [composing, setComposing] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [raceNotice, setRaceNotice] = useState<string | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const withdrawRef = useRef<HTMLButtonElement>(null);
  const shownNotice = raceNotice ?? notice;

  async function withdraw() {
    if (withdrawing) return;
    setWithdrawing(true);
    const outcome = await callAction(() =>
      withdrawHelpAction({ caseId: card.caseId, expectedVersion: card.version }),
    );
    setWithdrawing(false);
    setWithdrawOpen(false);
    await context.refetch();
    if (outcome.ok) {
      announce(SEND_WORDS.withdrawn);
    } else if (outcome.error.code === 'CASE_CHANGED') {
      setRaceNotice(SEND_WORDS.raceAnswered);
    } else {
      setRaceNotice(outcome.error.message);
    }
    requestAnimationFrame(() => headingRef.current?.focus());
  }

  return (
    <section
      id="request"
      aria-labelledby="req-title"
      className={cn(
        'scroll-mt-6 rounded-2xl border border-neutral-6 bg-white p-5 md:p-6',
        disc.needsYou && 'border-l-4 border-l-warning-strong pl-[17px] md:pl-[21px]',
      )}
    >
      {shownNotice ? (
        <FormAlert variant="info" className="mb-4">
          {shownNotice}
        </FormAlert>
      ) : null}
      <div className="flex items-start gap-3">
        <Disc icon={disc.icon} tone={disc.tone} />
        <div className="min-w-0">
          <h2
            id="req-title"
            ref={headingRef}
            tabIndex={-1}
            className="font-heading text-title-2 leading-tight text-neutral-1 focus:outline-none"
          >
            {card.headingWords}
          </h2>
          {/* A question is read in the thread below, once (P4). */}
          {card.state === 'needsInfo' &&
          card.messages.some((message) => message.isQuestion) ? null : (
            <p className="mt-1 text-body-4 whitespace-pre-wrap text-neutral-2 [overflow-wrap:anywhere]">
              {card.lineWords}
            </p>
          )}
        </div>
      </div>
      <Outcome card={card} context={context} />
      <Asked card={card} context={context} />
      <Thread card={card} context={context} />
      {card.actions.reply ? (
        <Composer
          card={card}
          mode="reply"
          context={context}
          onDone={() => headingRef.current?.focus()}
        />
      ) : null}
      {composing ? (
        <Composer
          card={card}
          mode="message"
          context={context}
          onDone={() => {
            setComposing(false);
            requestAnimationFrame(() => addRef.current?.focus());
          }}
          onCancel={() => {
            setComposing(false);
            requestAnimationFrame(() => addRef.current?.focus());
          }}
        />
      ) : null}
      {(card.actions.addMessage && !composing && !card.actions.reply) || card.actions.withdraw ? (
        <div className="mt-6 flex flex-wrap gap-3">
          {card.actions.addMessage && !composing && !card.actions.reply ? (
            <Button
              ref={addRef}
              type="button"
              variant="outline"
              size="touch"
              className="bg-white"
              onClick={() => setComposing(true)}
            >
              <MessageSquarePlus className="size-4" aria-hidden />
              Add a message or photo
            </Button>
          ) : null}
          {card.actions.withdraw ? (
            <Button
              ref={withdrawRef}
              type="button"
              variant="ghost"
              size="touch"
              className="text-neutral-1 underline underline-offset-4"
              onClick={() => setWithdrawOpen(true)}
            >
              Withdraw request
            </Button>
          ) : null}
        </div>
      ) : null}
      <AlertDialog
        open={withdrawOpen}
        onOpenChange={(open) => {
          if (!open && !withdrawing) setWithdrawOpen(false);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (withdrawRef.current?.isConnected) withdrawRef.current.focus();
            else headingRef.current?.focus();
          }}
        >
          <AlertDialogTitle>Withdraw your request?</AlertDialogTitle>
          <AlertDialogDescription>
            You can&apos;t send another refund request for this order.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep request</AlertDialogCancel>
            <SubmitButton
              type="button"
              variant="danger"
              pending={withdrawing}
              pendingLabel="Withdrawing…"
              onClick={() => void withdraw()}
            >
              Withdraw
            </SubmitButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** The order page's summary (design 1.15): one way in; focus never moves here. */
export function RequestSummaryCard({ card, orderId }: { card: RequestCardDTO; orderId: string }) {
  const disc = discOf(card.state);
  const what = [
    card.asked.map((line) => line.words).join(', '),
    card.photos.length > 0
      ? `${card.photos.length} photo${card.photos.length === 1 ? '' : 's'}`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const question =
    card.state === 'needsInfo'
      ? card.messages.toReversed().find((message) => message.isQuestion)
      : null;
  const outcome = card.outcome;
  return (
    <section
      aria-labelledby="req-sum-title"
      className={cn(
        'mt-6 rounded-2xl border border-neutral-6 bg-white p-5 md:p-6',
        disc.needsYou && 'border-l-4 border-l-warning-strong pl-[17px] md:pl-[21px]',
      )}
    >
      <div className="flex items-start gap-3">
        <Disc icon={disc.icon} tone={disc.tone} />
        <div className="min-w-0">
          <h2 id="req-sum-title" className="text-body-2 font-semibold text-neutral-1">
            {card.headingWords}
          </h2>
          {/* A question shows once, as the quote below (P4). */}
          {question?.text ? null : (
            <p className="mt-1 text-body-4 text-neutral-2 [overflow-wrap:anywhere]">
              {card.lineWords}
            </p>
          )}
        </div>
      </div>
      {what ? (
        <p className="mt-3 text-body-5 text-neutral-3 [overflow-wrap:anywhere]">{what}</p>
      ) : null}
      {outcome && outcome.lines.length > 0 ? (
        <p className="mt-3 text-body-4 font-semibold text-neutral-1 tabular-nums">
          Total {outcome.totalWords} ·{' '}
          {outcome.whereWords.charAt(0).toLowerCase() + outcome.whereWords.slice(1)}
        </p>
      ) : null}
      {question?.text ? (
        <blockquote className="mt-3 border-l-2 border-neutral-6 pl-3 text-body-4 text-neutral-1">
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{question.text}</p>
          <footer className="mt-1 text-body-5 text-neutral-3">Foodz support</footer>
        </blockquote>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-3">
        {card.state === 'needsInfo' ? (
          <Button asChild size="touch">
            <Link href={orderPath(orderId, '/help#reply')}>Reply</Link>
          </Button>
        ) : outcome?.credit ? (
          <Button asChild size="touch">
            <Link href="/menu">Order now</Link>
          </Button>
        ) : null}
        <Button asChild variant="outline" size="touch" className="bg-white">
          <Link href={orderPath(orderId, '/help#request')}>See your request</Link>
        </Button>
      </div>
    </section>
  );
}

/** "You asked us to cancel", "You told us it's late" and their answers (design 1.17). */
export function OrderHelpCardView({
  card,
  timeZone,
  headingId,
  headingRef,
  compact = false,
}: {
  card: OrderHelpDTO;
  timeZone: string;
  headingId: string;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  compact?: boolean;
}) {
  const answered = card.state !== 'sent';
  const Icon = !answered
    ? ORDER_HELP_ICONS.sent
    : card.reply
      ? ORDER_HELP_ICONS.answered
      : ORDER_HELP_ICONS.closed;
  const tone = answered && card.reply ? 'bg-tag-3-bg text-tag-3' : 'bg-neutral-7 text-neutral-2';
  const heading = answered
    ? card.headingWords
    : `${card.headingWords} · ${clockOf(card.sentAt, timeZone)}`;
  return (
    <section
      aria-labelledby={headingId}
      className={cn('rounded-2xl border border-neutral-6 bg-white p-5 md:p-6', compact && 'mt-6')}
    >
      <div className="flex items-start gap-3">
        <Disc icon={Icon} tone={tone} />
        <div className="min-w-0">
          <h2
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className={cn(
              'text-neutral-1 focus:outline-none',
              compact ? 'text-body-2 font-semibold' : 'font-heading text-title-2 leading-tight',
            )}
          >
            {heading}
          </h2>
          <p className="mt-1 text-body-4 whitespace-pre-wrap text-neutral-2 [overflow-wrap:anywhere]">
            {card.lineWords}
          </p>
          {card.reply && card.reply.text !== card.lineWords ? (
            <blockquote className="mt-3 border-l-2 border-neutral-6 pl-3 text-body-4 text-neutral-1">
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{card.reply.text}</p>
              <footer className="mt-1 text-body-5 text-neutral-3">
                Foodz support · {clockOf(card.reply.at, timeZone)}
              </footer>
            </blockquote>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** "Report sent" / "Reviewed" (design 1.16). */
export function CourierReportCardView({
  report,
  context,
  headingRef,
  askRefundHref,
}: {
  report: CourierReportDTO;
  context: CardContext;
  headingRef: RefObject<HTMLHeadingElement | null>;
  askRefundHref: Route | null;
}) {
  const reviewed = report.state === 'reviewed';
  return (
    <section
      id="report"
      aria-labelledby="report-title"
      className="scroll-mt-6 rounded-2xl border border-neutral-6 bg-white p-5 md:p-6"
    >
      <div className="flex items-start gap-3">
        <Disc icon={Flag} tone="bg-neutral-7 text-neutral-2" />
        <div className="min-w-0">
          <h2
            id="report-title"
            ref={headingRef}
            tabIndex={-1}
            className="font-heading text-title-2 leading-tight text-neutral-1 focus:outline-none"
          >
            {reviewed ? 'Reviewed' : 'Report sent'}
          </h2>
          <p className="mt-1 text-body-4 text-neutral-2">
            {reviewed
              ? "We've looked into your report and taken it into account. We don't share what happens to a courier's account."
              : 'Thanks for telling us.'}
          </p>
        </div>
      </div>
      <div className="mt-4 text-body-4 text-neutral-1">
        <p className="font-medium">{report.categoryWords}</p>
        {report.text ? (
          <p className="mt-2 border-l-2 border-neutral-6 pl-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {report.text}
          </p>
        ) : null}
        <PhotoButtons
          photos={report.photos}
          size="size-16"
          context={context}
          total={report.photos.length}
        />
      </div>
      {askRefundHref ? (
        <Button asChild variant="outline" size="touch" className="mt-4 bg-white">
          <Link href={askRefundHref}>Ask for a refund too</Link>
        </Button>
      ) : null}
    </section>
  );
}
