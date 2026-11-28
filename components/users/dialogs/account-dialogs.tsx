'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import {
  cancelPendingBanAction,
  changeBanAction,
  changeRoleAction,
  liftBanAction,
  signOutEverywhereAction,
  undoBanAction,
  userAccountAction,
} from '@/server/modules/users/actions';
import {
  type BanResult,
  type RoleChoice,
  STAFF_ROLE_CHOICES,
  type UserAccountView,
  USERS_FIELD_ERRORS,
} from '@/server/modules/users/schema';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import { focusFirstProblem, OutcomeBox } from '@/components/board/dialogs/dialog-fields';
import { FormAlert } from '@/components/forms/form-alert';
import { useStepUp } from '@/components/support/staff/dialogs/use-step-up';
import { type ActionOutcome, callAction } from '@/lib/action-result';
import {
  BAN_STEP_UP_HINT,
  CHANGE_DURATION_LABELS,
  dateTimeText,
  type DurationChoice,
  firstNameOf,
  instantToStoreTime,
  ROLE_CHOICE_LINES,
  roleOutcomeLines,
  storeTimeToInstant,
} from '@/lib/admin/users-text';
import { useOnline } from '@/lib/use-online';
import { UsersReadError, userKeys } from '../queries';
import { BanDialog } from './ban-dialog';
import {
  BanReasonField,
  type BanFormState,
  DurationField,
  durationOf,
  initialBanForm,
  LabelledNote,
} from './ban-fields';
import { useDialogAlert } from './dialog-alert';

/*
 * The account's other dialogs (F11 design 3.4 to 3.9) and the host that opens any of them from
 * the account page, a list row or a board notice's "Undo". Each opening reads the account again
 * so it carries the newest version; the action waits with "Checking for changes…" until then.
 */

export type AccountDialogKind =
  | 'ban'
  | 'undo'
  | 'lift'
  | 'change'
  | 'cancelPending'
  | 'signOut'
  | 'changeRole';

export interface AccountDialogDone {
  notice: string;
  /** After a ban: the toast's "Undo" (design 3.2.4). */
  ban?: BanResult;
  /** Where focus goes: the ban panel's h2 after a ban, the h1 after an end. */
  focus: 'panel' | 'heading';
}

interface Base {
  account: UserAccountView;
  timeZone: string;
  checking: boolean;
  onClose: () => void;
  onCloseFocus?: () => boolean;
  onDone: (done: AccountDialogDone) => void;
}

const CHECKING = 'Checking for changes…';

/** Runs an end or change action and reports it the dialogs' way. */
function useRun<T extends { noticeWords: string }>() {
  const [pending, setPending] = useState(false);
  const alert = useDialogAlert();
  const queryClient = useQueryClient();
  return {
    pending,
    alert,
    async run(
      action: () => Promise<{ data?: T } | undefined>,
      handle: (outcome: ActionOutcome<T>) => boolean,
      onDone: (data: T) => void,
    ) {
      setPending(true);
      const outcome = await callAction(action);
      if (outcome.ok) {
        // Review S3: the page reads the new state before the dialog closes, so the notice and
        // the page agree and focus never lands on a control that is about to go.
        await queryClient.invalidateQueries({ queryKey: userKeys.all }).catch(() => undefined);
        setPending(false);
        onDone(outcome.data);
        return;
      }
      setPending(false);
      if (handle(outcome)) return;
      alert.show(outcome.error);
      // A race: the page behind refreshes (A99.4).
      if (alert.closeOnly || outcome.error.details?.closeOnly === true) {
        void queryClient.invalidateQueries({ queryKey: userKeys.all });
      }
    },
  };
}

function blockedOf(online: boolean, checking: boolean, extra: string | null = null) {
  if (!online) return "You're offline.";
  if (checking) return CHECKING;
  return extra;
}

// ------------------------------------------------------------------ undo (3.4)

