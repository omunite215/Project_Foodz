'use client';

import {
  Ban,
  CircleCheck,
  Eye,
  Hand,
  Inbox,
  Mail,
  Phone,
  ReceiptText,
  RotateCcw,
  Send,
  StickyNote,
  Undo2,
  UserRoundMinus,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  addNoteAction,
  closeMessageAction,
  messageViewAction,
  notSpamMessageAction,
  releaseMessageAction,
  reopenMessageAction,
  replyMessageAction,
  retryReplyAction,
  spamMessageAction,
  takeMessageAction,
  undoReplyAction,
} from '@/server/modules/contact/actions';
import type { ConversationEntry, MessageView } from '@/server/modules/contact/schema';
import { BackLink } from '@/components/account/back-link';
import { AdminPage } from '@/components/admin/admin-page';
import { showBoardNotice } from '@/components/admin/board-notices';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton } from '@/components/forms/submit-button';
import { DueBlock } from '@/components/support/staff/queue/due-block';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { type ActionOutcome, callAction } from '@/lib/action-result';
import { TOPIC_LABELS } from '@/lib/contact-topics';
import { counterWords } from '@/lib/help-text';
import { announce } from '@/lib/announce';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { CHIP, DemoChip, MessageStatusChip, staffWhen, TopicChip } from './chips';

/*
 * One message (F14 design 3): the header with the sender and the holder line, the action bar,
 * the conversation with its replies and staff notes, the composer and the history. Every step
 * sends the version it saw; a refusal says who changed what and the page reads it again.
 * A reply waits out a short window where it can be undone, then goes by email.
 */

const CARD = 'rounded-2xl border border-neutral-6 bg-white p-5 md:p-6';
const PLAIN = 'whitespace-pre-wrap [overflow-wrap:anywhere]';
const REPLY_MAX = 2000;
const NOTE_MAX = 500;

type Step = 'take' | 'take-over' | 'release' | 'close' | 'reopen' | 'spam' | 'not-spam';

const newKey = () => crypto.randomUUID();

/** The seconds left of an undo window, ticking each second while one is open. */
function useSecondsLeft(until: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  if (!until) return 0;
  return Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));
}

