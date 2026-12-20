'use client';

import { Check, Copy, House } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { errorReference } from '@/lib/error-reference';
import { ErrorState } from './error-state';

/**
 * A whole page failed on our side (the site's 500, S H6): the warning picture, "Try again", a way
 * home, and the error's reference to read out to support. Never a stack trace or the error's own
 * words, which can hold details the visitor should not see.
 */
export function ServerError({
  error,
  retry,
  homeHref = '/',
  homeLabel = 'Go home',
}: {
  error: unknown;
  retry: () => void;
  homeHref?: Route;
  homeLabel?: string;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const reference = errorReference(error);
  return (
    <ErrorState
      titleAs="h1"
      title="Something went wrong on our side"
      description={
        reference
          ? 'Please try again in a moment. If it keeps happening, call us and quote the reference below.'
          : 'Please try again in a moment.'
      }
      onRetry={retry}
      secondaryAction={
        <Button asChild size="touch" variant="ghost">
          <Link href={homeHref}>
            <House className="size-4" aria-hidden />
            {homeLabel}
          </Link>
        </Button>
      }
      footnote={reference ? <ErrorReference reference={reference} /> : undefined}
    />
  );
}

function ErrorReference({ reference }: { reference: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(reference);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The clipboard is blocked: the reference stays on screen to copy by hand.
    }
  }
  return (
    <div className="flex flex-col items-center gap-2">
      <p className="text-body-5 text-neutral-3">
        Reference{' '}
        <code className="rounded bg-neutral-7 px-1.5 py-0.5 font-mono text-neutral-2 select-all">
          {reference}
        </code>
      </p>
      <Button type="button" variant="ghost" size="touch" onClick={() => void copy()}>
        {copied ? (
          <Check className="size-4" aria-hidden />
        ) : (
          <Copy className="size-4" aria-hidden />
        )}
        {copied ? 'Copied' : 'Copy reference'}
      </Button>
      <output className="sr-only">{copied ? 'Reference copied' : ''}</output>
    </div>
  );
}
