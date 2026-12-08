'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { banUserAction } from '@/server/modules/users/actions';
import type { BanPreview, BanResult } from '@/server/modules/users/schema';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import { focusFirstProblem } from '@/components/board/dialogs/dialog-fields';
import { useStepUp } from '@/components/support/staff/dialogs/use-step-up';
import { callAction } from '@/lib/action-result';
import { BAN_STEP_UP_HINT, firstNameOf, refusalText } from '@/lib/admin/users-text';
import { useOnline } from '@/lib/use-online';
import { userKeys, useBanPreview } from '../queries';
import {
  BanNoteField,
  BanPreviewList,
  BanReasonField,
  banErrorsFrom,
  type BanErrors,
  type BanFormState,
  banPayload,
  DurationField,
  initialBanForm,
  PreviewState,
  SuspendHint,
  validateBan,
} from './ban-fields';
import { useDialogAlert } from './dialog-alert';

/*
 * Ban (F11 design 3.2, A88, A90, A91, A95): one wide dialog with the reason, the note, how long,
 * "What will happen" with its choices, and the code. A ban never goes without its preview; a
 * stale preview is refused by the server and shown again with what changed.
 */

export interface BanDialogProps {
  userId: string;
  name: string;
  timeZone: string;
  /** A ban from a courier's report about a customer (A92.4). */
  source?: { caseId: string; caseNumber: number; reason: string; extra: string };
  from?: 'account' | 'list';
  /** A partner's page offers "Suspend instead" (A88.6). */
  onSuspendInstead?: (() => void) | null;
  onClose: () => void;
  onCloseFocus?: () => boolean;
  onDone: (result: BanResult) => void;
  /** Stories: a preview already read. */
  previewSeed?: BanPreview;
}

