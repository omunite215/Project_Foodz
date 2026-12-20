'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { useFormStatus } from 'react-dom';
import { submitUnsubscribe } from '@/server/modules/notifications/actions';
import { useSlowPending } from '@/components/forms/submit-button';
import { Button } from '@/components/ui/button';

/*
 * The unsubscribe page's one card (F17 design 5.2, contract 7.2): opening it changes nothing;
 * the one button posts a plain form, so it works before scripts and answers with the done
 * words. No second step, no survey, no "stay subscribed" button.
 */

export type UnsubscribeView =
  | {
      state: 'ready';
      heading: string;
      body: string;
      button: string;
      maskedTo: string;
      spoken: string;
      /** The last press didn't go through (security review L1): say so, keep the button. */
      failed?: boolean;
    }
  /** Sign in, then the settings where the list can be turned back on. */
  | { state: 'done'; heading: string; signIn: Route }
  | { state: 'test' }
  | { state: 'bad' }
  | { state: 'limited'; message: string };

function SendButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  const slow = useSlowPending(pending);
  return (
    <Button
      type="submit"
      size="touch"
      aria-busy={pending || undefined}
      className="w-full md:w-auto"
    >
      {slow ? 'Unsubscribing…' : label}
    </Button>
  );
}

export function UnsubscribeCard({ token, view }: { token: string; view: UnsubscribeView }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusOnArrival = view.state !== 'ready';

  useEffect(() => {
    if (focusOnArrival) headingRef.current?.focus();
  }, [focusOnArrival]);

  const heading =
    view.state === 'ready' || view.state === 'done'
      ? view.heading
      : view.state === 'test'
        ? 'This is a test email, so nothing changed.'
        : view.state === 'bad'
          ? "This link isn't working."
          : 'Too many tries.';

  return (
    <div className="rounded-2xl border border-neutral-6 bg-white p-5 md:p-6">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-h4 text-balance text-neutral-2 focus:outline-none md:text-h3"
      >
        {heading}
      </h1>
      {view.state === 'ready' ? (
        <>
          <p className="mt-3 text-body-4 text-neutral-3">
            <span aria-hidden>{view.maskedTo}</span>
            <span className="sr-only">{view.spoken}</span> {view.body}
          </p>
          {view.failed ? (
            <p role="alert" className="mt-4 text-body-4 font-medium text-destructive">
              That didn&apos;t work, so your emails haven&apos;t changed. Try again.
            </p>
          ) : null}
          <form action={submitUnsubscribe} className="mt-6">
            <input type="hidden" name="token" value={token} />
            <SendButton label={view.button} />
          </form>
        </>
      ) : null}
      {view.state === 'done' ? (
        <>
          <p className="mt-3 text-body-4 text-neutral-3">
            Changed your mind? Sign in and turn it back on in your notification settings.
          </p>
          <Button asChild variant="outline" size="touch" className="mt-6 w-full md:w-auto">
            <Link href={view.signIn}>Sign in</Link>
          </Button>
        </>
      ) : null}
      {view.state === 'bad' ? (
        <>
          <p className="mt-3 text-body-4 text-neutral-3">
            Sign in to change your emails in your notification settings, or write to us from our{' '}
            <Link
              href="/contact"
              className="font-medium text-brand-strong underline underline-offset-4"
            >
              contact page
            </Link>
            .
          </p>
          <Button asChild variant="outline" size="touch" className="mt-6 w-full md:w-auto">
            <Link href="/sign-in">Sign in</Link>
          </Button>
        </>
      ) : null}
      {view.state === 'limited' ? (
        <p className="mt-3 text-body-4 text-neutral-3">{view.message}</p>
      ) : null}
    </div>
  );
}
