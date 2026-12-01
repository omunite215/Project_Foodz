'use client';

import { Phone, Wallet } from 'lucide-react';
import Link from 'next/link';
import { createContext, type ReactNode, use, useEffect, useMemo, useRef, useState } from 'react';
import { banScreenAction } from '@/server/modules/users/actions';
import type { BanScreen as BanScreenData } from '@/server/modules/users/schema';
import { Dock, PartnerFrame, PlainHeader } from '@/components/partner/shell';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { forgetEmail } from '@/lib/email-handoff';
import { inertOutside } from '@/lib/inert-outside';
import { useMotion } from '@/lib/motion';
import { cn } from '@/lib/utils';

/*
 * The ban screen (F11 design 6.2, 7.4, S1.2 to S1.4, P76): the sign-in form is replaced in place
 * when the right password (or Google) meets a suspended account. The details live only in this
 * component's state: never in the address, the browser's storage or a cached page, and they go on
 * `pagehide`. It never names a staff member, a note, a case, a courier or an order, and it never
 * says "ban". A partner signing in from the app sees it in the partner frame and theme.
 */

export interface StorePhone {
  display: string;
  tel: string;
}

const ShowBanScreen = createContext<{
  show: (ban: BanScreenData) => void;
  /** The form came back from "Sign in with another account": Email takes focus. */
  fresh: boolean;
} | null>(null);

/** What the sign-in form calls when the server answers ACCOUNT_SUSPENDED with the details. */
export function useShowBanScreen() {
  return use(ShowBanScreen);
}

const isBanScreen = (value: unknown): value is BanScreenData =>
  typeof value === 'object' &&
  value !== null &&
  'since' in value &&
  'sinceWords' in value &&
  'untilWords' in value &&
  'kind' in value;

export const banScreenOf = (details: Record<string, unknown> | undefined) =>
  isBanScreen(details?.ban) ? details.ban : null;

const TITLES = {
  storefront: 'Your account is suspended | Foodz',
  partner: 'Your account is suspended | Foodz Partner',
} as const;

/**
 * Holds the sign-in page and, once a suspended account signs in, the ban screen instead. After
 * Google, the server's single-use answer is read once (S4.3).
 */
export function BanScreenSwitch({
  children,
  callbackUrl,
  partnerTheme,
  googleSuspended,
  phone,
}: {
  children: ReactNode;
  callbackUrl: string;
  /** The partner app's theme cookie, for the partner frame (design 7.4). */
  partnerTheme: 'light' | 'dark' | 'system';
  /** Google came back with `error=BANNED_USER`: read the one-time answer. */
  googleSuspended: boolean;
  phone: StorePhone;
}) {
  const [ban, setBan] = useState<BanScreenData | null>(null);
  const [formKey, setFormKey] = useState(0);
  const tone = callbackUrl.startsWith('/partner') ? 'partner' : 'storefront';

  // The answer is single use: asked once, even when effects run twice in development.
  const asked = useRef(false);
  useEffect(() => {
    if (!googleSuspended || asked.current) return;
    asked.current = true;
    void callAction(() => banScreenAction()).then((outcome) => {
      if (outcome.ok && outcome.data) setBan(outcome.data);
      return null;
    });
  }, [googleSuspended]);
  const context = useMemo(() => ({ show: setBan, fresh: formKey > 0 }), [formKey]);

  // S1.4: a reload, Back or the page leaving drops the details. The email the form carried
  // goes too, so nothing of the suspended account stays in this browser (D15).
  useEffect(() => {
    if (!ban) return undefined;
    forgetEmail();
    const before = document.title;
    document.title = TITLES[tone];
    const drop = () => setBan(null);
    window.addEventListener('pagehide', drop);
    return () => {
      window.removeEventListener('pagehide', drop);
      document.title = before;
    };
  }, [ban, tone]);

  return (
    <ShowBanScreen value={context}>
      {ban ? (
        <BanScreenView
          ban={ban}
          tone={tone}
          partnerTheme={partnerTheme}
          phone={phone}
          onAnother={() => {
            // D15: a shared laptop doesn't keep the details or the email on screen.
            forgetEmail();
            setBan(null);
            setFormKey((key) => key + 1);
          }}
        />
      ) : (
        <div key={formKey}>{children}</div>
      )}
    </ShowBanScreen>
  );
}

/** A date with its long spoken form for screen readers (S7.2). */
function DateValue({
  short,
  spoken,
  className,
}: {
  short: string;
  spoken: string;
  className: string;
}) {
  return (
    <dd className={className}>
      <span aria-hidden>{short}</span>
      <span className="sr-only">{spoken}</span>
    </dd>
  );
}

