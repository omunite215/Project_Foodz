'use client';

import {
  Banknote,
  Bike,
  CalendarClock,
  ClipboardList,
  Info,
  LifeBuoy,
  LogOut,
  type LucideIcon,
  Mail,
  MonitorSmartphone,
  PackageX,
  PowerOff,
  Star,
  Ticket,
  Undo2,
  UserCog,
  Wallet,
} from 'lucide-react';
import { type ReactNode, useId, useRef } from 'react';
import {
  type BanDuration,
  type BanPreview,
  USERS_FIELD_ERRORS,
} from '@/server/modules/users/schema';
import { StaffNoteField } from '@/components/board/dialogs/dialog-fields';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import {
  BAN_DURATION_LABELS,
  type DurationChoice,
  durationPreviewText,
  storeTimeToInstant,
  withPreset,
} from '@/lib/admin/users-text';
import { useMotion } from '@/lib/motion';
import { cn } from '@/lib/utils';

/*
 * The ban's fields and its "What will happen" (F11 design 3.2, 3.2.1 to 3.2.3), shared by the
 * Ban dialog and F10's decide dialog when "Ban Diego" is chosen (3.3, D12). Every preview line's
 * words are the server's; the dialog only picks between the variants it was sent.
 */

const MAX = 500;

export interface BanFormState {
  reason: string;
  note: string;
  duration: DurationChoice;
  untilDate: string;
  untilTime: string;
  choices: Record<string, 'cancel' | 'finish'>;
  finishNotes: Record<string, string>;
  /** U8: a courier carrying food is banned after this delivery unless staff choose "Now". */
  startAfterDelivery: boolean;
}

export const initialBanForm = (defaults: { reason?: string | null; note?: string | null } = {}) =>
  ({
    reason: defaults.reason ?? '',
    note: defaults.note ?? '',
    duration: 'none',
    untilDate: '',
    untilTime: '',
    choices: {},
    finishNotes: {},
    startAfterDelivery: true,
  }) satisfies BanFormState;

export type BanErrors = Record<string, string>;

const finishKey = (orderId: string) => `finish-${orderId}`;

export function durationOf(state: BanFormState): BanDuration {
  if (state.duration === 'none') return { kind: 'none' };
  if (state.duration === 'until') {
    return { kind: 'until', date: state.untilDate, time: state.untilTime };
  }
  const hours = state.duration === '24' ? 24 : state.duration === '168' ? 168 : 720;
  return { kind: 'for', hours };
}

/** The ban's own errors, in field order (design 3.2.4); the server checks everything again. */
export function validateBan(
  state: BanFormState,
  preview: BanPreview | undefined,
  timeZone: string,
): BanErrors {
  const errors: BanErrors = {};
  if (state.reason.trim().length > MAX) errors.reason = USERS_FIELD_ERRORS.reasonLong;
  if (state.note.trim().length > MAX) errors.note = USERS_FIELD_ERRORS.noteLong;
  if (state.duration === 'until') {
    if (!state.untilDate) errors.untilDate = 'Enter a date.';
    if (!state.untilTime) errors.untilTime = 'Enter a time.';
    if (state.untilDate && state.untilTime) {
      const at = storeTimeToInstant(state.untilDate, state.untilTime, timeZone);
      if (preview && at) {
        if (at.getTime() < Date.parse(preview.limits.minEndsAt))
          errors.untilTime = USERS_FIELD_ERRORS.endSoon;
        else if (at.getTime() > Date.parse(preview.limits.maxEndsAt))
          errors.untilDate = USERS_FIELD_ERRORS.endFar;
      }
    }
  }
  for (const order of preview?.orders ?? []) {
    const choice = state.choices[order.orderId] ?? 'cancel';
    if (choice === 'finish' && !(state.finishNotes[order.orderId] ?? '').trim()) {
      errors[finishKey(order.orderId)] = USERS_FIELD_ERRORS.finishNote(order.number);
    }
    if ((state.finishNotes[order.orderId] ?? '').trim().length > MAX) {
      errors[finishKey(order.orderId)] = USERS_FIELD_ERRORS.noteLong;
    }
  }
  return errors;
}

/** The server's field errors on the ban, keyed as the fields here are. */
export function banErrorsFrom(fieldErrors: Record<string, string[]> | undefined): BanErrors {
  const errors: BanErrors = {};
  for (const [field, messages] of Object.entries(fieldErrors ?? {})) {
    const message = messages[0];
    if (!message) continue;
    if (field === 'reason' || field === 'staffNote' || field === 'note') {
      errors[field === 'reason' ? 'reason' : 'note'] = message;
    } else if (field === 'duration') {
      errors.untilTime = message;
    } else if (field.startsWith('orderChoices.')) {
      errors[finishKey(field.slice('orderChoices.'.length))] = message;
    }
  }
  return errors;
}

