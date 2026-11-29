'use client';

import { useForm } from '@tanstack/react-form';
import { Check, Copy, Download, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import {
  confirmTwoFactorAction,
  newBackupCodesAction,
  startTwoFactorSetupAction,
  turnOffTwoFactorAction,
} from '@/server/modules/account/actions';
import { confirmTwoFactorInput, startTwoFactorSetupInput } from '@/server/modules/account/schema';
import { TickRow } from '@/components/board/dialogs/dialog-fields';
import { blurField, FieldShell, visibleError } from '@/components/forms/field-shell';
import { FormAlert } from '@/components/forms/form-alert';
import { PasswordInput } from '@/components/forms/password-input';
import { SubmitButton } from '@/components/forms/submit-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { type ActionFailure, callAction, fieldError } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { useMotion } from '@/lib/motion';
import {
  type CarriedTwoFactorStep,
  carriedTwoFactorStep,
  carryTwoFactorStep,
  forgetTwoFactorStepOnUnmount,
  startTwoFactorRotation,
} from '@/lib/two-factor-carry';
import { useAccount } from './account-context';
import { QrCode } from './qr-code';
import { SettingsCard } from './settings-card';

/*
 * Two-factor sign-in (F11 design 5, A97.4, F2 S8.1): every state in one card. Setup confirms the
 * password, shows the QR code and the key, checks a code from the app, then shows the backup
 * codes once. Staff without it see the card first with an amber block; staff can't turn it off.
 * The key and codes live only in this component and go when the card closes.
 */

type Step =
  | { kind: 'idle' }
  | { kind: 'password'; purpose: 'setup' | 'codes' | 'off' }
  | CarriedTwoFactorStep;

/** The scan and codes steps outlive the session's rotation, for their own account only. */
const carriedOf = (step: Step): CarriedTwoFactorStep | null =>
  step.kind === 'scan' || step.kind === 'codes' ? step : null;

const STEP_TITLES = {
  password: 'Confirm your password',
  scan: 'Scan this code',
  codes: 'Save your backup codes',
} as const;

function StepHeading({
  title,
  step,
  headingRef,
}: {
  title: string;
  step: number | null;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <h3
      ref={headingRef}
      tabIndex={-1}
      className="text-body-3 font-semibold text-neutral-1 outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid"
    >
      {title}
      {step ? <span className="sr-only"> Step {step} of 3</span> : null}
    </h3>
  );
}

function PasswordStep({
  purpose,
  onDone,
  onCancel,
}: {
  purpose: 'setup' | 'codes' | 'off';
  onDone: (password: string, result: unknown) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [pending, setPending] = useState(false);
  const form = useForm({
    defaultValues: { password: '' },
    validators: { onSubmit: startTwoFactorSetupInput },
    onSubmitInvalid: () => document.getElementById(`${id}-password`)?.focus(),
    onSubmit: async ({ value }) => {
      setPending(true);
      setFailure(null);
      const run =
        purpose === 'setup'
          ? () => startTwoFactorSetupAction({ password: value.password })
          : purpose === 'codes'
            ? () => newBackupCodesAction({ password: value.password })
            : () => turnOffTwoFactorAction({ password: value.password });
      const outcome = await callAction<unknown>(run);
      setPending(false);
      if (outcome.ok) {
        onDone(value.password, outcome.data);
        return;
      }
      setFailure(outcome.error);
      form.setFieldValue('password', '', { dontUpdateMeta: true, dontValidate: true });
      requestAnimationFrame(() => document.getElementById(`${id}-password`)?.focus());
    },
  });
  const off = purpose === 'off';
  return (
    <form
      ref={formRef}
      noValidate
      className="mt-4 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      {failure && !fieldError(failure, 'password') ? (
        <FormAlert variant="error">{failure.message}</FormAlert>
      ) : null}
      <form.Field name="password">
        {(field) => {
          const error = visibleError(
            field.state.meta,
            form.state.submissionAttempts > 0,
            fieldError(failure, 'password') ??
              (failure?.code === 'INVALID_PASSWORD' || failure?.code === 'INVALID_CREDENTIALS'
                ? failure.message
                : null),
          );
          return (
            <FieldShell id={`${id}-password`} label="Password" error={error}>
              {(control) => (
                <PasswordInput
                  {...control}
                  name="password"
                  autoComplete="current-password"
                  value={field.state.value}
                  onChange={(event) => {
                    field.handleChange(event.target.value);
                    setFailure(null);
                  }}
                  onBlur={blurField(field.handleBlur)}
                />
              )}
            </FieldShell>
          );
        }}
      </form.Field>
      <div className="flex flex-wrap gap-3">
        <SubmitButton
          pending={pending}
          pendingLabel={off ? 'Turning off…' : 'Checking…'}
          size="touch"
          variant={off ? 'danger' : 'default'}
        >
          {off ? 'Turn off' : 'Continue'}
        </SubmitButton>
        <Button type="button" variant="ghost" size="touch" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function CopyButton({ text, label, done }: { text: string; label: string; done: string }) {
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setFailed(false);
      announce(done);
    } catch {
      setFailed(true);
      announce("Couldn't copy. Select the codes and copy them.");
    }
  };
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="touch"
        className="bg-white"
        onClick={() => void copy()}
      >
        <Copy className="size-4" aria-hidden />
        {label}
      </Button>
      {failed ? (
        <p className="w-full text-body-5 text-destructive">
          Couldn&apos;t copy. Select the codes and copy them.
        </p>
      ) : null}
    </>
  );
}