function Facts({ ban, tone }: { ban: BanScreenData; tone: 'storefront' | 'partner' }) {
  const label =
    tone === 'partner'
      ? 'text-body-5 font-medium text-muted-foreground'
      : 'text-body-5 font-medium text-neutral-3';
  const value =
    tone === 'partner' ? 'mt-0.5 text-body-3 text-strong' : 'mt-0.5 text-body-3 text-neutral-1';
  return (
    <dl className="space-y-4">
      <div>
        <dt className={label}>Since</dt>
        <DateValue short={ban.sinceWords} spoken={ban.sinceSpoken} className={value} />
      </div>
      <div>
        <dt className={label}>Until</dt>
        {ban.until ? (
          <DateValue short={ban.untilWords} spoken={ban.untilSpoken} className={value} />
        ) : (
          <dd className={value}>No end date</dd>
        )}
      </div>
      {ban.reason ? (
        <div>
          <dt className={label}>Reason</dt>
          <dd className={cn(value, 'whitespace-pre-wrap [overflow-wrap:anywhere]')}>
            {ban.reason}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

const PARTNER_LINES = {
  stops: 'This stops deliveries and ordering food with this account.',
  money: (phone: string) =>
    `Foodz still pays what it owes you, and cash you collected still needs to be handed in. Call Foodz Kitchen about your balance: ${phone}.`,
};

function BanScreenView({
  ban,
  tone,
  partnerTheme,
  phone,
  onAnother,
}: {
  ban: BanScreenData;
  tone: 'storefront' | 'partner';
  partnerTheme: 'light' | 'dark' | 'system';
  phone: StorePhone;
  onAnother: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  // Review S5: the partner screen covers the storefront page it sits in; nothing behind it can
  // be reached by Tab or read.
  useEffect(() => {
    if (tone !== 'partner' || !rootRef.current) return undefined;
    return inertOutside(rootRef.current);
  }, [tone]);
  useMotion(
    (motion) => {
      if (!rootRef.current || motion.reduced) return;
      motion.from(rootRef.current, { opacity: 0, duration: 0.15, ease: 'power2.out' });
    },
    { scope: rootRef },
  );

  if (tone === 'partner') {
    return (
      <div
        ref={rootRef}
        data-partner-ban-screen=""
        data-theme={partnerTheme}
        className={cn(
          'partner fixed inset-0 z-[70] overflow-y-auto bg-neutral-7 text-foreground dark:bg-background',
          partnerTheme === 'dark' && 'dark',
        )}
      >
        <PartnerFrame
          header={<PlainHeader menu={false} />}
          mainClassName="px-4 pt-10 pb-6"
          dock={
            <Dock>
              <Button asChild size="dock">
                <a href={`tel:${phone.tel}`} aria-label={`Call Foodz Kitchen, ${phone.display}`}>
                  <Phone className="size-5" aria-hidden />
                  Call Foodz Kitchen
                </a>
              </Button>
            </Dock>
          }
        >
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="font-heading text-h4 text-strong outline-none [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid"
          >
            Your Foodz account is suspended
          </h1>
          <p className="mt-3 text-body-4 text-foreground">{PARTNER_LINES.stops}</p>
          <div className="mt-6 rounded-2xl border border-border bg-card p-4">
            <Facts ban={ban} tone="partner" />
          </div>
          <p className="mt-4 flex gap-3 rounded-2xl bg-muted p-4 text-body-4 text-strong">
            <Wallet className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
            {PARTNER_LINES.money(phone.display)}
          </p>
          <p className="mt-6 text-body-4 text-foreground">
            If you think this is a mistake,{' '}
            <Link
              href="/contact"
              className="inline-flex min-h-12 items-center font-medium text-primary underline underline-offset-4"
            >
              contact us
            </Link>
            .
          </p>
          <button
            type="button"
            onClick={onAnother}
            className="mt-4 inline-flex h-12 items-center text-button-2 text-muted-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          >
            Sign in with another account
          </button>
        </PartnerFrame>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="mx-auto w-full max-w-[560px] px-4 pt-10 pb-16 md:pt-16 xl:pt-20">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-h4 leading-tight text-neutral-1 outline-none [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid md:text-h3"
      >
        Your Foodz account is suspended
      </h1>
      <div className="mt-6 rounded-2xl border border-neutral-6 bg-white p-5 md:p-6">
        <Facts ban={ban} tone="storefront" />
      </div>
      {ban.kind === 'partner' ? (
        <div className="mt-4 space-y-2 rounded-xl bg-neutral-7 p-4 text-body-4 text-neutral-1">
          <p>{PARTNER_LINES.stops}</p>
          <p>{PARTNER_LINES.money(phone.display)}</p>
        </div>
      ) : null}
      <p className="mt-8 text-body-4 text-neutral-2">
        If you think this is a mistake,{' '}
        <Link
          href="/contact"
          className="inline-flex min-h-11 items-center font-medium text-brand-strong underline underline-offset-4"
        >
          contact us
        </Link>
        .
      </p>
      <div className="mt-4 flex flex-col gap-2 md:flex-row md:items-center md:gap-4">
        <Button asChild size="touch" className="w-full md:w-auto">
          <a href={`tel:${phone.tel}`} aria-label={`Call Foodz Kitchen, ${phone.display}`}>
            <Phone className="size-5" aria-hidden />
            Call Foodz Kitchen
          </a>
        </Button>
        <span className="text-body-4 text-neutral-2 tabular-nums">{phone.display}</span>
      </div>
      <p className="mt-8 text-body-4 text-neutral-3">
        You can still{' '}
        <Link
          href="/menu"
          className="inline-flex min-h-11 items-center font-medium text-brand-strong underline underline-offset-4"
        >
          look at the menu
        </Link>
        .
      </p>
      <div className="mt-6 border-t border-neutral-6 pt-6">
        <button
          type="button"
          onClick={onAnother}
          className="inline-flex h-11 items-center text-button-2 font-medium text-neutral-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
        >
          Sign in with another account
        </button>
      </div>
    </div>
  );
}

/** For stories: the screen without the sign-in switch. */
export { BanScreenView };
