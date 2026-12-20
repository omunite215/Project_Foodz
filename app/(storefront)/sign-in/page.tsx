import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { roleHome } from '@/server/auth/roles';
import { getActor } from '@/server/auth/session';
import { demoSignInOn } from '@/server/demo-sign-in';
import { getAuthOptions } from '@/server/modules/account/service';
import { signInReason } from '@/server/modules/auth/schema';
import { AuthShell } from '@/components/auth/auth-shell';
import { BanScreenSwitch } from '@/components/auth/ban-screen';
import { DemoSignIn } from '@/components/auth/demo-sign-in';
import { SignInForm } from '@/components/auth/sign-in-form';
import { returnRoute } from '@/lib/auth-links';
import { safeRedirectPath, signInLanding } from '@/lib/redirect';
import { firstParam } from '@/lib/search-params';
import { THEME_COOKIE, themeOf } from '@/lib/partner/text';
import { loadStoreStatus, storePhone } from '@/lib/storefront-data';

export const metadata: Metadata = { title: 'Sign in' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const NOTICES = ['password-changed', 'session-ended'] as const;
type Notice = (typeof NOTICES)[number];
const isNotice = (value: unknown): value is Notice =>
  typeof value === 'string' && (NOTICES as readonly string[]).includes(value);

/** Sign in (S2). Someone already signed in goes straight on to where they were heading (S2.7). */
export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const callbackUrl = safeRedirectPath(firstParam(params.callbackUrl));
  const actor = await getActor();
  if (actor.kind === 'user') {
    redirect(returnRoute(signInLanding(callbackUrl, roleHome(actor.role))));
  }

  const notice = firstParam(params.notice);
  const error = firstParam(params.error) ?? null;
  // F11 S4.3: Google came back refused for a suspended account; the details are read once
  // from the server's single-use answer, never from the address.
  const googleSuspended = error === 'BANNED_USER';
  const phone = storePhone(await loadStoreStatus()) ?? {
    display: '(617) 555-0142',
    tel: '+16175550142',
  };
  return (
    <BanScreenSwitch
      callbackUrl={callbackUrl}
      partnerTheme={themeOf((await cookies()).get(THEME_COOKIE)?.value)}
      googleSuspended={googleSuspended}
      phone={phone}
    >
      <AuthShell>
        <SignInForm
          callbackUrl={callbackUrl}
          reason={signInReason(firstParam(params.reason))}
          notice={isNotice(notice) ? notice : null}
          googleError={googleSuspended ? null : error}
          google={getAuthOptions().google}
        />
        {demoSignInOn() ? <DemoSignIn /> : null}
      </AuthShell>
    </BanScreenSwitch>
  );
}