/** What the ban sends besides the account, key, token and code. */
export function banPayload(state: BanFormState, preview: BanPreview) {
  return {
    ...(state.reason.trim() ? { reason: state.reason } : {}),
    ...(state.note.trim() ? { staffNote: state.note } : {}),
    duration: durationOf(state),
    orderChoices: preview.orders.map((order) => {
      const choice = state.choices[order.orderId] ?? 'cancel';
      const note = state.finishNotes[order.orderId] ?? '';
      return {
        orderId: order.orderId,
        choice,
        ...(choice === 'finish' && note.trim() ? { note } : {}),
      };
    }),
    ...(preview.carrying ? { startAfterDelivery: state.startAfterDelivery } : {}),
    seen: [...preview.orders, ...preview.unpaid].map((order) => ({
      orderId: order.orderId,
      status: order.status,
    })),
  };
}

// ------------------------------------------------------------------ the fields

/** "Reason Mila sees (optional)" with "Start with" (design 3.2). */
export function BanReasonField({
  firstName,
  value,
  error,
  presets,
  hint,
  extra,
  onChange,
}: {
  firstName: string;
  value: string;
  error: string | null;
  presets: BanPreview['presets'];
  hint: string;
  /** "Hana is never told a courier reported this." (3.3). */
  extra?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = error ? `${id}-error` : undefined;
  const length = value.length;
  return (
    <div>
      <label htmlFor={id} className="block text-body-4 font-medium text-neutral-1">
        Reason {firstName} sees (optional)
      </label>
      <div className="mt-2">
        <label htmlFor={`${id}-preset`} className="block text-body-5 text-neutral-2">
          Start with
        </label>
        <select
          id={`${id}-preset`}
          value=""
          onChange={(event) => {
            const preset = presets.find((item) => item.key === event.target.value);
            if (preset) onChange(withPreset(value, preset.words));
          }}
          className="mt-1 h-11 w-full appearance-auto rounded-xl border border-input bg-white px-3 text-body-4 text-neutral-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid md:w-auto"
        >
          <option value="">Choose a reason…</option>
          {presets.map((preset) => (
            <option key={preset.key} value={preset.key}>
              {preset.words}
            </option>
          ))}
        </select>
      </div>
      <Textarea
        id={id}
        value={value}
        rows={3}
        maxLength={MAX * 2}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={[hintId, errorId].filter(Boolean).join(' ')}
        className="mt-3 max-h-[9.5rem] min-h-[5.25rem] rounded-xl bg-white px-4 py-3 text-body-4 whitespace-pre-wrap text-neutral-1"
      />
      <div className="mt-2 flex items-start justify-between gap-3">
        <p id={hintId} className="text-body-5 text-neutral-3">
          {hint}
          {extra ? <span className="mt-1 block text-neutral-2">{extra}</span> : null}
        </p>
        {length >= 400 ? (
          <span
            aria-hidden
            className={cn(
              'text-caption tabular-nums',
              length > MAX ? 'text-destructive' : 'text-neutral-3',
            )}
          >
            {length}/{MAX}
          </span>
        ) : null}
      </div>
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  );
}

const CHIP_RADIO =
  'relative inline-flex min-h-12 cursor-pointer items-center rounded-lg border border-neutral-4 bg-white px-4 text-body-4 text-neutral-2 has-[:checked]:border-2 has-[:checked]:border-brand-strong has-[:checked]:bg-brand-soft has-[:checked]:px-[15px] has-[:checked]:text-neutral-1 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid';

/** Radios drawn as 48 px chips (F2 ChoiceChips' look, without icons). */
export function ChipRadios<T extends string>({
  name,
  legend,
  legendClassName,
  choices,
  value,
  invalid,
  describedBy,
  onChange,
}: {
  name: string;
  legend: string;
  legendClassName?: string;
  choices: readonly { value: T; label: string }[];
  value: T;
  invalid?: boolean;
  describedBy?: string;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset aria-describedby={describedBy}>
      <legend className={legendClassName ?? 'text-body-4 font-medium text-neutral-1'}>
        {legend}
      </legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {choices.map((choice, index) => (
          <label key={choice.value} className={CHIP_RADIO}>
            <input
              type="radio"
              name={name}
              value={choice.value}
              checked={value === choice.value}
              data-invalid={invalid && index === 0 ? 'true' : undefined}
              onChange={() => onChange(choice.value)}
              className="sr-only"
            />
            {choice.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const DURATION_CHOICES = [
  'none',
  '24',
  '168',
  '720',
  'until',
] as const satisfies readonly DurationChoice[];

/** Opens a revealed part (y 4 → 0 with opacity, 200 ms); it appears under reduced motion. */
function Reveal({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useMotion(
    (motion) => {
      if (!ref.current || motion.reduced) return;
      motion.from(ref.current, { y: 4, opacity: 0, duration: 0.2, ease: 'power2.out' });
    },
    { scope: ref },
  );
  return <div ref={ref}>{children}</div>;
}

/** "How long" with its preview line and the "Until a date…" inputs (design 3.2, 3.6). */
export function DurationField({
  state,
  errors,
  labels = BAN_DURATION_LABELS,
  nowMs,
  timeZone,
  onChange,
}: {
  state: BanFormState;
  errors: BanErrors;
  labels?: Record<DurationChoice, string>;
  nowMs: number;
  timeZone: string;
  onChange: (patch: Partial<BanFormState>) => void;
}) {
  const id = useId();
  const choices = DURATION_CHOICES.map((value) => ({ value, label: labels[value] }));
  return (
    <div>
      <ChipRadios
        name={`${id}-how-long`}
        legend="How long"
        choices={choices}
        value={state.duration}
        onChange={(duration) => onChange({ duration })}
      />
      <p className="mt-3 flex items-start gap-2 text-body-5 text-neutral-1 tabular-nums">
        <CalendarClock className="mt-0.5 size-4 shrink-0 text-neutral-3" aria-hidden />
        {durationPreviewText(state.duration, nowMs, timeZone, {
          date: state.untilDate,
          time: state.untilTime,
        })}
      </p>
      {state.duration === 'until' ? (
        <Reveal>
          <div className="mt-3 flex flex-wrap gap-3">
            <div>
              <label
                htmlFor={`${id}-date`}
                className="block text-body-5 font-medium text-neutral-1"
              >
                Date (Boston time)
              </label>
              <input
                id={`${id}-date`}
                type="date"
                value={state.untilDate}
                onChange={(event) => onChange({ untilDate: event.target.value })}
                aria-invalid={errors.untilDate ? true : undefined}
                aria-describedby={errors.untilDate ? `${id}-date-error` : undefined}
                className="mt-1 h-11 rounded-xl border border-input bg-white px-3 text-body-4 text-neutral-1 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid aria-invalid:border-destructive"
              />
              <FieldError id={`${id}-date-error`}>{errors.untilDate ?? null}</FieldError>
            </div>
            <div>
              <label
                htmlFor={`${id}-time`}
                className="block text-body-5 font-medium text-neutral-1"
              >
                Time
              </label>
              <input
                id={`${id}-time`}
                type="time"
                step={900}
                value={state.untilTime}
                onChange={(event) => onChange({ untilTime: event.target.value })}
                aria-invalid={errors.untilTime ? true : undefined}
                aria-describedby={errors.untilTime ? `${id}-time-error` : undefined}
                className="mt-1 h-11 rounded-xl border border-input bg-white px-3 text-body-4 text-neutral-1 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid aria-invalid:border-destructive"
              />
              <FieldError id={`${id}-time-error`}>{errors.untilTime ?? null}</FieldError>
            </div>
          </div>
        </Reveal>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ what will happen (3.2.1)

const ICONS: Record<string, LucideIcon> = {
  LogOut,
  MonitorSmartphone,
  PowerOff,
  Undo2,
  Banknote,
  Wallet,
  Bike,
  Ticket,
  Star,
  LifeBuoy,
  ClipboardList,
  UserCog,
  Mail,
  PackageX,
};

function Line({ icon, children }: { icon: string; children: ReactNode }) {
  const Icon = ICONS[icon] ?? Info;
  return (
    <li className="flex items-start gap-3 text-body-4 text-neutral-1">
      <Icon className="mt-0.5 size-4 shrink-0 text-neutral-3" aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </li>
  );
}

function OrderBlock({
  order,
  choice,
  note,
  error,
  isNew,
  onChoice,
  onNote,
}: {
  order: BanPreview['orders'][number];
  choice: 'cancel' | 'finish';
  note: string;
  error: string | null;
  isNew: boolean;
  onChoice: (choice: 'cancel' | 'finish') => void;
  onNote: (note: string) => void;
}) {
  const id = useId();
  const lineId = `${id}-line`;
  const errorId = error ? `${id}-error` : undefined;
  const choices = order.choices.map((value) => ({
    value,
    label: value === 'cancel' ? 'Cancel it' : 'Let it finish',
  }));
  return (
    <li
      className={cn(
        'space-y-3 rounded-xl border p-4',
        isNew ? 'border-2 border-brand-strong' : 'border-neutral-6',
      )}
    >
      <p className="flex flex-wrap items-center gap-2 text-body-4 font-semibold text-neutral-1 tabular-nums">
        <span className="[overflow-wrap:anywhere]">{order.headWords}</span>
        {isNew ? (
          <span className="inline-flex h-6 items-center rounded-md bg-tag-3-bg px-2 text-caption font-medium">
            New
          </span>
        ) : null}
      </p>
      <div className="md:grid md:grid-cols-[auto_minmax(0,1fr)] md:items-start md:gap-4">
        <ChipRadios
          name={`${id}-choice`}
          legend={`What happens to order ${order.number}`}
          legendClassName="sr-only"
          choices={choices}
          value={choice}
          describedBy={lineId}
          onChange={onChoice}
        />
        <p id={lineId} className="mt-3 text-body-5 text-neutral-1 md:mt-2">
          {choice === 'cancel' ? order.cancelWords : order.finishWords}
        </p>
      </div>
      {choice === 'finish' ? (
        <Reveal>
          <label htmlFor={`${id}-note`} className="block text-body-4 font-medium text-neutral-1">
            Why it can finish
          </label>
          <Textarea
            id={`${id}-note`}
            value={note}
            rows={2}
            maxLength={MAX * 2}
            aria-invalid={error ? true : undefined}
            aria-describedby={[`${id}-hint`, errorId].filter(Boolean).join(' ')}
            onChange={(event) => onNote(event.target.value)}
            className="mt-2 max-h-[7.5rem] min-h-[3.75rem] rounded-xl bg-white px-4 py-3 text-body-4 text-neutral-1"
          />
          <p id={`${id}-hint`} className="mt-1 text-body-5 text-neutral-3">
            Only staff see this.
          </p>
          <FieldError id={errorId}>{error}</FieldError>
        </Reveal>
      ) : null}
    </li>
  );
}

function CarryingBlock({
  carrying,
  value,
  onChange,
}: {
  carrying: NonNullable<BanPreview['carrying']>;
  value: boolean;
  onChange: (startAfterDelivery: boolean) => void;
}) {
  const id = useId();
  const rows = [
    { after: true, label: 'After this delivery (recommended)', line: carrying.afterWords },
    { after: false, label: 'Now', line: carrying.nowWords },
  ];
  return (
    <li className="rounded-xl border border-neutral-6 p-4">
      <fieldset aria-describedby={`${id}-desc`}>
        <legend className="text-body-4 font-semibold text-neutral-1">
          When should the ban start?
        </legend>
        <p id={`${id}-desc`} className="mt-1 text-body-5 text-neutral-3">
          {carrying.pickedUpWords}
        </p>
        <div className="mt-3 space-y-1">
          {rows.map((row) => (
            <label
              key={String(row.after)}
              className="grid min-h-12 cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-x-3 rounded-lg px-3 py-2.5 has-[:checked]:bg-brand-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid"
            >
              <input
                type="radio"
                name={`${id}-start`}
                checked={value === row.after}
                onChange={() => onChange(row.after)}
                className="row-span-2 mt-0.5 size-5 shrink-0 accent-brand-strong outline-none"
              />
              <span className="text-body-4 text-neutral-1">{row.label}</span>
              <span className="mt-0.5 text-body-5 text-neutral-2">{row.line}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </li>
  );
}

/** "What will happen" (A88.2): the server's lines, with the order and start-time choices. */
export function BanPreviewList({
  preview,
  state,
  errors,
  newOrderIds,
  onChange,
}: {
  preview: BanPreview;
  state: BanFormState;
  errors: BanErrors;
  newOrderIds: ReadonlySet<string>;
  onChange: (patch: Partial<BanFormState>) => void;
}) {
  const sessions = preview.lines.find((line) => line.kind === 'sessions');
  const staffIn = preview.lines.find((line) => line.kind === 'staff-signed-in');
  const rest = preview.lines.filter(
    (line) => line.kind !== 'sessions' && line.kind !== 'staff-signed-in',
  );
  const sessionWords = preview.carrying
    ? state.startAfterDelivery
      ? preview.carrying.sessionWordsAfter
      : preview.carrying.sessionWordsNow
    : sessions?.words;
  return (
    <ul className="space-y-3">
      {staffIn ? <Line icon={staffIn.icon}>{staffIn.words}</Line> : null}
      {sessionWords ? <Line icon="LogOut">{sessionWords}</Line> : null}
      {preview.orders.map((order) => (
        <OrderBlock
          key={order.orderId}
          order={order}
          choice={state.choices[order.orderId] ?? 'cancel'}
          note={state.finishNotes[order.orderId] ?? ''}
          error={errors[finishKey(order.orderId)] ?? null}
          isNew={order.isNew || newOrderIds.has(order.orderId)}
          onChoice={(choice) =>
            onChange({ choices: { ...state.choices, [order.orderId]: choice } })
          }
          onNote={(note) =>
            onChange({ finishNotes: { ...state.finishNotes, [order.orderId]: note } })
          }
        />
      ))}
      {preview.unpaid.map((order) => (
        <Line key={order.orderId} icon="PackageX">
          {order.words}
        </Line>
      ))}
      {preview.carrying ? (
        <CarryingBlock
          carrying={preview.carrying}
          value={state.startAfterDelivery}
          onChange={(startAfterDelivery) => onChange({ startAfterDelivery })}
        />
      ) : null}
      {rest.map((line) => (
        <Line key={`${line.kind}-${line.words}`} icon={line.icon}>
          {line.words}
        </Line>
      ))}
    </ul>
  );
}

/** The preview while it loads (three lines after 150 ms) or when it couldn't load. */
export function PreviewState({
  state,
  onRetry,
}: {
  state: 'loading' | 'failed';
  onRetry: () => void;
}) {
  if (state === 'failed') {
    return (
      <FormAlert
        variant="error"
        action={
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            onClick={onRetry}
          >
            Try again
          </Button>
        }
      >
        We couldn&apos;t work out what this ban will do. Try again.
      </FormAlert>
    );
  }
  return (
    <ul aria-hidden className="space-y-3">
      {[0, 1, 2].map((index) => (
        <li
          key={index}
          className="h-5 rounded-md bg-neutral-7 opacity-0 motion-safe:animate-skeleton [animation-delay:150ms] [animation-fill-mode:forwards] motion-reduce:opacity-100"
        />
      ))}
    </ul>
  );
}

/** "To stop deliveries only, suspend instead." (A88.6). */
export function SuspendHint({
  firstName,
  onSuspend,
}: {
  firstName: string;
  onSuspend: (() => void) | null;
}) {
  return (
    <div className="flex gap-2 rounded-xl bg-tag-3-bg p-4 text-body-5 text-neutral-1">
      <Info className="mt-0.5 size-4 shrink-0 text-tag-3" aria-hidden />
      <div>
        <p>
          To stop deliveries only, suspend instead. {firstName} could still sign in and order food.
        </p>
        {onSuspend ? (
          <button
            type="button"
            onClick={onSuspend}
            className="mt-1 inline-flex min-h-11 items-center font-medium text-neutral-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          >
            Suspend instead
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The ban note field with F11's limit and hint. */
export function BanNoteField({
  value,
  error,
  label,
  onChange,
}: {
  value: string;
  error: string | null;
  label?: string;
  onChange: (value: string) => void;
}) {
  if (!label) {
    return (
      <StaffNoteField
        required={false}
        value={value}
        error={error}
        max={MAX}
        hint="Only staff see this."
        onChange={onChange}
        onBlur={() => undefined}
      />
    );
  }
  return <LabelledNote label={label} value={value} error={error} onChange={onChange} />;
}

/** "Why you're lifting it (optional)" and its kin: the staff note under another label. */
export function LabelledNote({
  label,
  value,
  error,
  onChange,
}: {
  label: string;
  value: string;
  error: string | null;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div>
      <label htmlFor={id} className="block text-body-4 font-medium text-neutral-1">
        {label}
      </label>
      <Textarea
        id={id}
        value={value}
        rows={3}
        maxLength={MAX * 2}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={[`${id}-hint`, errorId].filter(Boolean).join(' ')}
        className="mt-2 max-h-[9.5rem] min-h-[5.25rem] rounded-xl bg-white px-4 py-3 text-body-4 text-neutral-1"
      />
      <div className="mt-2 flex items-start justify-between gap-3">
        <p id={`${id}-hint`} className="text-body-5 text-neutral-3">
          Only staff see this.
        </p>
        <span
          aria-hidden
          className={cn(
            'text-caption tabular-nums',
            value.length > MAX ? 'text-destructive' : 'text-neutral-3',
          )}
        >
          {value.length}/{MAX}
        </span>
      </div>
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  );
}
