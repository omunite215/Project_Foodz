'use client';

import {
  CalendarClock,
  CircleAlert,
  CircleCheck,
  CircleX,
  EyeOff,
  Hourglass,
  Info,
  Link2,
  ShieldBan,
  ShieldCheck,
  Undo2,
} from 'lucide-react';
import Link from 'next/link';
import { type RefObject, useEffect, useId, useRef } from 'react';
import type { BanEffectLine, BanPanel as BanPanelData } from '@/server/modules/users/schema';
import { BLOCKED_BUTTON_CLASS } from '@/components/forms/submit-button';
import { Button } from '@/components/ui/button';
import { announce } from '@/lib/announce';
import {
  plannedOrder,
  READ_ONLY_DEMO,
  UNDO_OVER,
  undoLeft,
  undoStripText,
} from '@/lib/admin/users-text';
import { caseHref, orderHref } from '@/lib/admin/users-url';
import { useMotion } from '@/lib/motion';
import { cn } from '@/lib/utils';
import type { AccountDialogKind } from './dialogs/account-dialogs';

/*
 * The ban panel, the undo strip and "What the ban did" (F11 design 2.3, 2.4, A87.5, A89, A93):
 * white with a red edge (amber while waiting for a delivery), its facts and actions inside, and
 * every planned effect from the first paint, turning done or failed. Countdowns are words that
 * change every 30 s; they're never announced.
 */

const HIDDEN = 'Hidden for demo staff';

function EffectIcon({ state }: { state: BanEffectLine['state'] }) {
  if (state === 'done') {
    return (
      <>
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-brand-strong" aria-hidden />
        <span className="sr-only">Done: </span>
      </>
    );
  }
  if (state === 'failed') {
    return (
      <>
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        <span className="sr-only">Failed: </span>
      </>
    );
  }
  return (
    <>
      <Hourglass className="mt-0.5 size-4 shrink-0 text-neutral-3" aria-hidden />
      <span className="sr-only">In progress: </span>
    </>
  );
}

/** "What the ban did": every line from the server; a failure is announced once (A89.2). */
export function BanEffectsList({
  effects,
  waiting,
  lastUpdated,
}: {
  effects: readonly BanEffectLine[];
  waiting: string[] | null;
  lastUpdated: string | null;
}) {
  const announced = useRef(new Set<string>());
  const first = useRef(true);
  useEffect(() => {
    for (const effect of effects) {
      if (effect.state !== 'failed' || announced.current.has(effect.id)) continue;
      announced.current.add(effect.id);
      // Failures already there on the first paint are read with the page, not announced.
      if (!first.current) announce(effect.words);
    }
    first.current = false;
  }, [effects]);
  return (
    <div>
      <h3 className="text-body-4 font-semibold text-neutral-1">
        {waiting ? 'What happens now' : 'What the ban did'}
      </h3>
      <ol className="mt-2 divide-y divide-neutral-6">
        {waiting
          ? waiting.map((line, index) => (
              <li key={line} className="flex items-start gap-3 py-2.5 text-body-5 text-neutral-1">
                <EffectIcon state={index < waiting.length - 1 ? 'done' : 'pending'} />
                <span className="flex-1 [overflow-wrap:anywhere]">{line}</span>
              </li>
            ))
          : plannedOrder(effects).map((effect) => (
              <li
                key={effect.id}
                className="flex items-start gap-3 py-2.5 text-body-5 text-neutral-1"
              >
                <EffectIcon state={effect.state} />
                <span className="flex-1 [overflow-wrap:anywhere]">
                  {effect.words}
                  {effect.link ? (
                    <>
                      {' '}
                      <a
                        href={effect.link.href}
                        className="inline-flex min-h-6 items-center font-medium text-brand-strong underline underline-offset-4"
                      >
                        {effect.link.words}
                      </a>
                    </>
                  ) : null}
                </span>
                {effect.at ? (
                  <span className="shrink-0 text-neutral-3 tabular-nums">{effect.at}</span>
                ) : null}
              </li>
            ))}
      </ol>
      {lastUpdated ? (
        <p className="mt-2 text-caption text-neutral-3">Last updated {lastUpdated}</p>
      ) : null}
    </div>
  );
}

/** A reason or note in its grey box, kept as typed (escaped, wrapping). */
function TextBox({ text }: { text: string }) {
  return (
    <dd className="mt-1 rounded-lg bg-neutral-7 p-3 text-body-4 whitespace-pre-wrap text-neutral-1 [overflow-wrap:anywhere]">
      {text}
    </dd>
  );
}