export function UndoBanDialog({ account, checking, onClose, onCloseFocus, onDone }: Base) {
  const first = firstNameOf(account.header.name);
  const online = useOnline();
  const run = useRun<{ noticeWords: string }>();
  const ban = account.ban;
  const pendingBan = ban?.kind === 'pending';
  // Read once the account is fresh: the window closed, or the ban already ended (A93.1).
  const over: string | null = checking
    ? null
    : !ban
      ? `${first}'s ban has already ended.`
      : !ban.undo
        ? `The 10 minutes to undo are over. Only an admin can lift the ban now.${account.actions.lift ? ' Use Lift ban instead.' : ''}`
        : null;
  const blocked = blockedOf(online, checking);
  const lines = pendingBan
    ? [`The ban never starts, and nothing is sent to ${first}.`]
    : [
        `Undo gives ${first} access back. It doesn't sign ${first} back in or bring back cancelled orders, and their refunds stand.`,
        `${first} gets a short apology email if the ban email already went.`,
      ];
  return (
    <ActionDialog
      open
      title={`Undo ${account.header.name}'s ban?`}
      pending={run.pending}
      safeLabel="Keep banned"
      actionLabel="Undo ban"
      pendingLabel="Undoing…"
      blocked={Boolean(blocked) || !ban}
      blockedReason={blocked}
      closeOnly={run.alert.closeOnly || over !== null}
      onClose={onClose}
      onCloseFocus={onCloseFocus}
      onSubmit={() => {
        if (!ban) return;
        void run.run(
          () => undoBanAction({ banId: ban.banId, expectedVersion: account.version }),
          () => false,
          (data) => onDone({ notice: data.noticeWords, focus: 'heading' }),
        );
      }}
    >
      {run.alert.node}
      {run.alert.alert ? null : over ? (
        <FormAlert variant="info">{over}</FormAlert>
      ) : (
        <OutcomeBox lines={lines} />
      )}
    </ActionDialog>
  );
}

// ------------------------------------------------------------------ lift (3.5)

export function LiftBanDialog({ account, checking, onClose, onCloseFocus, onDone }: Base) {
  const first = firstNameOf(account.header.name);
  const online = useOnline();
  const run = useRun<{ noticeWords: string }>();
  const stepUp = useStepUp(account.stepUpRequired);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const ban = account.ban;
  const lines =
    account.kind === 'partner' || account.kind === 'applicant'
      ? [
          `${first} can sign in, and stays offline until going online again.`,
          ...(account.header.roleKind === 'partner-suspended'
            ? [
                `${first} stays under the partner suspension: deliveries stay stopped until an admin reinstates.`,
              ]
            : []),
          `We'll email ${first}.`,
        ]
      : account.kind === 'staff'
        ? [
            `${first} can sign in again, and gets the ${account.overview.staff?.roleWords.replace(' (kept during the ban)', '') ?? ''} role back.`,
            `We'll email ${first}.`,
          ]
        : [
            `${first} can sign in and order again. The credit and ratings come back. Orders the ban cancelled stay cancelled.`,
            `We'll email ${first}.`,
          ];
  const blocked = blockedOf(online, checking);
  return (
    <ActionDialog
      open
      title={`Lift ${account.header.name}'s ban?`}
      pending={run.pending}
      safeLabel="Keep banned"
      actionLabel="Lift ban"
      pendingLabel="Lifting…"
      blocked={Boolean(blocked) || !ban || stepUp.locked}
      blockedReason={blocked}
      closeOnly={run.alert.closeOnly}
      formRef={formRef}
      onClose={onClose}
      onCloseFocus={onCloseFocus}
      onSubmit={() => {
        if (!ban) return;
        if (note.trim().length > 500) {
          setError(USERS_FIELD_ERRORS.noteLong);
          focusFirstProblem(formRef.current);
          return;
        }
        void run.run(
          () =>
            liftBanAction({
              banId: ban.banId,
              expectedVersion: account.version,
              ...(note.trim() ? { note } : {}),
              ...stepUp.payload(),
            }),
          (outcome) => !outcome.ok && stepUp.handle(outcome.error),
          (data) => onDone({ notice: data.noticeWords, focus: 'heading' }),
        );
      }}
    >
      {run.alert.node}
      {run.alert.closeOnly ? null : (
        <>
          <div>
            <h3 className="mb-2 text-body-4 font-semibold text-neutral-1">What changes</h3>
            <OutcomeBox lines={lines} />
          </div>
          <LabelledNote
            label="Why you're lifting it (optional)"
            value={note}
            error={error}
            onChange={(value) => {
              setNote(value);
              setError(null);
            }}
          />
          {stepUp.field(BAN_STEP_UP_HINT)}
        </>
      )}
    </ActionDialog>
  );
}

