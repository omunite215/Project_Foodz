'use client';

import { Check, Info, Ticket, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Quote } from '@/server/modules/cart/schema';
import { Button } from '@/components/ui/button';
import { announce } from '@/lib/announce';
import { useCartActions } from '@/lib/data/cart';
import { formatPrice } from '@/lib/format';
import { creditLeftoverWords } from '@/lib/help-text';

/*
 * "Your store credit" in the cart (F10 design 1.20): her available credits as offer rows with
 * "Apply", biggest first; the applied one as a chip that never shows the code; the leftover and
 * held lines; and F3's one-code compare when a promo is already applied (U6).
 */

type Credit = Quote['credits'][number];

const sourceLine = (credit: Credit) =>
  [
    credit.sourceOrderNumber ? `From order ${credit.sourceOrderNumber}` : 'Foodz credit',
    credit.expiresOnWords ? `expires ${credit.expiresOnWords}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

/**
 * S5.4: a credit bigger than the food says what happens to the rest, in the cart and at checkout
 * (design 1.20, "Checkout").
 */
export function CreditLeftover({
  credit,
  className = 'mt-2',
}: {
  credit: { cents: number; leftoverCents: number | null } | null | undefined;
  className?: string;
}) {
  if (!credit?.leftoverCents) return null;
  return (
    <p className={`${className} flex gap-2 text-body-5 text-neutral-2`}>
      <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
      {creditLeftoverWords(credit.cents, credit.leftoverCents)}
    </p>
  );
}

export function CartCredits({ quote, code }: { quote: Quote; code: string | null }) {
  const cart = useCartActions();
  const [compare, setCompare] = useState<Credit | null>(null);
  const compareRef = useRef<HTMLHeadingElement>(null);
  const applied = quote.promo?.credit ?? null;
  const said = useRef<string | null>(null);

  // F3's applied announcement, in credit words.
  useEffect(() => {
    if (applied && said.current !== applied.creditId) {
      said.current = applied.creditId;
      announce(`Your ${formatPrice(applied.cents)} credit is applied.`);
    }
    if (!applied) said.current = null;
  }, [applied]);

  if (quote.credits.length === 0 && !applied) return null;
  const others = quote.credits.filter((credit) => credit.id !== applied?.creditId);
  const promoSaves = quote.promo && !quote.promo.credit ? quote.promo.amountCents : 0;

  const apply = (credit: Credit) => {
    if (code) {
      setCompare(credit);
      requestAnimationFrame(() => compareRef.current?.focus());
      return;
    }
    cart.setCredit(credit.id);
  };

  return (
    <section aria-labelledby="credit-title" className="mt-6">
      <h3 id="credit-title" className="text-body-3 font-semibold text-neutral-1">
        Your store credit
      </h3>
      {applied ? (
        <div className="mt-3">
          <div className="flex items-center gap-3 rounded-lg border-2 border-brand-strong bg-brand-soft p-3">
            <Ticket className="size-5 shrink-0 text-brand-strong" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-body-4 font-semibold text-neutral-1">Store credit</p>
              <p className="text-body-5 text-neutral-2 tabular-nums">
                {formatPrice(applied.cents)}
                {applied.sourceOrderNumber ? ` · from order ${applied.sourceOrderNumber}` : ''}
              </p>
            </div>
            <span className="inline-flex items-center gap-1 text-body-5 font-medium text-neutral-1">
              <Check className="size-4 text-brand-strong" aria-hidden />
              Applied
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-touch"
              aria-label="Remove store credit"
              onClick={() => cart.setCredit(null)}
            >
              <X className="size-4" aria-hidden />
            </Button>
          </div>
          <CreditLeftover credit={applied} />
        </div>
      ) : null}
      {others.length > 0 ? (
        <ul className="mt-3 space-y-3">
          {others.map((credit) => (
            <li
              key={credit.id}
              className="flex items-start gap-3 rounded-lg border border-neutral-6 bg-white p-3"
            >
              <span
                className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft"
                aria-hidden
              >
                <Ticket className="size-5 text-brand-strong" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-body-4 font-semibold text-neutral-1 tabular-nums">
                  {formatPrice(credit.cents)} credit
                </p>
                <p className="text-body-5 text-neutral-3">{sourceLine(credit)}</p>
                {credit.hold ? (
                  <p className="mt-1 text-body-5 text-neutral-2">
                    Your {formatPrice(credit.cents)} store credit is on hold for your unpaid order{' '}
                    {credit.hold.orderNumber}. It frees up if that order isn&apos;t paid within 15
                    minutes.
                  </p>
                ) : null}
              </div>
              {credit.hold || applied ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="touch"
                  className="bg-white"
                  aria-label={`Apply ${formatPrice(credit.cents)} credit`}
                  onClick={() => apply(credit)}
                >
                  Apply
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {compare && code ? (
        <div className="mt-3 rounded-lg border border-neutral-6 bg-white p-4">
          <h4
            ref={compareRef}
            tabIndex={-1}
            className="text-body-3 font-semibold text-neutral-1 focus:outline-none"
          >
            One code per order
          </h4>
          <p className="mt-1 text-body-4 text-neutral-2">
            Use your {formatPrice(compare.cents)} credit instead of {code}? You can use one code per
            order. You&apos;d save {formatPrice(compare.wouldSaveCents)} instead of{' '}
            {formatPrice(promoSaves)}.
          </p>
          <div className="mt-3 flex flex-wrap gap-3">
            {(compare.wouldSaveCents >= promoSaves
              ? (['credit', 'code'] as const)
              : (['code', 'credit'] as const)
            ).map((side, index) =>
              side === 'credit' ? (
                <Button
                  key={side}
                  type="button"
                  size="touch"
                  variant={index === 0 ? 'default' : 'outline'}
                  className={index === 0 ? undefined : 'bg-white'}
                  onClick={() => {
                    cart.setCredit(compare.id);
                    setCompare(null);
                  }}
                >
                  Use credit
                </Button>
              ) : (
                <Button
                  key={side}
                  type="button"
                  size="touch"
                  variant={index === 0 ? 'default' : 'outline'}
                  className={index === 0 ? undefined : 'bg-white'}
                  onClick={() => setCompare(null)}
                >
                  Keep {code}
                </Button>
              ),
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