export function BanDialog({
  userId,
  name,
  timeZone,
  source,
  from = 'account',
  onSuspendInstead = null,
  onClose,
  onCloseFocus,
  onDone,
  previewSeed,
}: BanDialogProps) {
  const first = firstNameOf(name);
  const formRef = useRef<HTMLFormElement>(null);
  const queryClient = useQueryClient();
  const online = useOnline();
  const preview = useBanPreview(userId, true, true, previewSeed);
  const [state, setState] = useState<BanFormState>(() =>
    initialBanForm(
      source ? { reason: source.reason, note: `Case ${source.caseNumber}` } : undefined,
    ),
  );
  const [errors, setErrors] = useState<BanErrors>({});
  const [pending, setPending] = useState(false);
  const [newOrderIds, setNewOrderIds] = useState<ReadonlySet<string>>(new Set());
  const [nowMs] = useState(() => Date.now());
  const stepUp = useStepUp(false);
  const alert = useDialogAlert();
  const data: BanPreview | undefined = preview.data;

  // The code step shows from the start when the preview says so (A99.1).
  const { show } = stepUp;
  useEffect(() => {
    if (data?.stepUpRequired) show();
  }, [data?.stepUpRequired, show]);

  const patch = (next: Partial<BanFormState>) => {
    setState((current) => ({ ...current, ...next }));
    if (Object.keys(errors).length > 0) {
      const changed = Object.keys(next);
      setErrors((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([key]) =>
              !changed.some(
                (field) =>
                  key === field ||
                  (field === 'finishNotes' && key.startsWith('finish-')) ||
                  (field === 'choices' && key.startsWith('finish-')) ||
                  (field === 'duration' && key.startsWith('until')),
              ),
          ),
        ),
      );
    }
  };

  const blockedReason = !online
    ? "You're offline."
    : preview.isPending || preview.isFetching
      ? 'Checking what this ban will do…'
      : null;
  const carryingAfter = Boolean(data?.carrying) && state.startAfterDelivery;

  const submit = () => {
    if (!data) return;
    const found = validateBan(state, data, timeZone);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      focusFirstProblem(formRef.current);
      return;
    }
    setPending(true);
    void callAction(() =>
      banUserAction({
        userId,
        expectedVersion: data.version,
        idempotencyKey: data.idempotencyKey,
        previewToken: data.previewToken,
        ...banPayload(state, data),
        from,
        ...(source ? { source: { caseId: source.caseId } } : {}),
        ...stepUp.payload(),
      }),
    ).then(async (result) => {
      if (result.ok) {
        // Review S3: the page reads the ban before the dialog closes, so the panel and its focus
        // are there as the notice is read.
        await queryClient.invalidateQueries({ queryKey: userKeys.all }).catch(() => undefined);
        setPending(false);
        onDone(result.data);
        return true;
      }
      setPending(false);
      const failure = result.error;
      if (stepUp.handle(failure)) return false;
      if (failure.code === 'BAN_PREVIEW_CHANGED') {
        // Nothing was written: the preview is read again and the new block marked (A88.2).
        const before = new Set([...data.orders, ...data.unpaid].map((order) => order.orderId));
        const next = await preview.refetch();
        const fresh = next.data;
        if (fresh) {
          setNewOrderIds(
            new Set(
              [...fresh.orders, ...fresh.unpaid]
                .map((order) => order.orderId)
                .filter((id) => !before.has(id)),
            ),
          );
        }
        alert.set({
          text: refusalText(failure),
          variant: 'warning',
          closeOnly: false,
          signIn: false,
        });
        return false;
      }
      if (failure.code === 'INVALID_INPUT' && failure.fieldErrors) {
        const fromServer = banErrorsFrom(failure.fieldErrors);
        if (Object.keys(fromServer).length > 0) {
          setErrors(fromServer);
          focusFirstProblem(formRef.current);
          return false;
        }
      }
      alert.show(failure);
      return false;
    });
  };

  return (
    <ActionDialog
      open
      size="wide"
      title={`Ban ${name}?`}
      pending={pending}
      danger
      safeLabel="Keep account"
      actionLabel={`Ban ${first}`}
      pendingLabel="Banning…"
      blocked={Boolean(blockedReason) || !data || stepUp.locked}
      blockedReason={blockedReason}
      closeOnly={alert.closeOnly}
      footerNote={
        <p className="text-body-5 font-medium text-neutral-1">
          {carryingAfter && data?.carrying
            ? data.carrying.footerAfter
            : 'This takes effect at once.'}
        </p>
      }
      formRef={formRef}
      onClose={onClose}
      onCloseFocus={onCloseFocus}
      onSubmit={submit}
    >
      {alert.node}
      {alert.closeOnly ? null : (
        <>
          {data?.partnerHint ? (
            <SuspendHint firstName={first} onSuspend={onSuspendInstead} />
          ) : null}
          <BanReasonField
            firstName={first}
            value={state.reason}
            error={errors.reason ?? null}
            presets={data?.presets ?? []}
            hint={`${first} reads this on the sign-in screen and in the email.`}
            {...(source ? { extra: source.extra } : {})}
            onChange={(reason) => patch({ reason })}
          />
          <BanNoteField
            value={state.note}
            error={errors.note ?? null}
            onChange={(note) => patch({ note })}
          />
          <DurationField
            state={state}
            errors={errors}
            nowMs={nowMs}
            timeZone={timeZone}
            onChange={patch}
          />
          <section aria-labelledby="ban-happens">
            <h3 id="ban-happens" className="text-body-4 font-semibold text-neutral-1">
              What will happen
            </h3>
            <div className="mt-3">
              {data ? (
                <BanPreviewList
                  preview={data}
                  state={state}
                  errors={errors}
                  newOrderIds={newOrderIds}
                  onChange={patch}
                />
              ) : (
                <PreviewState
                  state={preview.isError ? 'failed' : 'loading'}
                  onRetry={() => void preview.refetch()}
                />
              )}
            </div>
          </section>
          {stepUp.field(BAN_STEP_UP_HINT)}
        </>
      )}
    </ActionDialog>
  );
}
