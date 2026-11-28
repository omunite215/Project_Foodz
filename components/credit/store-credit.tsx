'use client';

import { Check, Clock, Ticket } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { listMyCreditsAction } from '@/server/modules/support/actions';
import type { MyCredits } from '@/server/modules/support/schema';
import { AccountPageHead } from '@/components/account/settings-card';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { formatPrice } from '@/lib/format';
import {
  creditSourceWords,
  creditSpoken,
  orderPath,
  pastCreditWords,
  shortDay,
} from '@/lib/help-text';

/*
 * Store credit (F10 design 1.19): what's available, newest first, and what's been used, expired
 * or removed. The code is never shown: credit is applied from the cart by choosing it (S5.2).
 */

export function StoreCredit({
  initial,
  timeZone,
  orderLinks,
}: {
  initial: MyCredits | null;
  timeZone: string;
  /** Order numbers she can open, to their order pages. */
  orderLinks: Record<string, string>;
}) {
  const [credits, setCredits] = useState(initial);
  const [retrying, setRetrying] = useState(false);
  const orderLink = (number: string | null, text: string) => {
    const id = number ? orderLinks[number] : undefined;
    return id ? (
      <Link href={orderPath(id)} className="underline underline-offset-4">
        {text}
      </Link>
    ) : (
      text
    );
  };

  if (!credits) {
    return (
      <>
        <AccountPageHead title="Store credit" />
        <ErrorState
          title="Couldn't load your store credit."
          onRetry={() => {
            if (retrying) return;
            setRetrying(true);
            void callAction(() => listMyCreditsAction({})).then((outcome) => {
              setRetrying(false);
              if (outcome.ok) setCredits(outcome.data);
              return outcome.ok;
            });
          }}
        />
      </>
    );
  }
  if (credits.available.length === 0 && credits.past.length === 0) {
    return (
      <>
        <AccountPageHead title="Store credit" />
        <EmptyState
          illustration="orderFood"
          title="No store credit yet."
          description="If we refund a cash order, the credit shows up here."
          size="section"
          action={
            <Button asChild size="touch">
              <Link href="/menu">Browse the menu</Link>
            </Button>
          }
        />
      </>
    );
  }
  return (
    <>
      <AccountPageHead title="Store credit" />
      <div className="mt-6 rounded-2xl border border-neutral-6 bg-white p-5 md:p-6">
        <p className="text-body-1 text-neutral-1">
          <span className="text-h3 font-semibold tabular-nums">
            {formatPrice(credits.availableCents)}
          </span>{' '}
          available
        </p>
        <p className="mt-2 text-body-5 text-neutral-2">
          Apply it from your cart. Each credit is used on one order, and what&apos;s left over comes
          back as new credit.
        </p>
      </div>
      {credits.available.length > 0 ? (
        <section aria-labelledby="credits-yours" className="mt-8">
          <h2 id="credits-yours" className="text-body-3 font-semibold text-neutral-1">
            Your credits
          </h2>
          <ul className="mt-3 divide-y divide-neutral-6 rounded-2xl border border-neutral-6 bg-white">
            {credits.available.map((credit) => (
              <li
                key={credit.id}
                aria-label={creditSpoken(credit)}
                className="flex flex-wrap items-start gap-x-3 gap-y-2 p-4 md:p-5"
              >
                <span
                  className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft"
                  aria-hidden
                >
                  <Ticket className="size-5 text-brand-strong" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-body-3 font-semibold text-neutral-1 tabular-nums">
                    {formatPrice(credit.cents)}
                  </p>
                  <p className="text-body-5 text-neutral-3">
                    {credit.sourceOrderNumber && !credit.parent
                      ? orderLink(
                          credit.sourceOrderNumber,
                          `From order ${credit.sourceOrderNumber}`,
                        )
                      : creditSourceWords(credit).split(' · ')[0]}
                    {` · expires ${credit.expiresOnWords}`}
                  </p>
                </div>
                {credit.hold ? (
                  <span className="inline-flex h-6 items-center gap-1 rounded-md bg-tag-6-bg px-2 text-caption font-medium text-neutral-1 max-md:ml-13 md:self-center">
                    <Clock className="size-3 text-warning-strong" aria-hidden />
                    On hold for order {credit.hold.orderNumber}
                  </span>
                ) : (
                  <span className="inline-flex h-6 items-center gap-1 rounded-md bg-brand-soft px-2 text-caption font-medium text-neutral-1 max-md:ml-13 md:self-center">
                    <Check className="size-3 text-brand-strong" aria-hidden />
                    Available
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {credits.past.length > 0 ? (
        <section aria-labelledby="credits-past" className="mt-8">
          <h2 id="credits-past" className="text-body-3 font-semibold text-neutral-1">
            Past credits
          </h2>
          <ul className="mt-3 divide-y divide-neutral-6 rounded-2xl border border-neutral-6 bg-white">
            {credits.past.map((credit) => (
              <li key={credit.id} className="flex items-start gap-3 p-4 md:p-5">
                <span
                  className="flex size-10 shrink-0 items-center justify-center rounded-full bg-neutral-7"
                  aria-hidden
                >
                  <Ticket className="size-5 text-neutral-3" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-body-3 font-semibold text-neutral-1 tabular-nums">
                    {formatPrice(credit.cents)}
                  </p>
                  <p className="text-body-5 text-neutral-3">
                    {credit.state === 'used' && credit.orderNumber
                      ? orderLink(credit.orderNumber, `Used on order ${credit.orderNumber}`)
                      : pastCreditWords(credit, (iso) => shortDay(iso, timeZone))}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
