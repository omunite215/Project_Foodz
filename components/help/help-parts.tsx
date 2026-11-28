'use client';

import {
  CircleCheck,
  CircleX,
  Clock,
  Flag,
  Hourglass,
  Lock,
  MessageCircleQuestion,
  MessageSquareText,
  PackageX,
  Phone,
  Send,
  ShieldCheck,
  Soup,
  Ticket,
  Truck,
  Undo2,
  UserRoundSearch,
  type LucideIcon,
} from 'lucide-react';
import { type ReactNode, type RefObject, useId } from 'react';
import type { RequestState } from '@/server/modules/support/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton } from '@/components/forms/submit-button';
import { Button } from '@/components/ui/button';
import {
  type FormProblem,
  type HelpRowIcon,
  counterWords,
  summaryHeading,
  uploadingButtonWords,
} from '@/lib/help-text';
import { cn } from '@/lib/utils';

/*
 * Pieces every F10 customer form and card shares (design 1.7 to 1.17): the counted textarea,
 * radio rows, fact and privacy boxes, the error summary, the send button with its photo and
 * offline states, and the card's disc. Customer screens stay light (design 0).
 */

export const ROW_ICONS: Record<HelpRowIcon, LucideIcon> = {
  soup: Soup,
  clock: Clock,
  'package-x': PackageX,
  flag: Flag,
  'circle-x': CircleX,
  phone: Phone,
};

export const LINK_CLASS =
  'inline-flex min-h-11 items-center font-medium text-neutral-1 underline underline-offset-4';

/** The request card's disc per state (design 1.12, 0's pairs): never red on a customer screen. */
export function discOf(state: RequestState): { icon: LucideIcon; tone: string; needsYou: boolean } {
  switch (state) {
    case 'inReview':
      return { icon: UserRoundSearch, tone: 'bg-tag-3-bg text-tag-3', needsYou: false };
    case 'needsInfo':
      return {
        icon: MessageCircleQuestion,
        tone: 'bg-tag-6-bg text-warning-strong',
        needsYou: true,
      };
    case 'refundDelayed':
      return { icon: Clock, tone: 'bg-tag-6-bg text-warning-strong', needsYou: true };
    case 'onHold':
      return { icon: Hourglass, tone: 'bg-neutral-7 text-neutral-3', needsYou: false };
    case 'approvedCard':
    case 'refunded':
    case 'partlyApproved':
      return { icon: CircleCheck, tone: 'bg-brand-soft text-brand-strong', needsYou: false };
    case 'approvedCredit':
    case 'creditInstead':
      return { icon: Ticket, tone: 'bg-brand-soft text-brand-strong', needsYou: false };
    case 'notApproved':
      return { icon: CircleX, tone: 'bg-neutral-7 text-neutral-3', needsYou: false };
    case 'lookedInto':
      return { icon: CircleCheck, tone: 'bg-neutral-7 text-neutral-3', needsYou: false };
    case 'withdrawn':
      return { icon: Undo2, tone: 'bg-neutral-7 text-neutral-3', needsYou: false };
    case 'closedNoReply':
    case 'closedDisputeLost':
      return { icon: Lock, tone: 'bg-neutral-7 text-neutral-3', needsYou: false };
    default:
      return { icon: Send, tone: 'bg-neutral-7 text-neutral-2', needsYou: false };
  }
}

export const ORDER_HELP_ICONS = {
  sent: Send,
  answered: MessageSquareText,
  closed: CircleX,
  moved: Truck,
};

export function Disc({ icon: Icon, tone }: { icon: LucideIcon; tone: string }) {
  return (
    <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-full', tone)}>
      <Icon className="size-5" aria-hidden />
    </span>
  );
}