function ScanStep({
  qr,
  keyWords,
  onDone,
  onCancel,
}: {
  qr: boolean[][];
  keyWords: string;
  onDone: (codes: string[]) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [pending, setPending] = useState(false);
  const form = useForm({
    defaultValues: { code: '' },
    validators: { onSubmit: confirmTwoFactorInput },
    onSubmitInvalid: () => document.getElementById(`${id}-code`)?.focus(),
    onSubmit: async ({ value }) => {
      setPending(true);
      setFailure(null);
      // Turning it on rotates the session, which may draw the card again: the codes must survive.
      startTwoFactorRotation();
      const outcome = await callAction(() => confirmTwoFactorAction({ code: value.code }));
      setPending(false);
      if (outcome.ok) {
        onDone(outcome.data.backupCodes);
        return;
      }
      setFailure(outcome.error);
      requestAnimationFrame(() => {
        const input = document.getElementById(`${id}-code`);
        if (input instanceof HTMLInputElement) {
          input.focus();
          input.select();
        }
      });
    },
  });
  const locked = failure?.code === 'RATE_LIMITED';
  const key = (
    <div>
      <p className="text-body-5 text-neutral-3">
        <span className="md:hidden">On this phone? Copy the key into your app.</span>
        <span className="max-md:hidden">
          Can&apos;t scan it, or setting up on this phone? Enter this key:
        </span>
      </p>
      <p className="mt-1 font-mono text-body-3 tracking-wider text-neutral-1 tabular-nums [overflow-wrap:anywhere]">
        {keyWords}
      </p>
      <div className="mt-2 flex flex-wrap gap-3">
        <CopyButton text={keyWords.replaceAll(' ', '')} label="Copy key" done="Key copied." />
      </div>
    </div>
  );
  return (
    <div className="mt-4 space-y-4">
      <p className="text-body-4 text-neutral-1">
        Open your authenticator app (for example Google Authenticator, 1Password or Microsoft
        Authenticator) and scan this code.
      </p>
      {/* At 375 the key comes first: the QR is for a second device (design 5). */}
      <div className="flex flex-col gap-4 md:flex-col-reverse">
        <div className="md:hidden">{key}</div>
        <QrCode grid={qr} label="QR code for your authenticator app" />
      </div>
      <div className="max-md:hidden">{key}</div>
      <form
        noValidate
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <form.Field name="code">
          {(field) => {
            const error = visibleError(
              field.state.meta,
              form.state.submissionAttempts > 0,
              failure ? (fieldError(failure, 'code') ?? failure.message) : null,
            );
            return (
              <FieldShell id={`${id}-code`} label="6-digit code from the app" error={error}>
                {(control) => (
                  <Input
                    {...control}
                    name="code"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    maxLength={9}
                    disabled={locked}
                    value={field.state.value}
                    onChange={(event) => {
                      field.handleChange(event.target.value);
                      setFailure(null);
                    }}
                    onBlur={blurField(field.handleBlur)}
                    className="h-14 text-center text-title-2 font-medium tracking-[0.35em] tabular-nums md:max-w-[320px]"
                  />
                )}
              </FieldShell>
            );
          }}
        </form.Field>
        <div className="flex flex-wrap gap-3">
          <SubmitButton pending={pending} pendingLabel="Checking…" blocked={locked} size="touch">
            Turn on
          </SubmitButton>
          <Button type="button" variant="ghost" size="touch" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}

function CodesStep({
  codes,
  renewed,
  onDone,
}: {
  codes: string[];
  renewed: boolean;
  onDone: () => void;
}) {
  const id = useId();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const download = () => {
    const blob = new Blob([`${codes.join('\n')}\n`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'foodz-backup-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="mt-4 space-y-4">
      <p className="text-body-4 text-neutral-1">
        If you can&apos;t use your app, each code lets you sign in once. You won&apos;t see them
        again.
      </p>
      {renewed ? (
        <p className="text-body-5 font-medium text-neutral-1">
          Your old backup codes stop working now.
        </p>
      ) : null}
      <ol
        aria-label="Backup codes"
        className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-xl bg-neutral-7 p-4 font-mono text-body-3 text-neutral-1 tabular-nums"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-3">
        <CopyButton text={codes.join('\n')} label="Copy backup codes" done="Backup codes copied." />
        <Button
          type="button"
          variant="outline"
          size="touch"
          className="bg-white"
          onClick={download}
        >
          <Download className="size-4" aria-hidden />
          Download backup codes
        </Button>
      </div>
      <TickRow
        id={`${id}-saved`}
        checked={saved}
        invalid={Boolean(error)}
        describedBy={error ? `${id}-error` : undefined}
        onChange={(next) => {
          setSaved(next);
          setError(null);
        }}
      >
        I&apos;ve saved my backup codes
      </TickRow>
      {error ? (
        <p id={`${id}-error`} className="text-body-5 font-medium text-destructive">
          {error}
        </p>
      ) : null}
      {/* Acceptance N2: never a greyed-out button with no reason; pressing it early says why. */}
      <Button
        type="button"
        size="touch"
        onClick={() => {
          if (!saved) {
            setError("Tick the box once you've saved your codes.");
            document.getElementById(`${id}-saved`)?.focus();
            return;
          }
          onDone();
        }}
      >
        Done
      </Button>
      {renewed ? null : (
        <p className="text-body-5 text-neutral-3">
          Two-factor sign-in is on. Save the codes before you leave this page.
        </p>
      )}
    </div>
  );
}

export function TwoFactorCard() {
  const account = useAccount();
  const router = useRouter();
  const state = account.twoFactor;
  const owner = account.id;
  const [step, setStepState] = useState<Step>(
    () => carriedTwoFactorStep(owner) ?? { kind: 'idle' },
  );
  const setStep = (next: Step) => {
    carryTwoFactorStep(owner, carriedOf(next));
    setStepState(next);
  };
  // Security S1: the step is kept while the card shows it, and goes with the card (sign-out and
  // sign-in are client-side, so the page never goes), except during the session's rotation.
  useEffect(() => {
    const kept = carriedOf(step);
    if (kept) carryTwoFactorStep(owner, kept);
    return () => forgetTwoFactorStepOnUnmount();
  }, [owner, step]);
  const [result, setResult] = useState<{ text: string; staff: boolean } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const stepRef = useRef<HTMLHeadingElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  // Staff from the account's role, not a snapshot: the card may be drawn again mid-setup
  // (review S6), and new staff must still end on "Go to staff tools".
  const staffSetUp = account.isStaff;

  // Arriving at #two-factor (the staff gate's link) focuses the card's heading.
  useEffect(() => {
    if (window.location.hash === '#two-factor') headingRef.current?.focus();
  }, []);

  // Each step's heading takes focus (design 5).
  const stepKind = step.kind;
  useEffect(() => {
    if (stepKind !== 'idle') stepRef.current?.focus();
  }, [stepKind]);
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);

  useMotion(
    (motion) => {
      if (!bodyRef.current || stepKind === 'idle' || motion.reduced) return;
      motion.from(bodyRef.current, { opacity: 0, duration: 0.15, ease: 'power2.out' });
    },
    { scope: bodyRef, dependencies: [stepKind] },
  );

  const cancel = () => {
    setStep({ kind: 'idle' });
    requestAnimationFrame(() => (openerRef.current ?? headingRef.current)?.focus());
  };
  const open =
    (purpose: 'setup' | 'codes' | 'off') => (event: React.MouseEvent<HTMLButtonElement>) => {
      openerRef.current = event.currentTarget;
      setResult(null);
      setStep({ kind: 'password', purpose });
    };

  let body: React.ReactNode = null;
  if (account.isDemo) {
    body = <p className="mt-3 text-body-5 text-neutral-3">Not available on the demo account.</p>;
  } else if (step.kind === 'password') {
    body = (
      <div ref={bodyRef} className="mt-4">
        <StepHeading
          title={step.purpose === 'off' ? 'Turn off two-factor sign-in?' : STEP_TITLES.password}
          step={step.purpose === 'setup' ? 1 : null}
          headingRef={stepRef}
        />
        <PasswordStep
          purpose={step.purpose}
          onCancel={cancel}
          onDone={(_, data) => {
            if (step.purpose === 'setup' && isSetup(data)) {
              setStep({ kind: 'scan', qr: data.qr, keyWords: data.keyWords });
            } else if (step.purpose === 'codes' && hasCodes(data)) {
              setStep({ kind: 'codes', codes: data.backupCodes, renewed: true });
            } else {
              setStep({ kind: 'idle' });
              announce('Two-factor sign-in is off.');
              router.refresh();
              requestAnimationFrame(() => headingRef.current?.focus());
            }
          }}
        />
      </div>
    );
  } else if (step.kind === 'scan') {
    body = (
      <div ref={bodyRef} className="mt-4">
        <StepHeading title={STEP_TITLES.scan} step={2} headingRef={stepRef} />
        <ScanStep
          qr={step.qr}
          keyWords={step.keyWords}
          onCancel={cancel}
          onDone={(codes) => setStep({ kind: 'codes', codes, renewed: false })}
        />
      </div>
    );
  } else if (step.kind === 'codes') {
    body = (
      <div ref={bodyRef} className="mt-4">
        <StepHeading
          title={STEP_TITLES.codes}
          step={step.renewed ? null : 3}
          headingRef={stepRef}
        />
        <CodesStep
          codes={step.codes}
          renewed={step.renewed}
          onDone={() => {
            const renewed = step.renewed;
            setStep({ kind: 'idle' });
            if (!renewed) {
              setResult({
                staff: staffSetUp,
                text: staffSetUp
                  ? 'Two-factor sign-in is on. You can use staff tools now.'
                  : "Two-factor sign-in is on. We'll ask for a code when you sign in.",
              });
            }
            router.refresh();
            if (renewed) requestAnimationFrame(() => headingRef.current?.focus());
          }}
        />
      </div>
    );
  } else if (state.needsPassword) {
    body = (
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <p className="text-body-5 text-neutral-3">
          Two-factor sign-in needs a password. Set one first.
        </p>
        <Button asChild variant="outline" size="touch" className="bg-white">
          <Link href="/account/security#password">Set a password</Link>
        </Button>
      </div>
    );
  } else if (state.on) {
    body = (
      <div className="mt-3 space-y-3">
        <p className="flex flex-wrap items-center gap-3">
          <Badge variant="success">
            <Check aria-hidden />
            On
          </Badge>
          <span className="text-body-5 text-neutral-3">
            You enter a code from your authenticator app when you sign in.
          </span>
        </p>
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            onClick={open('codes')}
          >
            Get new backup codes
          </Button>
          {state.canTurnOff ? (
            <Button
              type="button"
              variant="outline"
              size="touch"
              className="border-destructive bg-white text-destructive hover:bg-tag-4-bg hover:text-destructive"
              onClick={open('off')}
            >
              Turn off
            </Button>
          ) : null}
        </div>
        {state.canTurnOff ? null : (
          <p className="text-body-5 text-neutral-3">Staff accounts must keep two-factor sign-in.</p>
        )}
      </div>
    );
  } else if (state.staffMustSetUp) {
    body = (
      <div className="mt-3 rounded-xl border-l-4 border-l-warning-strong bg-tag-6-bg p-4 text-body-4 text-neutral-1">
        <p className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning-strong" aria-hidden />
          Staff tools need two-factor sign-in. Set it up to use them.
        </p>
        <Button type="button" size="touch" className="mt-3" onClick={open('setup')}>
          Set up two-factor sign-in
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Badge variant="neutral">Off</Badge>
        <span className="text-body-5 text-neutral-3">
          Add a code from an authenticator app each time you sign in.
        </span>
        <Button
          type="button"
          variant="outline"
          size="touch"
          className="bg-white"
          onClick={open('setup')}
        >
          Turn on
        </Button>
      </div>
    );
  }

  return (
    <SettingsCard id="two-factor" title="Two-factor sign-in" headingRef={headingRef}>
      {result ? (
        <div ref={resultRef} tabIndex={-1} className="mt-3 focus:outline-none">
          <FormAlert
            variant="success"
            action={
              result.staff ? (
                <Button asChild size="touch">
                  <Link href="/admin">Go to staff tools</Link>
                </Button>
              ) : undefined
            }
          >
            {result.text}
          </FormAlert>
        </div>
      ) : null}
      {body}
    </SettingsCard>
  );
}

const isSetup = (value: unknown): value is { qr: boolean[][]; keyWords: string } =>
  typeof value === 'object' && value !== null && 'qr' in value && 'keyWords' in value;
const hasCodes = (value: unknown): value is { backupCodes: string[] } =>
  typeof value === 'object' && value !== null && 'backupCodes' in value;

/**
 * Staff see the two-factor card first on the page (design 5). The cards are keyed, so React
 * moves them rather than drawing them again, and the order follows the role, which doesn't
 * change mid-setup, so the card never jumps while a code is being confirmed (review S6).
 */
export function SecurityCards({
  password,
  twoFactor,
}: {
  password: React.ReactNode;
  twoFactor: React.ReactNode;
}) {
  const account = useAccount();
  const cards = [
    <Fragment key="password">{password}</Fragment>,
    <Fragment key="two-factor">{twoFactor}</Fragment>,
  ];
  return <>{account.isStaff ? cards.toReversed() : cards}</>;
}
