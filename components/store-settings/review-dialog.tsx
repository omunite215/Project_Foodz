'use client';

import { ArrowRight } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { saveStoreSectionAction } from '@/server/modules/store-settings/actions';
import type {
  SaveAnswer,
  SectionChange,
  StoreChangePreview,
  Tick,
} from '@/server/modules/store-settings/schema';
import { StepUpField, type StepUpMethod } from '@/components/board/dialogs/step-up-field';
import { CheckboxRow } from '@/components/forms/choice-chips';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { callAction } from '@/lib/action-result';

/*
 * The review before a save (F18 design 5.13): what changes, from and to; the fee examples; what
 * it means for orders; a tick for each risky change; the code from the authenticator for
 * address, point, fees, area and tax. One key per review, so a retried save is the same save.
 */

const SECTION_TITLES: Record<SectionChange['section'], string> = {
  kitchen: 'Review the kitchen change',
  delivery: 'Review the delivery change',
  tax: 'Review the tax change',
  hours: 'Review the opening hours',
};

const STEP_UP_HINT =
  'We ask for a code before changing money or the map, at most every 10 minutes.';

export type SaveFailure = { code: string; message: string };

export function ReviewDialog({
  change,
  preview,
  baseVersion,
  onClose,
  onSaved,
  onStale,
}: {
  change: SectionChange;
  preview: StoreChangePreview;
  baseVersion: number;
  onClose: () => void;
  onSaved: (answer: SaveAnswer) => void;
  onStale: () => void;
}) {
  const id = useId();
  const key = useRef(crypto.randomUUID());
  const codeRef = useRef<HTMLInputElement>(null);
  const [ticks, setTicks] = useState<Tick[]>([]);
  const [method, setMethod] = useState<StepUpMethod>('totp');
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const allTicked = preview.ticks.every((tick) => ticks.includes(tick.key));
  const blocked = preview.refusal !== null || preview.nothingChanged;

  const save = async () => {
    if (!allTicked) {
      setFailure('Tick each check, then save.');
      return;
    }
    if (preview.stepUpRequired && !code.trim()) {
      setCodeError('Enter the code to save this change.');
      codeRef.current?.focus();
      return;
    }
    setPending(true);
    setFailure(null);
    setCodeError(null);
    const outcome = await callAction(() =>
      saveStoreSectionAction({
        change,
        baseVersion,
        key: key.current,
        ticks,
        ...(preview.stepUpRequired ? { stepUp: { method, code } } : {}),
      }),
    );
    setPending(false);
    if (outcome.ok) {
      onSaved(outcome.data);
      return;
    }
    const { code: errorCode, message, fieldErrors } = outcome.error;
    if (errorCode === 'STALE_VERSION') {
      onStale();
      return;
    }
    if (errorCode === 'STEP_UP_INVALID' || errorCode === 'STEP_UP_REQUIRED') {
      setCodeError(message);
      codeRef.current?.focus();
      return;
    }
    if (errorCode === 'STEP_UP_LOCKED') {
      setLocked(true);
      setCodeError(message);
      return;
    }
    const firstField = fieldErrors ? Object.values(fieldErrors).flat()[0] : undefined;
    setFailure(firstField ?? message);
  };

  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto bg-white p-5 sm:max-w-lg"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle className="font-heading text-title-2 text-neutral-1">
            {SECTION_TITLES[change.section]}
          </DialogTitle>
          <DialogDescription className="text-body-4 text-neutral-2">
            {preview.nothingChanged
              ? 'Nothing has changed in this section.'
              : 'Check the change before you save it.'}
          </DialogDescription>
        </DialogHeader>

        {preview.refusal ? <FormAlert variant="error">{preview.refusal.message}</FormAlert> : null}

        {preview.changes.length > 0 ? (
          <section aria-labelledby={`${id}-changes`}>
            <h3 id={`${id}-changes`} className="text-body-4 font-semibold text-neutral-1">
              What changes
            </h3>
            <ul className="mt-2 divide-y divide-neutral-6 rounded-xl border border-neutral-6">
              {preview.changes.map((line) => (
                <li key={line.label} className="px-3 py-2.5 text-body-5">
                  <span className="block font-medium text-neutral-2">{line.label}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-neutral-1 [overflow-wrap:anywhere]">
                    <span className="text-neutral-3 line-through decoration-neutral-4">
                      {line.from}
                    </span>
                    <ArrowRight className="size-3.5 text-neutral-3" aria-label="to" />
                    <span className="font-medium">{line.to}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {preview.examples.length > 0 ? (
          <section aria-labelledby={`${id}-examples`}>
            <h3 id={`${id}-examples`} className="text-body-4 font-semibold text-neutral-1">
              Delivery fee examples
            </h3>
            <table className="mt-2 w-full text-body-5">
              <caption className="sr-only">Delivery fee before and after, by distance</caption>
              <thead>
                <tr className="text-left text-neutral-3">
                  <th scope="col" className="py-1 font-medium">
                    Distance
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    Now
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    After
                  </th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {preview.examples.map((example) => (
                  <tr key={example.label} className="border-t border-neutral-6">
                    <th scope="row" className="py-1.5 text-left font-normal text-neutral-2">
                      {example.label}
                    </th>
                    <td className="py-1.5 text-neutral-2">{example.from}</td>
                    <td className="py-1.5 font-medium text-neutral-1">{example.to}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null}

        {preview.effects.length > 0 && !blocked ? (
          <ul className="list-disc space-y-1 pl-5 text-body-5 text-neutral-2">
            {preview.effects.map((effect) => (
              <li key={effect}>{effect}</li>
            ))}
          </ul>
        ) : null}

        {preview.ticks.length > 0 && !blocked ? (
          <fieldset>
            <legend className="text-body-4 font-semibold text-neutral-1">Before you save</legend>
            <div className="mt-1">
              {preview.ticks.map((tick) => (
                <CheckboxRow
                  key={tick.key}
                  id={`${id}-tick-${tick.key}`}
                  label={tick.label}
                  checked={ticks.includes(tick.key)}
                  onChange={(checked) =>
                    setTicks((current) =>
                      checked ? [...current, tick.key] : current.filter((t) => t !== tick.key),
                    )
                  }
                />
              ))}
            </div>
          </fieldset>
        ) : null}

        {preview.stepUpRequired && !blocked ? (
          <StepUpField
            method={method}
            value={code}
            error={codeError}
            disabled={locked || pending}
            inputRef={codeRef}
            onChange={(value) => {
              setCode(value);
              setCodeError(null);
            }}
            onSwap={() => {
              setMethod((current) => (current === 'totp' ? 'backup' : 'totp'));
              setCode('');
              setCodeError(null);
            }}
            hint={STEP_UP_HINT}
          />
        ) : null}

        {failure ? (
          <FormAlert variant="error" role="alert">
            {failure}
          </FormAlert>
        ) : null}

        <DialogFooter className="-mx-5 -mb-5 bg-neutral-8 px-5">
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            disabled={pending}
            onClick={onClose}
          >
            {blocked ? 'Close' : 'Keep editing'}
          </Button>
          {blocked ? null : (
            <Button
              type="button"
              size="touch"
              disabled={pending || locked}
              onClick={() => void save()}
            >
              {pending ? 'Saving…' : 'Save change'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