// ------------------------------------------------------------------ change end date or reason (3.6)

function startingDuration(account: UserAccountView, timeZone: string): BanFormState {
  const base = initialBanForm({ reason: account.ban?.reason ?? '' });
  const ends = account.ban?.endsAt;
  if (!ends) return base;
  const { date, time } = instantToStoreTime(ends, timeZone);
  return { ...base, duration: 'until', untilDate: date, untilTime: time };
}

export function ChangeBanDialog({
  account,
  timeZone,
  checking,
  onClose,
  onCloseFocus,
  onDone,
}: Base) {
  const first = firstNameOf(account.header.name);
  const online = useOnline();
  const run = useRun<{ noticeWords: string }>();
  const stepUp = useStepUp(account.stepUpRequired);
  const formRef = useRef<HTMLFormElement>(null);
  const [start] = useState(() => startingDuration(account, timeZone));
  const [state, setState] = useState<BanFormState>(start);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [nowMs] = useState(() => Date.now());
  const ban = account.ban;

  const reasonChanged = state.reason.trim() !== start.reason.trim();
  const endChanged =
    state.duration !== start.duration ||
    (state.duration === 'until' &&
      (state.untilDate !== start.untilDate || state.untilTime !== start.untilTime)) ||
    state.duration === '24' ||
    state.duration === '168' ||
    state.duration === '720';
  const changed = reasonChanged || endChanged;

  let newEnd: string | null = null;
  if (state.duration === 'until' && state.untilDate && state.untilTime) {
    const at = storeTimeToInstant(state.untilDate, state.untilTime, timeZone);
    newEnd = at ? dateTimeText(at, timeZone) : null;
  } else if (state.duration !== 'none' && state.duration !== 'until') {
    newEnd = dateTimeText(new Date(nowMs + Number(state.duration) * 3_600_000), timeZone);
  }
  const outcome = endChanged
    ? [
        state.duration === 'none'
          ? `${first} gets one email: Your Foodz account suspension now has no end date.`
          : `${first} gets one email: Your Foodz account suspension now ends on ${newEnd ?? '…'}.`,
      ]
    : reasonChanged
      ? [`${first} gets one email with the new reason.`]
      : [];

  const blocked = blockedOf(online, checking, changed ? null : USERS_FIELD_ERRORS.nothingChanged);
  const patch = (next: Partial<BanFormState>) => {
    setState((current) => ({ ...current, ...next }));
    setErrors({});
  };
  return (
    <ActionDialog
      open
      title={`Change ${account.header.name}'s ban`}
      pending={run.pending}
      safeLabel="Keep as it is"
      actionLabel="Save changes"
      pendingLabel="Saving…"
      blocked={Boolean(blocked) || !ban || stepUp.locked}
      blockedReason={blocked}
      closeOnly={run.alert.closeOnly}
      formRef={formRef}
      onClose={onClose}
      onCloseFocus={onCloseFocus}
      onSubmit={() => {
        if (!ban) return;
        const found: Record<string, string> = {};
        if (state.reason.trim().length > 500) found.reason = USERS_FIELD_ERRORS.reasonLong;
        if (state.duration === 'until') {
          if (!state.untilDate) found.untilDate = 'Enter a date.';
          if (!state.untilTime) found.untilTime = 'Enter a time.';
          const at = storeTimeToInstant(state.untilDate, state.untilTime, timeZone);
          if (at && at.getTime() <= Date.now()) found.untilTime = USERS_FIELD_ERRORS.endPast;
          else if (at && at.getTime() < Date.now() + 3_600_000)
            found.untilTime = USERS_FIELD_ERRORS.endSoon;
        }
        if (note.trim().length > 500) found.note = USERS_FIELD_ERRORS.noteLong;
        setErrors(found);
        if (Object.keys(found).length > 0) {
          focusFirstProblem(formRef.current);
          return;
        }
        void run.run(
          () =>
            changeBanAction({
              banId: ban.banId,
              expectedVersion: account.version,
              reason: state.reason.trim() ? state.reason : null,
              duration: durationOf(state),
              ...(note.trim() ? { note } : {}),
              ...stepUp.payload(),
            }),
          (result) => {
            if (result.ok) return false;
            if (stepUp.handle(result.error)) return true;
            const fields = result.error.fieldErrors;
            if (result.error.code === 'INVALID_INPUT' && fields) {
              const next: Record<string, string> = {};
              if (fields.duration?.[0]) next.untilTime = fields.duration[0];
              if (fields.reason?.[0]) next.reason = fields.reason[0];
              if (Object.keys(next).length > 0) {
                setErrors(next);
                focusFirstProblem(formRef.current);
                return true;
              }
            }
            return false;
          },
          (data) => onDone({ notice: data.noticeWords, focus: 'heading' }),
        );
      }}
    >
      {run.alert.node}
      {run.alert.closeOnly ? null : (
        <>
          <p className="text-body-5 text-neutral-3">
            {account.ban?.endsAt
              ? `Now: ends ${dateTimeText(new Date(account.ban.endsAt), timeZone)}`
              : 'Now: no end date'}
          </p>
          <BanReasonField
            firstName={first}
            value={state.reason}
            error={errors.reason ?? null}
            presets={[]}
            hint={`${first} reads this on the sign-in screen and in the email. Empty it and ${first} sees no reason.`}
            onChange={(reason) => patch({ reason })}
          />
          <DurationField
            state={state}
            errors={errors}
            labels={CHANGE_DURATION_LABELS satisfies Record<DurationChoice, string>}
            nowMs={nowMs}
            timeZone={timeZone}
            onChange={patch}
          />
          <LabelledNote
            label="Why you're changing it (optional)"
            value={note}
            error={errors.note ?? null}
            onChange={(value) => {
              setNote(value);
              setErrors({});
            }}
          />
          {outcome.length > 0 ? <OutcomeBox lines={outcome} /> : null}
          {stepUp.field(BAN_STEP_UP_HINT)}
        </>
      )}
    </ActionDialog>
  );
}