/** A plain-text textarea with its label, hint, counter from 90% and error (design 1.7). */
export function HelpTextarea({
  id,
  label,
  value,
  onChange,
  max,
  rows = 4,
  required = false,
  hint,
  error,
  inputRef,
  labelClassName = 'text-body-3 font-semibold text-neutral-1',
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  max: number;
  rows?: number;
  required?: boolean;
  hint?: string | null;
  error?: string | null;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  labelClassName?: string;
  disabled?: boolean;
}) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const counter = counterWords(value.length, max);
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={cn('block', labelClassName)}>
        {label}
      </label>
      <textarea
        ref={inputRef}
        id={id}
        value={value}
        rows={rows}
        maxLength={max}
        disabled={disabled}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined
        }
        onChange={(event) => onChange(event.target.value)}
        className="mt-2 field-sizing-content block max-h-60 min-h-24 w-full rounded-lg border border-neutral-4 bg-white px-3 py-2.5 text-body-4 text-neutral-1 aria-invalid:border-destructive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
      />
      {hint ? (
        <p id={hintId} className="mt-1 text-body-5 text-neutral-3">
          {hint}
        </p>
      ) : null}
      {counter ? (
        <p className="mt-1 text-right text-caption text-neutral-3 tabular-nums">{counter}</p>
      ) : null}
      {error ? (
        <p id={errorId} className="mt-1 text-body-5 font-medium text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Radio rows (design 1.11, 1.16, 1.17): 48 px, the checked one outlined in brand. */
export function RadioRows<T extends string>({
  id,
  name,
  legend,
  choices,
  value,
  onChange,
  error,
  firstRef,
}: {
  id: string;
  name: string;
  legend: string;
  choices: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
  error?: string | null;
  firstRef?: RefObject<HTMLInputElement | null>;
}) {
  const errorId = `${id}-error`;
  return (
    <fieldset
      id={id}
      tabIndex={-1}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? errorId : undefined}
      className="min-w-0 focus:outline-none"
    >
      <legend className="text-body-3 font-semibold text-neutral-1">{legend}</legend>
      <div className="mt-3 space-y-2">
        {choices.map((choice, index) => (
          <label
            key={choice.value}
            className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-neutral-6 bg-white px-4 text-body-4 text-neutral-1 has-[:checked]:border-2 has-[:checked]:border-brand-strong has-[:checked]:bg-brand-soft has-[:checked]:px-[15px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid"
          >
            <input
              ref={index === 0 ? firstRef : undefined}
              type="radio"
              name={name}
              value={choice.value}
              checked={value === choice.value}
              onChange={() => onChange(choice.value)}
              className="size-5 shrink-0 accent-brand-strong"
            />
            {choice.label}
          </label>
        ))}
      </div>
      {error ? (
        <p id={errorId} className="mt-2 text-body-5 font-medium text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

/** A grey fact box (design 1.11): "Delivered at 8:12 pm, 38 minutes after…". */
export function FactBox({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="mt-6 flex gap-3 rounded-xl bg-neutral-7 p-4 text-body-4 text-neutral-1">
      <Icon className="size-5 shrink-0 text-neutral-3" aria-hidden />
      <p>{children}</p>
    </div>
  );
}

/** "Who reads this" (design 1.16): what the courier will and won't hear. */
export function PrivacyBox({ children }: { children: ReactNode }) {
  return (
    <div className="mt-6 flex gap-3 rounded-xl bg-tag-3-bg p-4 text-body-4 text-neutral-1">
      <ShieldCheck className="size-5 shrink-0 text-tag-3" aria-hidden />
      <p>{children}</p>
    </div>
  );
}

/** The error summary at the top of a form (design 1.10): takes focus; each link focuses its field. */
export function ErrorSummary({
  problems,
  summaryRef,
}: {
  problems: readonly FormProblem[];
  summaryRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div ref={summaryRef} tabIndex={-1} className="mt-6 focus:outline-none">
      {problems.length > 0 ? (
        <FormAlert variant="error">
          <p className="font-semibold">{summaryHeading(problems.length)}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {problems.map((problem) => (
              <li key={`${problem.fieldId}-${problem.message}`}>
                <a
                  href={`#${problem.fieldId}`}
                  className="underline underline-offset-4"
                  onClick={(event) => {
                    event.preventDefault();
                    const field = document.getElementById(problem.fieldId);
                    const target =
                      field instanceof HTMLFieldSetElement
                        ? (field.querySelector<HTMLInputElement>('input:checked, input') ?? field)
                        : field;
                    target?.focus();
                  }}
                >
                  {problem.message}
                </a>
              </li>
            ))}
          </ul>
        </FormAlert>
      ) : null}
    </div>
  );
}

/** "Send request" with its photo, offline and pending states (design 1.10). */
export function SendRow({
  label,
  pending,
  online,
  photos,
  onSendWithout,
  failure,
  failureRef,
}: {
  label: string;
  pending: boolean;
  online: boolean;
  photos: { pending: number; sendable: number } | null;
  onSendWithout?: () => void;
  failure: string | null;
  failureRef?: RefObject<HTMLDivElement | null>;
}) {
  const offlineId = useId();
  const waiting = photos !== null && photos.pending > 0;
  return (
    <div className="mt-6">
      <div ref={failureRef} tabIndex={-1} className="focus:outline-none">
        {failure ? (
          <FormAlert variant="error" className="mb-4">
            {failure}
          </FormAlert>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 md:flex-row lg:flex-col">
        <SubmitButton
          size="touch"
          className="w-full md:w-auto lg:w-full"
          pending={pending || waiting}
          pendingLabel={
            waiting && photos ? uploadingButtonWords(photos.pending, photos.sendable) : 'Sending…'
          }
          blocked={!online}
          aria-describedby={online ? undefined : offlineId}
        >
          {label}
        </SubmitButton>
        {waiting && onSendWithout ? (
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="w-full bg-white md:w-auto lg:w-full"
            onClick={onSendWithout}
          >
            Send without photos
          </Button>
        ) : null}
      </div>
      {online ? null : (
        <p id={offlineId} className="mt-2 text-body-5 text-neutral-3">
          You&apos;re offline.
        </p>
      )}
    </div>
  );
}

/** Dana's one line in place of the note and photo fields (design 1.22). */
export function DemoLine() {
  return (
    <p className="mt-8 flex gap-2 text-body-5 text-neutral-3">
      <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
      Notes and photos are turned off in the demo.
    </p>
  );
}