export function BanPanel({
  ban,
  firstName,
  readOnly,
  canLift,
  canChange,
  canCancel,
  headingRef,
  appeared,
  offline,
  lastUpdated,
  onOpen,
}: {
  ban: BanPanelData;
  firstName: string;
  readOnly: boolean;
  canLift: boolean;
  canChange: boolean;
  canCancel: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** True when the panel appears after a ban on this page (not on first paint). */
  appeared: boolean;
  offline: boolean;
  lastUpdated: string | null;
  onOpen: (kind: AccountDialogKind, opener: HTMLElement | null) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const reasonId = useId();
  const waiting = ban.kind === 'pending';
  useMotion(
    (motion) => {
      if (!ref.current || !appeared) return;
      motion.from(ref.current, {
        y: 8,
        opacity: 0,
        duration: motion.reduced ? 0.12 : 0.2,
        ease: 'power2.out',
      });
    },
    { scope: ref, dependencies: [appeared] },
  );

  const buttons: {
    kind: AccountDialogKind;
    label: string;
    icon: typeof ShieldCheck;
    primary: boolean;
  }[] = [];
  if (!waiting && canLift)
    buttons.push({ kind: 'lift', label: 'Lift ban', icon: ShieldCheck, primary: true });
  if (!waiting && canChange)
    buttons.push({
      kind: 'change',
      label: 'Change end date or reason',
      icon: CalendarClock,
      primary: false,
    });
  if (waiting && canCancel)
    buttons.push({ kind: 'cancelPending', label: 'Cancel the ban', icon: CircleX, primary: false });
  const blockedReason = readOnly ? READ_ONLY_DEMO : offline ? "You're offline." : null;

  return (
    <section
      ref={ref}
      aria-labelledby="ban-title"
      className={cn(
        'mt-6 rounded-2xl border border-l-4 border-neutral-6 bg-white p-5 md:p-6',
        waiting ? 'border-l-warning-strong' : 'border-l-destructive',
      )}
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className={cn(
            'flex size-10 shrink-0 items-center justify-center rounded-full',
            waiting ? 'bg-tag-6-bg' : 'bg-tag-4-bg',
          )}
        >
          {waiting ? (
            <Hourglass className="size-5 text-warning-strong" />
          ) : (
            <ShieldBan className="size-5 text-destructive" />
          )}
        </span>
        <h2
          ref={headingRef}
          id="ban-title"
          tabIndex={-1}
          className="pt-1.5 text-body-2 font-semibold text-neutral-1 outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid"
        >
          {waiting && ban.pending ? `Ban starts after order ${ban.pending.number}` : 'Banned'}
        </h2>
      </div>
      <div className="mt-4 space-y-5 xl:grid xl:grid-cols-2 xl:gap-8 xl:space-y-0">
        <div>
          <div className="space-y-2 text-body-4 text-neutral-1">
            <p>{ban.sinceWords}</p>
            {waiting && ban.pending ? (
              <>
                <p>
                  {firstName} finishes order {ban.pending.number} first. {firstName} gets no new
                  offers and can&apos;t go online again.
                </p>
                <p>
                  The ban starts when order {ban.pending.number} is delivered or cancelled, or at{' '}
                  {ban.pending.capWords} at the latest.
                </p>
                <p>
                  <Link
                    href={orderHref(ban.pending.orderId)}
                    className="inline-flex min-h-11 items-center font-medium text-brand-strong underline underline-offset-4"
                  >
                    Order {ban.pending.number}
                  </Link>
                </p>
              </>
            ) : ban.backfilled ? null : (
              <p>{ban.endsWords}</p>
            )}
          </div>
          <dl className="mt-3 space-y-3">
            <div>
              <dt className="text-body-5 font-medium text-neutral-3">Reason {firstName} sees</dt>
              {ban.hidden ? (
                <dd className="mt-1 text-body-5 text-neutral-3">{HIDDEN}</dd>
              ) : ban.reason ? (
                <TextBox text={ban.reason} />
              ) : (
                <dd className="mt-1 text-body-5 text-neutral-3">
                  No reason given. {firstName} sees only the dates.
                </dd>
              )}
            </div>
            {ban.hidden || ban.note ? (
              <div>
                <dt className="flex flex-wrap items-center gap-2 text-body-5 font-medium text-neutral-3">
                  Note for staff
                  <span className="inline-flex h-6 items-center gap-1 rounded-md bg-neutral-7 px-2 text-caption font-medium text-neutral-1">
                    <EyeOff className="size-3 text-neutral-3" aria-hidden />
                    Only staff see this
                  </span>
                </dt>
                {ban.hidden ? (
                  <dd className="mt-1 text-body-5 text-neutral-3">{HIDDEN}</dd>
                ) : (
                  <TextBox text={ban.note ?? ''} />
                )}
              </div>
            ) : null}
          </dl>
          {ban.source && !ban.hidden ? (
            <p className="mt-3 flex items-center gap-2 text-body-4">
              <Link2 className="size-4 text-neutral-3" aria-hidden />
              <Link
                href={caseHref(ban.source.caseId)}
                className="inline-flex min-h-11 items-center font-medium text-brand-strong underline underline-offset-4"
              >
                From case {ban.source.number}
              </Link>
            </p>
          ) : null}
          {waiting ? null : <p className="mt-3 text-body-5 text-neutral-3">{ban.attempts.words}</p>}
          {buttons.length > 0 ? (
            <div className="mt-5 flex flex-col gap-2 md:flex-row md:flex-wrap">
              {buttons.map((button) => (
                <Button
                  key={button.kind}
                  type="button"
                  size="kitchen"
                  variant={button.primary ? 'default' : 'outline'}
                  aria-disabled={blockedReason ? true : undefined}
                  aria-describedby={blockedReason ? reasonId : undefined}
                  className={cn(
                    'w-full md:w-auto',
                    !button.primary && 'bg-white',
                    blockedReason && BLOCKED_BUTTON_CLASS,
                  )}
                  onClick={(event) => {
                    if (blockedReason) announce(blockedReason);
                    else onOpen(button.kind, event.currentTarget);
                  }}
                >
                  <button.icon className="size-5" aria-hidden />
                  {button.label}
                </Button>
              ))}
            </div>
          ) : null}
          {blockedReason && buttons.length > 0 ? (
            <p id={reasonId} className="mt-2 text-body-5 text-neutral-3">
              {blockedReason}
            </p>
          ) : null}
          {ban.lines.map((line) => (
            <p key={line} className="mt-3 flex items-start gap-2 text-body-5 text-neutral-3">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              {line}
            </p>
          ))}
        </div>
        {ban.backfilled || (!waiting && ban.effects.length === 0) ? null : (
          <BanEffectsList
            effects={ban.effects}
            waiting={waiting ? (ban.pending?.lines ?? []) : null}
            lastUpdated={lastUpdated}
          />
        )}
      </div>
    </section>
  );
}

/**
 * The undo strip (A93.1): only for whoever banned, for the whole window, with the time left in
 * words. When the window closes it leaves; focus inside it moves to the panel's heading.
 */
export function UndoStrip({
  ban,
  firstName,
  nowMs,
  headingRef,
  onUndo,
}: {
  ban: BanPanelData;
  firstName: string;
  nowMs: number;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onUndo: (opener: HTMLElement) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const until = ban.undo?.until ?? null;
  const left = until ? undoLeft(until, nowMs) : null;
  const shown = left !== null;
  const wasShown = useRef(shown);
  useEffect(() => {
    if (wasShown.current && !shown) {
      if (
        ref.current?.contains(document.activeElement) ||
        document.activeElement === document.body
      ) {
        headingRef.current?.focus();
        announce(UNDO_OVER);
      }
    }
    wasShown.current = shown;
  }, [shown, headingRef]);
  if (!until || !left) return null;
  // The window is 10 minutes from the ban; the panel names the start for active bans.
  const since = ban.startsAt ?? new Date(Date.parse(until) - 10 * 60_000).toISOString();
  return (
    <div
      ref={ref}
      className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tag-3-bg px-4 py-3"
    >
      <p className="flex items-center gap-2 text-body-4 text-neutral-1">
        <Undo2 className="size-4 shrink-0 text-tag-3" aria-hidden />
        {undoStripText(ban.kind === 'pending', firstName, since, nowMs)}
      </p>
      <Button
        type="button"
        variant="outline"
        size="kitchen"
        className="bg-white"
        onClick={(event) => onUndo(event.currentTarget)}
      >
        Undo ban · {left.words}
      </Button>
    </div>
  );
}