// ------------------------------------------------------------------ cancel a waiting ban (3.7)

export function CancelPendingBanDialog({ account, checking, onClose, onCloseFocus, onDone }: Base) {
  const first = firstNameOf(account.header.name);
  const online = useOnline();
  const run = useRun<{ noticeWords: string }>();
  const ban = account.ban;
  const number = ban?.pending?.number;
  const blocked = blockedOf(online, checking);
  return (
    <ActionDialog
      open
      title={`Cancel ${account.header.name}'s ban?`}
      pending={run.pending}
      safeLabel="Keep the ban"
      actionLabel="Cancel the ban"
      pendingLabel="Cancelling…"
      blocked={Boolean(blocked) || !ban}
      blockedReason={blocked}
      closeOnly={run.alert.closeOnly}
      onClose={onClose}
      onCloseFocus={onCloseFocus}
      onSubmit={() => {
        if (!ban) return;
        void run.run(
          () => cancelPendingBanAction({ banId: ban.banId, expectedVersion: account.version }),
          () => false,
          (data) => onDone({ notice: data.noticeWords, focus: 'heading' }),
        );
      }}
    >
      {run.alert.node}
      {run.alert.closeOnly ? null : (
        <OutcomeBox
          lines={[
            `The ban never starts. ${first} was never told, and nothing is sent.`,
            number
              ? `${first} can get offers and go online again after order ${number}.`
              : `${first} can get offers and go online again.`,
          ]}
        />
      )}
    </ActionDialog>
  );
}