export function MessagePage({ initial }: { initial: MessageView }) {
  // The server's render is the first view, and every fresh render replaces it.
  const [shown, setShown] = useState({ from: initial, view: initial });
  if (shown.from !== initial) setShown({ from: initial, view: initial });
  const view = shown.view;
  const setView = (next: MessageView) => setShown((current) => ({ ...current, view: next }));
  const online = useOnline();
  const [race, setRace] = useState<string | null>(null);
  const [busy, setBusy] = useState<Step | null>(null);
  const [dialog, setDialog] = useState<'close' | 'spam' | null>(null);
  const raceRef = useRef<HTMLDivElement>(null);

  const reload = async () => {
    const outcome = await callAction(() => messageViewAction({ messageId: view.id }));
    if (outcome.ok) setView(outcome.data);
  };

  // A refusal is worded by the server; the page shows it and reads the message again.
  const settle = async (outcome: ActionOutcome<{ view: MessageView; notice: string }>) => {
    if (outcome.ok) {
      setRace(null);
      setView(outcome.data.view);
      showBoardNotice(outcome.data.notice);
      return true;
    }
    setRace(outcome.error.message);
    announce(outcome.error.message);
    requestAnimationFrame(() => raceRef.current?.focus());
    await reload();
    return false;
  };

  const run = async (step: Step, extra?: { outcome?: 'answered' | 'no-answer-needed' }) => {
    if (busy || view.readOnly) return false;
    if (!online) {
      announce("You're offline.");
      return false;
    }
    setBusy(step);
    const base = { messageId: view.id, expectedVersion: view.version };
    const outcome = await callAction(() => {
      switch (step) {
        case 'take':
          return takeMessageAction({ ...base, takeOver: false });
        case 'take-over':
          return takeMessageAction({ ...base, takeOver: true });
        case 'release':
          return releaseMessageAction(base);
        case 'close':
          return closeMessageAction({ ...base, outcome: extra?.outcome ?? 'answered' });
        case 'reopen':
          return reopenMessageAction(base);
        case 'spam':
          return spamMessageAction(base);
        case 'not-spam':
        default:
          return notSpamMessageAction(base);
      }
    });
    setBusy(null);
    return settle(outcome);
  };

  const can = view.can;
  const stepButton = (
    step: Step,
    label: string,
    Icon: typeof Hand,
    variant: 'default' | 'outline' = 'outline',
    onPress?: () => void,
  ) => (
    <SubmitButton
      key={step}
      type="button"
      variant={variant}
      className={cn(variant === 'outline' && 'bg-white')}
      pending={busy === step}
      pendingLabel="Saving…"
      blocked={!online || (busy !== null && busy !== step)}
      onClick={() => (onPress ? onPress() : void run(step))}
    >
      <Icon className="size-4" aria-hidden />
      {label}
    </SubmitButton>
  );

  const bar = [
    can.take ? stepButton('take', 'Take', Hand, 'default') : null,
    can.takeOver ? stepButton('take-over', 'Take over', Hand) : null,
    can.release ? stepButton('release', 'Release', UserRoundMinus) : null,
    can.close
      ? stepButton('close', 'Close', CircleCheck, 'outline', () => setDialog('close'))
      : null,
    can.reopen ? stepButton('reopen', 'Reopen', RotateCcw, 'default') : null,
    can.spam ? stepButton('spam', 'Spam', Ban, 'outline', () => setDialog('spam')) : null,
    can.notSpam ? stepButton('not-spam', 'Not spam', Inbox, 'default') : null,
  ].filter(Boolean);

  const holder = view.holder;
  return (
    <AdminPage title={`Message ${view.number}`}>
      <div className="px-4 pt-4 pb-10 lg:px-6">
        <BackLink href="/admin/messages">Messages</BackLink>
        <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0 space-y-6">
            <header className={CARD}>
              <div className="flex flex-wrap items-center gap-2">
                <TopicChip topic={view.topic} urgent={view.urgent} />
                <MessageStatusChip status={view.status} words={view.statusWords} />
                {view.sender.demo ? <DemoChip /> : null}
              </div>
              <h1 className="mt-3 font-heading text-title-2 text-neutral-1">
                Message {view.number}
              </h1>
              <p className="mt-1 text-body-4 text-neutral-2">
                {TOPIC_LABELS[view.topic]} · from {view.sender.name} · {staffWhen(view.receivedAt)}
              </p>
              {view.status === 'CLOSED' || view.status === 'SPAM' ? (
                <p className="mt-4 text-body-5 text-neutral-3">{view.due.words}</p>
              ) : (
                <DueBlock due={view.due} className="mt-4" />
              )}
              <p className="mt-4 text-body-5 text-neutral-2">
                {holder
                  ? holder.mine
                    ? "You're working on this message."
                    : `${holder.name} is working on this message.`
                  : 'Nobody is working on this message yet.'}
              </p>
              {view.readOnly ? (
                <FormAlert variant="info" icon={Eye} className="mt-4">
                  Read-only in the demo
                </FormAlert>
              ) : bar.length > 0 ? (
                <div className="mt-5 flex flex-wrap gap-3 border-t border-neutral-6 pt-5">
                  {bar}
                </div>
              ) : null}
              {!online && bar.length > 0 ? (
                <p className="mt-3 text-body-5 text-neutral-3">You&apos;re offline.</p>
              ) : null}
            </header>

            {race ? (
              <div ref={raceRef} tabIndex={-1} className="focus-visible:outline-none">
                <FormAlert variant="error">{race}</FormAlert>
              </div>
            ) : null}

            <Conversation view={view} onSettle={settle} onReload={reload} />
            {can.reply ? (
              <Composer view={view} onSent={setView} onRace={settle} />
            ) : view.status === 'NEW' || view.status === 'OPEN' || view.status === 'WAITING' ? (
              <p className="text-body-5 text-neutral-3">
                {view.sender.demo
                  ? 'Messages from the demo account get no email replies.'
                  : holder && !holder.mine
                    ? `Take over from ${holder.name} to reply.`
                    : null}
              </p>
            ) : null}
            {can.note ? <NoteForm view={view} onAdded={setView} /> : null}
          </div>

          <aside className="min-w-0 space-y-6" aria-label="Sender and history">
            <section aria-labelledby="sender-heading" className={CARD}>
              <h2 id="sender-heading" className="text-body-3 font-semibold text-neutral-1">
                Sender
              </h2>
              <dl className="mt-3 space-y-3 text-body-4">
                <div>
                  <dt className="sr-only">Name</dt>
                  <dd className="font-medium text-neutral-1">{view.sender.name}</dd>
                  <dd className="text-body-5 text-neutral-3">
                    {view.sender.signedIn ? 'Signed in when they wrote' : 'Not signed in'}
                  </dd>
                </div>
                <div className="flex items-start gap-2">
                  <dt>
                    <Mail className="mt-0.5 size-4 text-neutral-3" aria-hidden />
                    <span className="sr-only">Email</span>
                  </dt>
                  <dd className="min-w-0 [overflow-wrap:anywhere] text-neutral-1">
                    {view.sender.email}
                  </dd>
                </div>
                {view.sender.phone ? (
                  <div className="flex items-start gap-2">
                    <dt>
                      <Phone className="mt-0.5 size-4 text-neutral-3" aria-hidden />
                      <span className="sr-only">Phone</span>
                    </dt>
                    <dd className="text-neutral-1 tabular-nums">{view.sender.phone}</dd>
                  </div>
                ) : null}
                {view.sender.orderRef ? (
                  <div className="flex items-start gap-2">
                    <dt>
                      <ReceiptText className="mt-0.5 size-4 text-neutral-3" aria-hidden />
                      <span className="sr-only">Order number</span>
                    </dt>
                    <dd className="text-neutral-1 tabular-nums">Order {view.sender.orderRef}</dd>
                  </div>
                ) : null}
              </dl>
            </section>
            <section aria-labelledby="history-heading" className={CARD}>
              <h2 id="history-heading" className="text-body-3 font-semibold text-neutral-1">
                History
              </h2>
              {view.history.length === 0 ? (
                <p className="mt-2 text-body-5 text-neutral-3">Nothing recorded yet.</p>
              ) : (
                <ol className="mt-3 space-y-2">
                  {view.history.map((line) => (
                    <li key={line.id} className="text-body-5 text-neutral-2">
                      <span className="text-neutral-3 tabular-nums">{staffWhen(line.at)}</span>
                      {' · '}
                      {line.words}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </aside>
        </div>
      </div>

      <CloseDialog
        open={dialog === 'close'}
        onOpenChange={(open) => setDialog(open ? 'close' : null)}
        onClose={async (outcome) => {
          setDialog(null);
          await run('close', { outcome });
        }}
      />
      <AlertDialog
        open={dialog === 'spam'}
        onOpenChange={(open) => setDialog(open ? 'spam' : null)}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Move message {view.number} to Spam?</AlertDialogTitle>
          <AlertDialogDescription>
            It leaves Open and is deleted after 30 days. You can move it back until then.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <Button
              type="button"
              size="touch"
              variant="danger"
              onClick={() => {
                setDialog(null);
                void run('spam');
              }}
            >
              Move to Spam
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}

function CloseDialog({
  open,
  onOpenChange,
  onClose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClose: (outcome: 'answered' | 'no-answer-needed') => Promise<void>;
}) {
  const id = useId();
  const [choice, setChoice] = useState<'answered' | 'no-answer-needed'>('answered');
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogTitle>Close this message?</AlertDialogTitle>
        <AlertDialogDescription>
          The sender gets no email about it. If they write again, it is a new message.
        </AlertDialogDescription>
        <fieldset className="space-y-2">
          <legend className="text-body-4 font-medium text-neutral-1">Why</legend>
          {(
            [
              ['answered', 'Answered'],
              ['no-answer-needed', 'No answer needed'],
            ] as const
          ).map(([value, label]) => (
            <label
              key={value}
              htmlFor={`${id}-${value}`}
              className="flex min-h-11 items-center gap-3 rounded-lg border border-neutral-6 px-3 text-body-4"
            >
              <input
                id={`${id}-${value}`}
                type="radio"
                name={`${id}-outcome`}
                value={value}
                checked={choice === value}
                onChange={() => setChoice(value)}
                className="size-4 accent-brand"
              />
              {label}
            </label>
          ))}
        </fieldset>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it open</AlertDialogCancel>
          <Button type="button" size="touch" onClick={() => void onClose(choice)}>
            Close message
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ReplyStateLine({
  entry,
  onUndo,
  onRetry,
}: {
  entry: Extract<ConversationEntry, { kind: 'reply' }>;
  onUndo: (() => void) | null;
  onRetry: (() => void) | null;
}) {
  const open = entry.state === 'QUEUED' && entry.undoUntil ? entry.undoUntil : null;
  const left = useSecondsLeft(open);
  if (entry.state === 'SENT') {
    return (
      <p className="text-body-5 text-neutral-3">
        Sent by email{entry.sentAt ? ` · ${staffWhen(entry.sentAt)}` : ''}
      </p>
    );
  }
  if (entry.state === 'FAILED') {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-body-5 font-medium text-destructive">
          Not sent. The email couldn&apos;t be delivered.
        </p>
        {onRetry ? (
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            onClick={onRetry}
          >
            <RotateCcw className="size-4" aria-hidden />
            Try again
          </Button>
        ) : null}
      </div>
    );
  }
  if (left > 0 && onUndo) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-body-5 text-neutral-2 tabular-nums">
          Sending in {left} {left === 1 ? 'second' : 'seconds'}
          {entry.after === 'close' ? ', then closing' : ''}
        </p>
        <Button type="button" variant="outline" size="touch" className="bg-white" onClick={onUndo}>
          <Undo2 className="size-4" aria-hidden />
          Undo
        </Button>
      </div>
    );
  }
  return <p className="text-body-5 text-neutral-3">Sending…</p>;
}

function Conversation({
  view,
  onSettle,
  onReload,
}: {
  view: MessageView;
  onSettle: (outcome: ActionOutcome<{ view: MessageView; notice: string }>) => Promise<boolean>;
  onReload: () => Promise<void>;
}) {
  const pending = view.conversation.some(
    (entry) => entry.kind === 'reply' && (entry.state === 'QUEUED' || entry.state === 'SENDING'),
  );
  // While a reply is on its way, read the message again every few seconds to show it sent.
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setInterval(() => void onReload(), 4000);
    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-deps
  }, [pending]);

  const undo = async (replyId: string) => {
    const outcome = await callAction(() => undoReplyAction({ replyId }));
    if (outcome.ok && outcome.data.body) {
      window.dispatchEvent(
        new CustomEvent('foodz:reply-undone', {
          detail: { body: outcome.data.body },
        }),
      );
    }
    await onSettle(outcome);
  };
  const retry = async (replyId: string) => {
    const outcome = await callAction(() =>
      retryReplyAction({ messageId: view.id, expectedVersion: view.version, replyId }),
    );
    await onSettle(outcome);
  };

  return (
    <section aria-labelledby="conversation-heading" className={CARD}>
      <h2 id="conversation-heading" className="text-body-3 font-semibold text-neutral-1">
        Conversation
      </h2>
      <ol className="mt-4 space-y-3">
        {view.conversation.map((entry) => {
          if (entry.kind === 'message') {
            return (
              <li key={entry.id} className="rounded-xl bg-neutral-7 p-4">
                <p className="text-body-5 font-medium text-neutral-2">
                  {entry.name} · {staffWhen(entry.at)}
                </p>
                <p className={cn('mt-2 text-body-4 text-neutral-1', PLAIN)}>{entry.body}</p>
              </li>
            );
          }
          if (entry.kind === 'note') {
            return (
              <li key={entry.id} className="rounded-xl border border-dashed border-neutral-5 p-4">
                <p className="flex flex-wrap items-center gap-2 text-body-5 font-medium text-neutral-2">
                  <span className={cn(CHIP, 'bg-tag-6-bg')}>
                    <StickyNote className="size-3.5 text-neutral-2" aria-hidden />
                    Staff note
                  </span>
                  {entry.mine ? 'You' : entry.staffName} · {staffWhen(entry.at)}
                </p>
                <p className={cn('mt-2 text-body-4 text-neutral-1', PLAIN)}>{entry.body}</p>
              </li>
            );
          }
          const own = entry.mine && !view.readOnly;
          return (
            <li key={entry.id} className="rounded-xl border border-neutral-6 bg-white p-4">
              <p className="text-body-5 font-medium text-neutral-2">
                {entry.mine ? 'You' : entry.staffName} · reply to {view.sender.name} ·{' '}
                {staffWhen(entry.at)}
              </p>
              <p className={cn('mt-2 text-body-4 text-neutral-1', PLAIN)}>{entry.body}</p>
              <div className="mt-3">
                <ReplyStateLine
                  entry={entry}
                  onUndo={own ? () => void undo(entry.id) : null}
                  onRetry={view.can.reply ? () => void retry(entry.id) : null}
                />
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Composer({
  view,
  onSent,
  onRace,
}: {
  view: MessageView;
  onSent: (view: MessageView) => void;
  onRace: (outcome: ActionOutcome<{ view: MessageView; notice: string }>) => Promise<boolean>;
}) {
  const id = useId();
  const online = useOnline();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<'keep' | 'close' | null>(null);
  const key = useRef(newKey());
  const box = useRef<HTMLTextAreaElement>(null);

  // An undone reply's words come back into the box.
  useEffect(() => {
    const onUndone = (event: Event) => {
      const body: unknown =
        event instanceof CustomEvent ? Reflect.get(Object(event.detail), 'body') : null;
      if (typeof body !== 'string') return;
      setText(body);
      requestAnimationFrame(() => box.current?.focus());
    };
    window.addEventListener('foodz:reply-undone', onUndone);
    return () => window.removeEventListener('foodz:reply-undone', onUndone);
  }, []);

  const send = async (after: 'keep' | 'close') => {
    if (sending) return;
    if (text.trim() === '') {
      setError('Write a reply.');
      box.current?.focus();
      return;
    }
    setError(null);
    setSending(after);
    const outcome = await callAction(() =>
      replyMessageAction({
        messageId: view.id,
        expectedVersion: view.version,
        key: key.current,
        body: text,
        after,
      }),
    );
    setSending(null);
    if (outcome.ok) {
      setText('');
      key.current = newKey();
      onSent(outcome.data.view);
      showBoardNotice(outcome.data.notice);
      return;
    }
    if (outcome.error.code === 'INVALID_INPUT') {
      setError(outcome.error.message);
      box.current?.focus();
      return;
    }
    await onRace(outcome);
  };

  const counter = counterWords(Array.from(text).length, REPLY_MAX);
  return (
    <section aria-labelledby={`${id}-heading`} className={CARD}>
      <h2 id={`${id}-heading`} className="text-body-3 font-semibold text-neutral-1">
        Reply to {view.sender.name}
      </h2>
      <form
        noValidate
        className="mt-3 space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          void send('keep');
        }}
      >
        <label htmlFor={`${id}-reply`} className="sr-only">
          Your reply
        </label>
        <textarea
          ref={box}
          id={`${id}-reply`}
          value={text}
          rows={5}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
          onChange={(event) => setText(event.target.value)}
          className="block field-sizing-content max-h-80 min-h-32 w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4"
        />
        <p id={`${id}-hint`} className="text-body-5 text-neutral-3">
          Goes to {view.sender.email} by email, signed with your first name. You can undo for{' '}
          {view.sendDelaySeconds} seconds.
        </p>
        {counter ? (
          <p className="text-right text-caption text-neutral-3 tabular-nums">{counter}</p>
        ) : null}
        {error ? (
          <p id={`${id}-error`} className="text-body-5 font-medium text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3 pt-1">
          <SubmitButton
            pending={sending === 'keep'}
            pendingLabel="Sending…"
            blocked={!online || sending !== null}
          >
            <Send className="size-4" aria-hidden />
            Send
          </SubmitButton>
          <SubmitButton
            type="button"
            variant="outline"
            className="bg-white"
            pending={sending === 'close'}
            pendingLabel="Sending…"
            blocked={!online || sending !== null}
            onClick={() => void send('close')}
          >
            <CircleCheck className="size-4" aria-hidden />
            Send and close
          </SubmitButton>
        </div>
      </form>
    </section>
  );
}

function NoteForm({ view, onAdded }: { view: MessageView; onAdded: (view: MessageView) => void }) {
  const id = useId();
  const online = useOnline();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const key = useRef(newKey());
  const add = async () => {
    if (saving) return;
    if (text.trim() === '') {
      setError('Write a note.');
      return;
    }
    setError(null);
    setSaving(true);
    const outcome = await callAction(() =>
      addNoteAction({ messageId: view.id, key: key.current, body: text }),
    );
    setSaving(false);
    if (outcome.ok) {
      setText('');
      key.current = newKey();
      onAdded(outcome.data.view);
      showBoardNotice(outcome.data.notice);
      return;
    }
    setError(outcome.error.message);
  };
  const counter = counterWords(Array.from(text).length, NOTE_MAX);
  return (
    <section aria-labelledby={`${id}-heading`} className={CARD}>
      <h2 id={`${id}-heading`} className="text-body-3 font-semibold text-neutral-1">
        Add a staff note
      </h2>
      <form
        noValidate
        className="mt-3 space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <label htmlFor={`${id}-note`} className="sr-only">
          Note
        </label>
        <textarea
          id={`${id}-note`}
          value={text}
          rows={2}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
          onChange={(event) => setText(event.target.value)}
          className="block field-sizing-content max-h-40 min-h-16 w-full rounded-lg border border-neutral-4 bg-white px-3 py-2 text-body-4"
        />
        <p id={`${id}-hint`} className="text-body-5 text-neutral-3">
          Only staff see notes. The sender never does.
        </p>
        {counter ? (
          <p className="text-right text-caption text-neutral-3 tabular-nums">{counter}</p>
        ) : null}
        {error ? (
          <p id={`${id}-error`} className="text-body-5 font-medium text-destructive">
            {error}
          </p>
        ) : null}
        <SubmitButton
          variant="outline"
          className="bg-white"
          pending={saving}
          pendingLabel="Saving…"
          blocked={!online}
        >
          <StickyNote className="size-4" aria-hidden />
          Add note
        </SubmitButton>
      </form>
    </section>
  );
}
