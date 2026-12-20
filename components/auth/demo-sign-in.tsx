'use client';

import { Bike, LayoutDashboard, ShoppingBag } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { demoSignInAction } from '@/server/modules/auth/actions';
import type { DemoSide } from '@/server/modules/auth/schema';
import { FormAlert } from '@/components/forms/form-alert';
import { focusThenAnnounce } from '@/components/forms/feedback';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { postAuthEvent } from '@/lib/auth-channel';
import { returnRoute } from '@/lib/auth-links';

const SIDES: { side: DemoSide; label: string; who: string; icon: typeof Bike }[] = [
  {
    side: 'customer',
    label: 'Order as a customer',
    who: 'Dana, the demo customer',
    icon: ShoppingBag,
  },
  { side: 'partner', label: 'Deliver as a courier', who: 'Riley, the demo courier', icon: Bike },
  {
    side: 'admin',
    label: 'Look around the kitchen',
    who: 'The demo admin, read-only',
    icon: LayoutDashboard,
  },
];

/**
 * "Try the demo" (F19 D5): one button per side signs in as that side's shared demo account, so
 * nobody has to copy the password out of `.env`. Shown only where DEMO_SIGN_IN is on (never on a
 * production deployment); the server checks again on every press.
 */
export function DemoSignIn() {
  const router = useRouter();
  const headingId = useId();
  const alertId = useId();
  const [pending, setPending] = useState<DemoSide | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function signInAs(side: DemoSide) {
    if (pending) return;
    setPending(side);
    setFailure(null);
    const outcome = await callAction(() => demoSignInAction({ side }));
    if (outcome.ok) {
      postAuthEvent('signed-in');
      router.replace(returnRoute(outcome.data.redirectTo));
      focusThenAnnounce('main', 'Signed in');
      return;
    }
    setPending(null);
    setFailure(outcome.error.message);
    announce(outcome.error.message);
  }

  return (
    <section
      aria-labelledby={headingId}
      className="mt-10 rounded-2xl border border-neutral-6 bg-neutral-8 p-5 md:p-6"
    >
      <h2 id={headingId} className="text-body-2 font-semibold text-neutral-1">
        Try the demo
      </h2>
      <p className="mt-2 text-body-4 text-neutral-3">
        Sign in as a shared demo account. Other visitors use them too, and changes to the account
        itself are turned off.
      </p>
      {failure ? (
        <FormAlert id={alertId} variant="error" className="mt-4">
          {failure}
        </FormAlert>
      ) : null}
      <ul className="mt-4 grid gap-3">
        {SIDES.map(({ side, label, who, icon: Icon }) => (
          <li key={side}>
            <Button
              type="button"
              variant="outline"
              size="touch"
              aria-disabled={pending !== null || undefined}
              aria-describedby={failure ? alertId : undefined}
              onClick={() => void signInAs(side)}
              className="h-auto min-h-14 w-full justify-start gap-3 py-2 text-left whitespace-normal"
            >
              <Icon className="size-5 shrink-0 text-brand-strong" aria-hidden />
              <span className="flex flex-col">
                <span className="text-button-1 font-medium text-neutral-1">
                  {pending === side ? 'Signing in…' : label}
                </span>
                <span className="text-body-5 font-normal text-neutral-3">{who}</span>
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