// ------------------------------------------------------------------ sign out of all devices (3.8)

export function SignOutEverywhereDialog({
  account,
  checking,
  onClose,
  onCloseFocus,
  onDone,
}: Base) {
  const first = firstNameOf(account.header.name);
  const online = useOnline();
  const run = useRun<{ noticeWords: string }>();
  const [key] = useState(() => crypto.randomUUID());
  const signOut = account.actions.signOut;
  const carrying = signOut?.carrying ?? null;
  const blocked = blockedOf(online, checking);
  const devices = account.header.devicesToday;
  return (
    <ActionDialog
      open
      title={`Sign ${first} out on every device?`}
      pending={run.pending}
      safeLabel="Cancel"
      actionLabel="Sign out everywhere"
      pendingLabel="Signing out…"
      blocked={Boolean(blocked)}
      blockedReason={blocked}
      closeOnly={run.alert.closeOnly || Boolean(carrying)}
      onClose={onClose}
      onCloseFocus={onCloseFocus}
      onSubmit={() =>
        void run.run(
          () =>
            signOutEverywhereAction({
              userId: account.id,
              expectedVersion: account.version,
              idempotencyKey: key,
            }),
          () => false,
          (data) => onDone({ notice: data.noticeWords, focus: 'heading' }),
        )
      }
    >
      {run.alert.node}
      {carrying && !run.alert.alert ? (
        <FormAlert variant="info">
          {first} is carrying order {carrying.orderNumber}. Try again after it&apos;s delivered.
        </FormAlert>
      ) : run.alert.closeOnly ? null : (
        <>
          <p className="text-body-4 text-neutral-1">
            {first} can sign straight back in. Use this when someone else may be using the account.
          </p>
          <OutcomeBox
            lines={[
              devices === 0
                ? 'Not signed in anywhere right now.'
                : `${devices} ${devices === 1 ? 'device' : 'devices'} active today.`,
              ...(signOut?.online ? [`${first} is online and will be taken offline.`] : []),
              `We'll email ${first}: Foodz support signed you out on all your devices.`,
            ]}
          />
        </>
      )}
    </ActionDialog>
  );
}

// ------------------------------------------------------------------ change role (3.9)

