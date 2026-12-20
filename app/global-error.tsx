'use client';

import './globals.css';
import { useEffect } from 'react';
import { errorReference } from '@/lib/error-reference';
import { fontVariables } from '@/lib/fonts';

/*
 * The root layout itself failed (S H6), so this page brings its own document and leans on
 * nothing the layout sets up: no providers, no session, no data, no shared components. Plain
 * links do a full page load, which starts the app again from scratch.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const reference = errorReference(error);
  return (
    <html lang="en" className={fontVariables}>
      <body className="flex min-h-dvh flex-col bg-neutral-8 font-poppins text-neutral-2 antialiased">
        <title>Something went wrong | Foodz</title>
        <header className="border-b border-neutral-6">
          <div className="mx-auto flex w-full max-w-7xl items-center px-4 py-3 md:px-8">
            {/* oxlint-disable-next-line nextjs/no-html-link-for-pages -- a full load starts the app again */}
            <a href="/" aria-label="Foodz home" className="inline-flex min-h-11 items-center">
              {/* oxlint-disable-next-line nextjs/no-img-element -- no image optimiser without the app */}
              <img src="/Logo/logo.svg" alt="" width={140} height={40} className="h-8 w-auto" />
            </a>
          </div>
        </header>
        <main
          id="main"
          className="mx-auto flex w-full max-w-sm flex-1 flex-col items-center px-4 py-15 text-center md:py-20"
        >
          {/* oxlint-disable-next-line nextjs/no-img-element -- no image optimiser without the app */}
          <img
            src="/illustrations/warning.svg"
            alt=""
            width={200}
            height={200}
            className="size-40 object-contain md:size-50"
          />
          <h1 className="mt-6 font-heading text-h4 text-balance md:text-h3">
            Something went wrong on our side
          </h1>
          <p className="mt-3 text-body-4 text-neutral-3">
            Please try again in a moment.
            {reference ? ' If it keeps happening, call us and quote the reference below.' : ''}
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={retry}
              className="inline-flex h-11 min-w-11 items-center justify-center rounded-lg border border-brand-strong bg-neutral-8 px-4 text-button-1 font-medium text-brand-strong outline-none hover:bg-neutral-7 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-strong"
            >
              Try again
            </button>
            {/* oxlint-disable-next-line nextjs/no-html-link-for-pages -- a full load starts the app again */}
            <a
              href="/"
              className="inline-flex h-11 min-w-11 items-center justify-center rounded-lg px-4 text-button-1 font-medium text-neutral-2 outline-none hover:bg-neutral-7 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-strong"
            >
              Go home
            </a>
          </div>
          {reference ? (
            <p className="mt-6 text-body-5 text-neutral-3">
              Reference{' '}
              <code className="rounded bg-neutral-7 px-1.5 py-0.5 font-mono text-neutral-2 select-all">
                {reference}
              </code>
            </p>
          ) : null}
        </main>
      </body>
    </html>
  );
}