export function ChangeRoleDialog({ account, checking, onClose, onCloseFocus, onDone }: Base) {
  const first = firstNameOf(account.header.name);
  const id = useId();
  const online = useOnline();
  const run = useRun<{ noticeWords: string }>();
  const stepUp = useStepUp(account.stepUpRequired);
  const [key] = useState(() => crypto.randomUUID());
  const current = account.actions.changeRole?.current ?? 'customer';
  const [role, setRole] = useState<RoleChoice>(current);
  const cases = account.overview.staff?.cases ?? [];
  const blockedByServer = account.actions.changeRole?.blocked ?? null;
  const blocked = blockedOf(
    online,
    checking,
    blockedByServer ?? (role === current ? 'Choose a different role.' : null),
  );
  return (
    <ActionDialog
      open
      title={`Change ${account.header.name}'s role`}
      pending={run.pending}
      safeLabel="Cancel"
      actionLabel="Change role"
      pendingLabel="Changing…"
      blocked={Boolean(blocked) || stepUp.locked}
      blockedReason={blocked}
      closeOnly={run.alert.closeOnly}
      onClose={onClose}
      onCloseFocus={onCloseFocus}
      onSubmit={() =>
        void run.run(
          () =>
            changeRoleAction({
              userId: account.id,
              expectedVersion: account.version,
              idempotencyKey: key,
              role,
              ...stepUp.payload(),
            }),
          (outcome) => !outcome.ok && stepUp.handle(outcome.error),
          (data) => onDone({ notice: data.noticeWords, focus: 'heading' }),
        )
      }
    >
      {run.alert.node}
      {run.alert.closeOnly ? null : (
        <>
          <fieldset>
            <legend className="text-body-4 font-medium text-neutral-1">Role</legend>
            <div className="mt-2 space-y-1">
              {STAFF_ROLE_CHOICES.map((choice) => (
                <label
                  key={choice}
                  className="grid min-h-12 cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-x-3 rounded-lg px-3 py-2.5 has-[:checked]:bg-brand-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-solid"
                >
                  <input
                    type="radio"
                    name={`${id}-role`}
                    checked={role === choice}
                    onChange={() => setRole(choice)}
                    className="row-span-2 mt-0.5 size-5 shrink-0 accent-brand-strong outline-none"
                  />
                  <span className="text-body-4 text-neutral-1">
                    {ROLE_CHOICE_LINES[choice].label}
                    {choice === current ? ' (now)' : ''}
                  </span>
                  <span className="mt-0.5 text-body-5 text-neutral-3">
                    {ROLE_CHOICE_LINES[choice].line}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {role !== current ? (
            <OutcomeBox
              lines={roleOutcomeLines(
                current,
                role,
                first,
                { count: cases.length, numbers: cases.map((c) => c.number) },
                !account.demo,
              )}
            />
          ) : null}
          {stepUp.field(BAN_STEP_UP_HINT)}
        </>
      )}
    </ActionDialog>
  );
}

// ------------------------------------------------------------------ the host

/**
 * Opens one dialog for one account, reading the account first so the version is the newest
 * (design 3.1). `initial` draws the dialog at once while that read is on its way.
 */
export function AccountDialog({
  kind,
  userId,
  name,
  initial,
  timeZone,
  from,
  onSuspendInstead,
  onClose,
  onCloseFocus,
  onDone,
}: {
  kind: AccountDialogKind;
  userId: string;
  name: string;
  initial: UserAccountView | null;
  timeZone: string;
  from?: 'account' | 'list';
  onSuspendInstead?: (() => void) | null;
  onClose: () => void;
  onCloseFocus?: () => boolean;
  onDone: (done: AccountDialogDone) => void;
}) {
  const account = useQuery<UserAccountView>({
    queryKey: userKeys.account(userId),
    queryFn: async () => {
      const outcome = await callAction(() => userAccountAction({ userId }));
      if (!outcome.ok) throw new UsersReadError(outcome.error);
      return outcome.data;
    },
    enabled: kind !== 'ban',
    ...(initial ? { initialData: initial, initialDataUpdatedAt: 0 } : {}),
    staleTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });

  if (kind === 'ban') {
    return (
      <BanDialog
        userId={userId}
        name={name}
        timeZone={timeZone}
        from={from ?? 'account'}
        onSuspendInstead={onSuspendInstead ?? null}
        onClose={onClose}
        onCloseFocus={onCloseFocus}
        onDone={(result) => onDone({ notice: result.noticeWords, ban: result, focus: 'panel' })}
      />
    );
  }
  const data = account.data;
  if (!data) {
    return (
      <ActionDialog
        open
        title={name}
        pending={false}
        safeLabel="Cancel"
        actionLabel="Continue"
        pendingLabel="Checking…"
        blocked
        blockedReason={account.isError ? null : CHECKING}
        closeOnly={account.isError}
        onClose={onClose}
        onCloseFocus={onCloseFocus}
        onSubmit={() => undefined}
      >
        {account.isError ? (
          <OutcomeBox lines={["We couldn't load this account. Close this and try again."]} />
        ) : (
          <p className="text-body-5 text-neutral-3">{CHECKING}</p>
        )}
      </ActionDialog>
    );
  }
  const props: Base = {
    account: data,
    timeZone,
    checking: account.isFetching,
    onClose,
    ...(onCloseFocus ? { onCloseFocus } : {}),
    onDone,
  };
  switch (kind) {
    case 'undo':
      return <UndoBanDialog {...props} />;
    case 'lift':
      return <LiftBanDialog {...props} />;
    case 'change':
      return <ChangeBanDialog {...props} />;
    case 'cancelPending':
      return <CancelPendingBanDialog {...props} />;
    case 'signOut':
      return <SignOutEverywhereDialog {...props} />;
    default:
      return <ChangeRoleDialog {...props} />;
  }
}
